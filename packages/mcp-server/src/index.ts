import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { RuleStorage } from "./storage.js";
import type { ExternalStylesheetEdit } from "./watcher.js";
import { StylesheetWatcher } from "./watcher.js";

/**
 * Directory created below the user's home directory by default.
 */
export const DEFAULT_DATA_DIR_NAME = ".redesign-anything";

/**
 * Environment variable that overrides the default data directory.
 */
export const DATA_DIR_ENV_VAR = "REDESIGN_DATA_DIR";

/**
 * Command-line flag that overrides both the environment and the default.
 */
export const DATA_DIR_FLAG = "--data-dir";

/**
 * Inputs used to resolve the data directory.
 */
export interface DataDirResolution {
	/** Command-line arguments without the executable and script. */
	argv?: readonly string[];
	/** Environment variables, typically `process.env`. */
	env?: Readonly<Record<string, string | undefined>>;
	/** User home directory override, mainly for tests. */
	homeDir?: string;
}

/**
 * Return the value supplied with `--data-dir`, if any.
 *
 * Both `--data-dir <path>` and `--data-dir=<path>` are accepted. A missing
 * value is a startup error rather than a silent fallback.
 */
export function parseDataDirFlag(argv: readonly string[]): string | undefined {
	const prefix = `${DATA_DIR_FLAG}=`;

	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index];
		if (argument === DATA_DIR_FLAG) {
			const value = argv[index + 1];
			if (value === undefined || value.startsWith("--")) {
				throw new Error(`${DATA_DIR_FLAG} requires a directory path`);
			}
			return value;
		}
		if (argument?.startsWith(prefix) === true) {
			const value = argument.slice(prefix.length);
			if (value.length === 0) {
				throw new Error(`${DATA_DIR_FLAG} requires a directory path`);
			}
			return value;
		}
	}

	return undefined;
}

/**
 * Resolve the storage directory, honoring the documented precedence:
 * `--data-dir` beats `REDESIGN_DATA_DIR`, which beats `~/.redesign-anything/`.
 */
export function resolveDataDir(input: DataDirResolution = {}): string {
	const argv = input.argv ?? [];
	const env = input.env ?? process.env;
	const homeDir = input.homeDir ?? homedir();

	const flagValue = parseDataDirFlag(argv);
	if (flagValue !== undefined) {
		return resolve(flagValue);
	}

	const envValue = env[DATA_DIR_ENV_VAR];
	if (envValue !== undefined && envValue.trim().length > 0) {
		return resolve(envValue);
	}

	return join(homeDir, DEFAULT_DATA_DIR_NAME);
}

/**
 * Integration hooks for the bridge, rule service, and synchronization layers.
 *
 * External stylesheet edits are reported here; group 4 wires them to the rule
 * application service so a direct edit becomes a new rule version. Until then
 * a genuine edit is detected but not committed.
 */
export interface RuleServerHooks {
	/**
	 * Handle a genuine external stylesheet edit. The callback must commit
	 * through {@link RuleStorage.applyMutation} so the watcher, storage, and
	 * broadcast paths share one writer queue.
	 */
	onExternalEdit?: (
		edit: ExternalStylesheetEdit,
		storage: RuleStorage,
	) => void | Promise<void>;
	/**
	 * Handle an external stylesheet deletion. Defaults to restoring the
	 * stylesheet from the authoritative index.
	 */
	onExternalDelete?: (
		ruleId: string,
		storage: RuleStorage,
	) => void | Promise<void>;
}

/**
 * Options for {@link startRuleServer}.
 */
export interface RuleServerOptions extends RuleServerHooks {
	/** Already-resolved data directory. */
	dataDir: string;
	/** Per-file watcher debounce override, mainly for tests. */
	debounceMs?: number;
}

/**
 * A running storage and watcher pair.
 */
export interface RuleServerHandle {
	dataDir: string;
	storage: RuleStorage;
	watcher: StylesheetWatcher;
	close: () => Promise<void>;
}

/**
 * Load durable storage and start watching editable stylesheets.
 *
 * The returned handle is the integration point for the bridge and rule
 * service added by later tasks: they receive committed-change subscriptions
 * from `storage` and can extend the watcher hooks above.
 */
export async function startRuleServer(
	options: RuleServerOptions,
): Promise<RuleServerHandle> {
	const storage = await RuleStorage.open({ dataDir: options.dataDir });

	const watcher = new StylesheetWatcher({
		stylesDir: storage.stylesDir,
		lookupRule: (ruleId) => storage.getRule(ruleId),
		onExternalEdit: async (edit) => {
			await options.onExternalEdit?.(edit, storage);
		},
		onExternalDelete: async (ruleId) => {
			if (options.onExternalDelete !== undefined) {
				await options.onExternalDelete(ruleId, storage);
				return;
			}
			const rule = storage.getRule(ruleId);
			if (rule !== undefined && rule.deletedAt === undefined) {
				await storage.writeStylesheet(ruleId, rule.css);
			}
		},
		...(options.debounceMs === undefined
			? {}
			: { debounceMs: options.debounceMs }),
	});

	const unsubscribe = storage.subscribe((changes) => {
		for (const stylesheet of changes.stylesheets) {
			watcher.markExpected(stylesheet.path, stylesheet.css);
		}
	});

	try {
		await watcher.start();
	} catch (error) {
		unsubscribe();
		await watcher.stop();
		throw error;
	}

	return {
		dataDir: options.dataDir,
		storage,
		watcher,
		close: async () => {
			unsubscribe();
			await watcher.stop();
		},
	};
}

/**
 * Output sinks used by the CLI so tests can capture messages.
 */
export interface CliOutput {
	stderr: (message: string) => void;
}

/**
 * The outcome of starting the CLI without owning the process lifecycle.
 */
export interface CliStartResult {
	exitCode: number;
	server?: RuleServerHandle;
}

/**
 * Resolve the data directory and start storage and watching.
 *
 * Returns exit code 1 with a stderr message when startup fails. On success the
 * caller owns the returned handle and must close it during shutdown.
 */
export async function startCli(
	argv: readonly string[],
	env: Readonly<Record<string, string | undefined>>,
	output: CliOutput,
	hooks: RuleServerHooks = {},
): Promise<CliStartResult> {
	let dataDir: string;
	try {
		dataDir = resolveDataDir({ argv, env });
	} catch (error) {
		output.stderr(
			`Redesign Anything MCP server failed: ${errorMessage(error)}`,
		);
		return { exitCode: 1 };
	}

	try {
		const server = await startRuleServer({ dataDir, ...hooks });
		output.stderr(`Redesign Anything MCP server storage: ${dataDir}`);
		return { exitCode: 0, server };
	} catch (error) {
		output.stderr(
			`Redesign Anything MCP server failed: ${errorMessage(error)}`,
		);
		return { exitCode: 1 };
	}
}

/**
 * CLI entry point.
 *
 * The watcher keeps the process alive; bridge and stdio transport startup are
 * added by later tasks around this handle.
 */
export async function main(
	argv: readonly string[] = process.argv.slice(2),
	env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<void> {
	const result = await startCli(argv, env, {
		stderr: (message) => process.stderr.write(`${message}\n`),
	});
	if (result.server === undefined) {
		process.exitCode = result.exitCode;
		return;
	}

	const server = result.server;
	let shuttingDown = false;
	const shutdown = (signal: NodeJS.Signals): void => {
		if (shuttingDown) {
			return;
		}
		shuttingDown = true;
		server
			.close()
			.catch((error: unknown) => {
				process.stderr.write(
					`Redesign Anything MCP server shutdown failed: ${errorMessage(error)}\n`,
				);
			})
			.finally(() => {
				process.stderr.write(
					`Redesign Anything MCP server stopped (${signal})\n`,
				);
			});
	};

	process.once("SIGINT", () => shutdown("SIGINT"));
	process.once("SIGTERM", () => shutdown("SIGTERM"));
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

const entry = process.argv[1];
if (
	entry !== undefined &&
	import.meta.url === pathToFileURL(resolve(entry)).href
) {
	main().catch((error: unknown) => {
		process.stderr.write(
			`Redesign Anything MCP server failed: ${errorMessage(error)}\n`,
		);
		process.exitCode = 1;
	});
}
