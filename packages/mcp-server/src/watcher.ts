import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import type { StyleRule } from "@redesign-anything/shared";
import { normalizeCssNewlines } from "@redesign-anything/shared";
import type { FSWatcher } from "chokidar";
import { watch } from "chokidar";
import { decodeRuleId } from "./storage.js";

/**
 * Default per-file debounce for stylesheet events.
 */
export const DEFAULT_WATCH_DEBOUNCE_MS = 200;

/**
 * A genuinely external stylesheet edit that the caller must commit.
 *
 * `css` is normalized to LF line endings and is guaranteed to differ from the
 * in-memory rule's CSS.
 */
export interface ExternalStylesheetEdit {
	ruleId: string;
	css: string;
}

/**
 * Options for {@link StylesheetWatcher}.
 */
export interface StylesheetWatcherOptions {
	/** Directory containing `<encoded-rule-id>.css` files. */
	stylesDir: string;
	/** Current committed rule lookup, used for exact content comparison. */
	lookupRule: (ruleId: string) => StyleRule | undefined;
	/**
	 * Called once per settled genuine edit. The callback must route the
	 * resulting mutation through the storage single-writer queue; the watcher
	 * itself never writes disk state.
	 */
	onExternalEdit: (edit: ExternalStylesheetEdit) => void | Promise<void>;
	/** Called once when an active stylesheet file is deleted externally. */
	onExternalDelete?: (ruleId: string) => void | Promise<void>;
	/** Debounce window per file. Defaults to 200 ms. */
	debounceMs?: number;
}

/**
 * Watch editable rule stylesheets and report genuine external edits.
 *
 * Every filesystem event restarts that file's debounce timer. After the timer
 * fires, the content is read, normalized, and compared exactly with the
 * in-memory rule. Expected internal writes and identical saves are ignored, so
 * only real differences reach the callback and no duplicate revision can be
 * produced by an event burst.
 */
export class StylesheetWatcher {
	readonly #stylesDir: string;
	readonly #lookupRule: (ruleId: string) => StyleRule | undefined;
	readonly #onExternalEdit: (
		edit: ExternalStylesheetEdit,
	) => void | Promise<void>;
	readonly #onExternalDelete:
		| ((ruleId: string) => void | Promise<void>)
		| undefined;
	readonly #debounceMs: number;
	readonly #timers = new Map<string, NodeJS.Timeout>();
	readonly #expected = new Map<string, string | null>();
	/** Paths whose current settle chain already used its one empty-read retry. */
	readonly #emptyRetries = new Set<string>();
	readonly #pending = new Map<string, Promise<void>>();
	#watcher: FSWatcher | undefined;
	#stopped = false;

	constructor(options: StylesheetWatcherOptions) {
		this.#stylesDir = options.stylesDir;
		this.#lookupRule = options.lookupRule;
		this.#onExternalEdit = options.onExternalEdit;
		this.#onExternalDelete = options.onExternalDelete;
		this.#debounceMs = options.debounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS;
	}

	/**
	 * Begin watching the stylesheet directory.
	 */
	async start(): Promise<void> {
		if (this.#watcher !== undefined) {
			return;
		}
		this.#stopped = false;
		const watcher = watch(this.#stylesDir, {
			ignoreInitial: true,
			depth: 0,
			awaitWriteFinish: {
				stabilityThreshold: this.#debounceMs,
				pollInterval: Math.max(10, this.#debounceMs / 2),
			},
		});
		this.#watcher = watcher;
		watcher.on("add", (path) => this.#schedule(path));
		watcher.on("change", (path) => this.#schedule(path));
		watcher.on("unlink", (path) => this.#schedule(path));
		await new Promise<void>((resolve, reject) => {
			watcher.once("ready", resolve);
			watcher.once("error", reject);
		});
	}

	/**
	 * Stop watching and wait for callbacks that already started.
	 */
	async stop(): Promise<void> {
		this.#stopped = true;
		for (const timer of this.#timers.values()) {
			clearTimeout(timer);
		}
		this.#timers.clear();
		const watcher = this.#watcher;
		this.#watcher = undefined;
		if (watcher !== undefined) {
			await watcher.close();
		}
		await Promise.allSettled(this.#pending.values());
		this.#pending.clear();
		this.#expected.clear();
		this.#emptyRetries.clear();
	}

	/**
	 * Record content that storage is about to commit itself.
	 *
	 * A matching filesystem event is consumed without comparison, callback, or
	 * revision. `null` marks an expected deletion.
	 */
	markExpected(path: string, css: string | null): void {
		this.#expected.set(path, css === null ? null : normalizeCssNewlines(css));
	}

	/**
	 * Restart the debounce timer for one changed path.
	 */
	#schedule(path: string): void {
		if (this.#stopped) {
			return;
		}
		// A fresh filesystem event starts a new settle chain, so it earns a
		// fresh empty-read retry. The internal retry below bypasses this.
		this.#emptyRetries.delete(path);
		this.#scheduleSettle(path);
	}

	/**
	 * Restart the debounce timer without resetting empty-read retry state.
	 */
	#scheduleSettle(path: string): void {
		if (this.#stopped) {
			return;
		}
		const existing = this.#timers.get(path);
		if (existing !== undefined) {
			clearTimeout(existing);
		}
		const timer = setTimeout(() => {
			this.#timers.delete(path);
			this.#enqueue(path, () => this.#settle(path));
		}, this.#debounceMs);
		this.#timers.set(path, timer);
	}

	/**
	 * Handle one settled event after its debounce window.
	 */
	async #settle(path: string): Promise<void> {
		if (this.#stopped) {
			return;
		}
		const encoded = basename(path).replace(/\.css$/, "");
		const ruleId = decodeRuleId(encoded);
		if (ruleId === undefined) {
			return;
		}

		const expected = this.#expected.get(path);
		this.#expected.delete(path);

		const rule = this.#lookupRule(ruleId);
		if (rule === undefined) {
			return;
		}

		let content: string | undefined;
		try {
			content = normalizeCssNewlines(await readFile(path, "utf8"));
		} catch (error) {
			if (!isNotFound(error)) {
				return;
			}
		}

		if (content === undefined) {
			this.#emptyRetries.delete(path);
			if (expected === null) {
				return;
			}
			if (rule.deletedAt !== undefined) {
				return;
			}
			if (this.#onExternalDelete !== undefined) {
				await this.#onExternalDelete(ruleId);
			}
			return;
		}

		if (content !== "") {
			this.#emptyRetries.delete(path);
		}
		if (expected !== undefined && expected === content) {
			return;
		}
		if (rule.deletedAt !== undefined) {
			return;
		}
		if (content === rule.css) {
			return;
		}
		if (content === "") {
			// An empty settled read means a write is likely still in progress
			// (e.g. an in-place save caught between truncate and write), since
			// size stability alone cannot prove the writer finished. Reschedule
			// once; a second empty read drops the event without reporting, so
			// empty content never becomes a rule update.
			if (this.#emptyRetries.has(path)) {
				this.#emptyRetries.delete(path);
				return;
			}
			this.#emptyRetries.add(path);
			this.#scheduleSettle(path);
			return;
		}

		await this.#onExternalEdit({ ruleId, css: content });
	}

	/**
	 * Serialize callback work per path without blocking later events.
	 */
	#enqueue(path: string, task: () => Promise<void>): void {
		const previous = this.#pending.get(path) ?? Promise.resolve();
		const next = previous.then(task, task);
		this.#pending.set(path, next);
		const cleanup = (): void => {
			if (this.#pending.get(path) === next) {
				this.#pending.delete(path);
			}
		};
		// Callback failures must not become unhandled rejections or stop the
		// watcher; the committed storage state remains authoritative.
		void next.then(cleanup, cleanup);
	}
}

function isNotFound(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		(error as { code?: unknown }).code === "ENOENT"
	);
}
