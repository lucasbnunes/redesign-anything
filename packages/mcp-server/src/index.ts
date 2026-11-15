import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { StyleRule } from "@redesign-anything/shared";
import type { RuleApplication } from "./application.js";
import type { LoopbackBridge } from "./bridge.js";
import { type RuleServerRole, RuleServerRuntime } from "./coordinator.js";
import { startRuleMcpServer } from "./server.js";
import type { RuleService } from "./service.js";
import type { RuleStorage } from "./storage.js";
import type { TimerApi } from "./timers.js";
import type { ExternalStylesheetEdit, StylesheetWatcher } from "./watcher.js";

export type { BridgeContext, LoopbackBridgeOptions } from "./bridge.js";
export {
	BRIDGE_HOST,
	DEFAULT_BRIDGE_PORT,
	isAddressInUseError,
	isAllowedOrigin,
	LoopbackBridge,
} from "./bridge.js";
export {
	BROWSER_BROKER_ERROR_CODES,
	BROWSER_WS_MAX_PAYLOAD_BYTES,
	type BrowserApplication,
	BrowserBroker,
	BrowserServiceError,
	DEFAULT_BROWSER_REQUEST_TIMEOUT_MS,
} from "./browser-broker.js";
export { defaultElectionJitterMs } from "./coordinator.js";
export { LeaderExtensionSync } from "./extension-sync.js";
export { FollowerConnection } from "./follower.js";
export { DEFAULT_KEEPALIVE_INTERVAL_MS } from "./keep-alive.js";
export {
	BROWSER_TOOL_NAMES,
	MCP_TOOL_NAMES,
	RULE_TOOL_NAMES,
} from "./server.js";
export type { RuleServerRole };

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
 * By default a genuine external stylesheet edit is committed through the rule
 * service: it becomes a new rule version, CSS revision, and snapshot before
 * any committed-change listener runs.
 */
export interface RuleServerHooks {
	/**
	 * Handle a genuine external stylesheet edit. When supplied this replaces
	 * the default service commit. The callback must commit through
	 * {@link RuleStorage.applyMutation} so the watcher, storage, and broadcast
	 * paths share one writer queue.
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
	/**
	 * Broadcast hook called once per committed rule. The bridge additionally
	 * pushes that record to connected extensions and followers.
	 */
	onCommitted?: (rule: StyleRule) => void | Promise<void>;
}

/**
 * Options for {@link startRuleServer}.
 */
export interface RuleServerOptions extends RuleServerHooks {
	/** Already-resolved data directory. */
	dataDir: string;
	/** Per-file watcher debounce override, mainly for tests. */
	debounceMs?: number;
	/**
	 * Loopback bridge port. Defaults to 43120; tests inject an ephemeral or
	 * reserved port so parallel suites never contend for the production port.
	 */
	port?: number;
	/** Application-level keep-alive interval, injectable for tests. */
	keepAliveIntervalMs?: number;
	/** Scheduler for keep-alive and election delays. */
	timers?: TimerApi;
	/** Bounded RPC and WebSocket payload size. */
	maxBodyBytes?: number;
	/** Bounded browser response size enforced by the leader broker. */
	maxBrowserResponseBytes?: number;
	/** Bound for one in-flight browser call. */
	browserRequestTimeoutMs?: number;
	/** Random election delay override, mainly for tests. */
	electionJitterMs?: () => number;
}

/**
 * A running coordinated MCP process.
 *
 * Storage, service, and watcher are present only while this process is the
 * leader; a follower forwards every rule operation to the current leader.
 */
export interface RuleServerHandle {
	readonly dataDir: string;
	readonly role: RuleServerRole;
	readonly port: number;
	readonly application: RuleApplication;
	readonly storage: RuleStorage | undefined;
	readonly watcher: StylesheetWatcher | undefined;
	readonly service: RuleService | undefined;
	readonly bridge: LoopbackBridge | undefined;
	readonly followerConnected: boolean;
	close: () => Promise<void>;
}

/**
 * Start the bridge, storage, watcher, and rule service, electing leader or
 * follower by whether the loopback port can be bound.
 *
 * The returned handle exposes a stable application that survives later role
 * changes, so the MCP stdio server always calls the active role.
 */
export async function startRuleServer(
	options: RuleServerOptions,
): Promise<RuleServerHandle> {
	return RuleServerRuntime.start({
		dataDir: options.dataDir,
		...(options.port === undefined ? {} : { port: options.port }),
		...(options.debounceMs === undefined
			? {}
			: { debounceMs: options.debounceMs }),
		...(options.keepAliveIntervalMs === undefined
			? {}
			: { keepAliveIntervalMs: options.keepAliveIntervalMs }),
		...(options.timers === undefined ? {} : { timers: options.timers }),
		...(options.maxBodyBytes === undefined
			? {}
			: { maxBodyBytes: options.maxBodyBytes }),
		...(options.maxBrowserResponseBytes === undefined
			? {}
			: { maxBrowserResponseBytes: options.maxBrowserResponseBytes }),
		...(options.browserRequestTimeoutMs === undefined
			? {}
			: { browserRequestTimeoutMs: options.browserRequestTimeoutMs }),
		...(options.electionJitterMs === undefined
			? {}
			: { electionJitterMs: options.electionJitterMs }),
		...(options.onCommitted === undefined
			? {}
			: { onCommitted: options.onCommitted }),
		...(options.onExternalEdit === undefined
			? {}
			: { onExternalEdit: options.onExternalEdit }),
		...(options.onExternalDelete === undefined
			? {}
			: { onExternalDelete: options.onExternalDelete }),
	});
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
 * Options for {@link startCli}: the server hooks plus transport test knobs.
 */
export interface CliOptions extends RuleServerHooks {
	port?: number;
	keepAliveIntervalMs?: number;
	timers?: TimerApi;
	maxBodyBytes?: number;
	electionJitterMs?: () => number;
}

/**
 * Resolve the data directory and start the coordinated server.
 *
 * Returns exit code 1 with a stderr message when startup fails. On success the
 * caller owns the returned handle and must close it during shutdown.
 */
export async function startCli(
	argv: readonly string[],
	env: Readonly<Record<string, string | undefined>>,
	output: CliOutput,
	options: CliOptions = {},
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
		const server = await startRuleServer({ dataDir, ...options });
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
 * Starts the bridge and either leads with durable storage or forwards to the
 * current leader, then serves the seven rule tools on an MCP stdio transport
 * backed by the active-role application.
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
	let mcp: McpServer;
	try {
		mcp = await startRuleMcpServer(server.application);
	} catch (error) {
		process.stderr.write(
			`Redesign Anything MCP server stdio startup failed: ${errorMessage(error)}\n`,
		);
		await server.close();
		process.exitCode = 1;
		return;
	}

	let shuttingDown = false;
	const shutdown = (signal: NodeJS.Signals): void => {
		if (shuttingDown) {
			return;
		}
		shuttingDown = true;
		mcp
			.close()
			.catch((error: unknown) => {
				process.stderr.write(
					`Redesign Anything MCP server transport shutdown failed: ${errorMessage(error)}\n`,
				);
			})
			.then(() => server.close())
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
