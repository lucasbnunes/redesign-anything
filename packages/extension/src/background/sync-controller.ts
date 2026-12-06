/**
 * The extension-side synchronization controller.
 *
 * The controller owns the browser replica in `chrome.storage.local.rules`.
 * It performs the summary handshake, applies server winners through one
 * validated storage write, uploads genuine local winners, and keeps the MV3
 * worker alive with application-level ping/pong. Every dependency is
 * structural so unit tests use in-memory Chrome and WebSocket fakes.
 */
import {
	type BrowserRequestMessage,
	type CssPreviewEntry,
	canonicalRuleEncoding,
	compareRules,
	createRuleSummary,
	type ExtensionMessage,
	PROTOCOL_VERSION,
	type RuleSummary,
	reconcileRuleSummaries,
	type StyleRule,
	WebSocketMessageSchema,
} from "@redesign-anything/shared";
import type { BrowserRequestHandler } from "./browser-dispatch";
import { BROWSER_ERROR_CODES } from "./browser-errors";
import { ReconnectScheduler } from "./reconnect";
import { SocketClient } from "./socket";
import {
	PreviewStorageAdapter,
	parseRuleRecords,
	RULES_STORAGE_KEY,
	RulesStorageAdapter,
	rulesToMap,
} from "./storage";
import {
	type ChromeLike,
	type Clock,
	type StorageChange,
	systemClock,
	type WebSocketFactory,
} from "./types";

/** The default loopback bridge WebSocket endpoint. */
export const BRIDGE_WS_URL = "ws://127.0.0.1:43120/ws";

/** The alarm that retries the connection after worker suspension. */
export const RECONNECT_ALARM_NAME = "redesign-anything-reconnect";

/** The alarm repeats every minute while the extension is offline. */
export const RECONNECT_ALARM_PERIOD_MINUTES = 1;

/** The application-level keep-alive interval. */
export const KEEPALIVE_INTERVAL_MS = 20_000;

/** Why a {@link SyncController.flush} could not send every pending upload. */
export type SyncFlushFailureReason =
	| "disconnected"
	| "storage_failed"
	| "send_failed";

/**
 * The outcome of {@link SyncController.flush}.
 *
 * A successful flush resolves after every pending local rule upload reached
 * the leader; a failed flush reports why without retrying or dropping records.
 */
export type SyncFlushResult =
	| { ok: true }
	| {
			ok: false;
			reason: SyncFlushFailureReason;
			message: string;
	  };

/** Construction options for {@link SyncController}. */
export interface SyncControllerOptions {
	chrome: ChromeLike;
	createWebSocket: WebSocketFactory;
	url?: string;
	clock?: Clock;
	keepAliveIntervalMs?: number;
	/** Answers leader browser requests; omitted leaves browser calls unsupported. */
	browser?: BrowserRequestHandler;
}

function compareIds(a: StyleRule, b: StyleRule): number {
	if (a.id < b.id) {
		return -1;
	}
	if (a.id > b.id) {
		return 1;
	}
	return 0;
}

export class SyncController {
	readonly #chrome: ChromeLike;
	readonly #storage: RulesStorageAdapter;
	readonly #previews: PreviewStorageAdapter;
	readonly #socket: SocketClient;
	readonly #scheduler: ReconnectScheduler;
	readonly #clock: Clock;
	readonly #keepAliveIntervalMs: number;
	readonly #browser: BrowserRequestHandler | undefined;

	/** The last confirmed contents of the rules key. */
	#replica = new Map<string, StyleRule>();

	/** The last records written to or sent to the leader, keyed by rule ID. */
	#serverKnown = new Map<string, StyleRule>();

	/** Uploads that failed, keyed by rule ID with the encoding that failed. */
	#unsent = new Map<string, string>();

	#errors: string[] = [];
	#protocolErrors: string[] = [];

	#started = false;
	#stopped = false;
	#connected = false;
	#handshakeComplete = false;
	#awaitingPong = false;
	#keepAliveTimer: unknown = null;

	constructor(options: SyncControllerOptions) {
		this.#chrome = options.chrome;
		this.#clock = options.clock ?? systemClock;
		this.#keepAliveIntervalMs =
			options.keepAliveIntervalMs ?? KEEPALIVE_INTERVAL_MS;
		this.#browser = options.browser;
		this.#storage = new RulesStorageAdapter(options.chrome);
		this.#previews = new PreviewStorageAdapter(options.chrome);
		this.#scheduler = new ReconnectScheduler({
			clock: this.#clock,
			connect: () => {
				this.#connectNow();
			},
		});
		this.#socket = new SocketClient({
			url: options.url ?? BRIDGE_WS_URL,
			createWebSocket: options.createWebSocket,
			handlers: {
				onOpen: () => {
					this.#handleOpen();
				},
				onMessage: (data) => {
					this.#handleMessage(data);
				},
				onClose: () => {
					this.#handleSocketClose();
				},
			},
		});
	}

	/** Whether the WebSocket is open. */
	get connected(): boolean {
		return this.#connected;
	}

	/** Whether the opening summary exchange completed. */
	get handshakeComplete(): boolean {
		return this.#handshakeComplete;
	}

	/** The next retry attempt number, or zero after a reset. */
	get reconnectAttempt(): number {
		return this.#scheduler.attempt;
	}

	/** Messages rejected by schema validation, in arrival order. */
	get protocolErrors(): readonly string[] {
		return this.#protocolErrors;
	}

	/** Local storage and transport failures, in arrival order. */
	get errors(): readonly string[] {
		return this.#errors;
	}

	/**
	 * Register browser listeners, load the replica, and start connecting.
	 *
	 * The read happens before the first connection attempt so existing offline
	 * rules appear in the opening handshake summary.
	 */
	async start(): Promise<void> {
		if (this.#started) {
			return;
		}
		this.#started = true;
		this.#stopped = false;
		this.#registerListeners();
		this.#ensureAlarm();
		await this.#refreshReplica();
		this.#connectNow();
	}

	/** Stop the socket, timers, and browser listeners. */
	stop(): void {
		if (!this.#started) {
			return;
		}
		this.#started = false;
		this.#stopped = true;
		this.#unregisterListeners();
		this.#scheduler.reset();
		this.#stopKeepAlive();
		this.#socket.close();
		this.#connected = false;
		this.#handshakeComplete = false;
		this.#awaitingPong = false;
	}

	/**
	 * Attempt an immediate connection after a browser wake trigger.
	 *
	 * A pending backoff timer is replaced, and the attempt counter is kept so
	 * a later failure continues the previous backoff sequence.
	 */
	wake(): void {
		if (!this.#started || this.#stopped || this.#socket.isActive) {
			return;
		}
		this.#scheduler.wakeNow();
	}

	/**
	 * Send every pending local rule upload and resolve once they are sent.
	 *
	 * A storage write reaches the controller through an asynchronous change
	 * event, so a caller that just wrote storage can hold a record the leader
	 * has not seen yet. Flushing re-reads the latest rules, uploads every
	 * genuine local winner exactly like a change event would, and reports a
	 * failure instead of pretending the leader is up to date. The leader's
	 * later echo of an uploaded record is still recognized, so a flush never
	 * creates a redundant revision.
	 */
	async flush(): Promise<SyncFlushResult> {
		if (!this.#connected) {
			return {
				ok: false,
				reason: "disconnected",
				message: "The extension is not connected to the leader",
			};
		}

		let incoming: Map<string, StyleRule>;
		try {
			incoming = await this.#storage.read();
		} catch (error) {
			this.#errors.push(`Failed to read rules: ${String(error)}`);
			return {
				ok: false,
				reason: "storage_failed",
				message: `Pending rule changes could not be read: ${String(error)}`,
			};
		}

		if (!this.#connected) {
			return {
				ok: false,
				reason: "disconnected",
				message: "The extension is not connected to the leader",
			};
		}

		const outgoing = this.#pendingUploads(incoming);
		this.#replica = incoming;

		let unsent = 0;
		for (const rule of outgoing) {
			if (!this.#upload(rule)) {
				unsent += 1;
			}
		}

		if (unsent > 0) {
			return {
				ok: false,
				reason: "send_failed",
				message: `${unsent} pending rule change(s) could not be sent to the leader`,
			};
		}
		return { ok: true };
	}

	// --- connection lifecycle ------------------------------------------------

	#connectNow(): void {
		if (!this.#started || this.#stopped || this.#socket.isActive) {
			return;
		}
		if (!this.#socket.connect()) {
			this.#scheduler.schedule();
		}
	}

	#handleOpen(): void {
		this.#connected = true;
		this.#awaitingPong = false;
		this.#startKeepAlive();
		void this.#sendHello();
	}

	async #sendHello(): Promise<void> {
		const rules = await this.#refreshReplica();
		if (!this.#connected) {
			return;
		}
		const summaries: RuleSummary[] = [...rules.values()].map(createRuleSummary);
		this.#send({
			protocolVersion: PROTOCOL_VERSION,
			type: "extension-hello",
			summaries,
		});
	}

	#handleSocketClose(): void {
		this.#connected = false;
		this.#handshakeComplete = false;
		this.#awaitingPong = false;
		this.#stopKeepAlive();
		if (this.#started && !this.#stopped) {
			this.#scheduler.schedule();
		}
	}

	#markHandshakeComplete(): void {
		if (this.#handshakeComplete) {
			return;
		}
		this.#handshakeComplete = true;
		this.#scheduler.reset();
	}

	// --- keep-alive ----------------------------------------------------------

	#startKeepAlive(): void {
		this.#stopKeepAlive();
		this.#keepAliveTimer = this.#clock.setInterval(() => {
			this.#tickKeepAlive();
		}, this.#keepAliveIntervalMs);
	}

	#stopKeepAlive(): void {
		if (this.#keepAliveTimer === null) {
			return;
		}
		this.#clock.clearInterval(this.#keepAliveTimer);
		this.#keepAliveTimer = null;
	}

	#tickKeepAlive(): void {
		if (!this.#connected) {
			return;
		}

		if (this.#awaitingPong) {
			// The previous ping was never answered, so the socket is stale.
			this.#disconnect();
			return;
		}

		if (
			!this.#send({
				protocolVersion: PROTOCOL_VERSION,
				type: "ping",
			})
		) {
			this.#disconnect();
			return;
		}
		this.#awaitingPong = true;
	}

	#disconnect(): void {
		this.#socket.close();
		this.#handleSocketClose();
	}

	// --- message handling ----------------------------------------------------

	#send(message: ExtensionMessage): boolean {
		return this.#socket.send(message);
	}

	#handleMessage(raw: string): void {
		let value: unknown;
		try {
			value = JSON.parse(raw);
		} catch {
			this.#rejectMessage("Message is not valid JSON.");
			return;
		}

		const parsed = WebSocketMessageSchema.safeParse(value);
		if (!parsed.success) {
			const issue = parsed.error.issues[0];
			this.#rejectMessage(issue?.message ?? "Message failed validation.");
			return;
		}

		const message = parsed.data;
		switch (message.type) {
			case "rule-summaries":
				void this.#handleRuleSummaries(message.summaries);
				return;
			case "rule-request":
				void this.#handleRuleRequest(message.ids);
				return;
			case "rule-transfer":
				void this.#handleServerRules(message.rules);
				return;
			case "rule-update":
				void this.#handleServerRules([message.rule]);
				return;
			case "preview-update":
				void this.#handlePreviewUpdate(message.ruleId, message.entry);
				return;
			case "ping":
				this.#send({
					protocolVersion: PROTOCOL_VERSION,
					type: "pong",
				});
				return;
			case "pong":
				this.#awaitingPong = false;
				return;
			case "protocol-error":
				this.#errors.push(
					`Peer protocol error ${message.code}: ${message.message}`,
				);
				return;
			case "browser-request":
				void this.#handleBrowserRequest(message);
				return;
			default:
				this.#rejectMessage(
					`Unexpected message type from leader: ${message.type}`,
				);
		}
	}

	#rejectMessage(reason: string): void {
		this.#protocolErrors.push(reason);
		this.#send({
			protocolVersion: PROTOCOL_VERSION,
			type: "protocol-error",
			code: "invalid-message",
			message: reason,
		});
	}

	/**
	 * Answer one leader browser request.
	 *
	 * The dispatcher owns validation, tab routing, and bounded waits. A null
	 * response means the request ID was not recoverable, so the socket layer
	 * reports a protocol error instead of fabricating a correlation.
	 */
	async #handleBrowserRequest(message: BrowserRequestMessage): Promise<void> {
		let response: ExtensionMessage | null;
		if (this.#browser === undefined) {
			response = {
				protocolVersion: PROTOCOL_VERSION,
				type: "browser-response",
				requestId: message.requestId,
				ok: false,
				error: {
					code: BROWSER_ERROR_CODES.unsupportedOperation,
					message: "Browser operations are not enabled in this build",
				},
			};
		} else {
			try {
				response = await this.#browser.handle(message);
			} catch {
				response = {
					protocolVersion: PROTOCOL_VERSION,
					type: "browser-response",
					requestId: message.requestId,
					ok: false,
					error: {
						code: BROWSER_ERROR_CODES.internalError,
						message: "The browser request failed",
					},
				};
			}
		}

		if (response === null) {
			this.#rejectMessage("Browser request could not be correlated");
			return;
		}
		this.#send(response);
	}

	async #handleRuleSummaries(summaries: RuleSummary[]): Promise<void> {
		this.#markHandshakeComplete();
		const local = await this.#refreshReplica();
		const plan = reconcileRuleSummaries(local, summaries);
		if (plan.toRequest.length > 0) {
			this.#send({
				protocolVersion: PROTOCOL_VERSION,
				type: "rule-request",
				ids: plan.toRequest,
			});
		}
	}

	async #handleRuleRequest(ids: readonly string[]): Promise<void> {
		this.#markHandshakeComplete();
		const local = await this.#refreshReplica();
		const rules: StyleRule[] = [];
		for (const id of ids) {
			const rule = local.get(id);
			if (rule !== undefined) {
				rules.push(rule);
			}
		}
		if (rules.length > 0) {
			this.#send({
				protocolVersion: PROTOCOL_VERSION,
				type: "rule-transfer",
				rules,
			});
		}
	}

	/**
	 * Merge complete server records into storage with one write.
	 *
	 * Records are never modified, so their versions, timestamps, and revision
	 * metadata survive synchronization exactly. Local winners the peer does
	 * not hold yet are sent back, preserving convergence for identical
	 * metadata.
	 */
	async #handleServerRules(incoming: readonly StyleRule[]): Promise<void> {
		this.#markHandshakeComplete();

		let current: Map<string, StyleRule>;
		try {
			current = await this.#storage.read();
		} catch (error) {
			this.#errors.push(`Failed to read rules: ${String(error)}`);
			return;
		}

		const next = new Map(current);
		const applied: StyleRule[] = [];
		const localWinners: StyleRule[] = [];

		for (const rule of [...incoming].sort(compareIds)) {
			const local = next.get(rule.id);
			if (local === undefined) {
				next.set(rule.id, rule);
				applied.push(rule);
				continue;
			}

			const comparison = compareRules(local, rule);
			if (comparison < 0) {
				next.set(rule.id, rule);
				applied.push(rule);
			} else if (comparison > 0) {
				localWinners.push(local);
			}
		}

		if (applied.length > 0) {
			const previousKnown = new Map<string, StyleRule | undefined>();
			for (const rule of applied) {
				previousKnown.set(rule.id, this.#serverKnown.get(rule.id));
				// Record before the write so the storage echo is recognized.
				this.#serverKnown.set(rule.id, rule);
			}

			try {
				const written = await this.#storage.write(next.values());
				this.#replica = rulesToMap(written);
			} catch (error) {
				for (const [id, previous] of previousKnown) {
					if (previous === undefined) {
						this.#serverKnown.delete(id);
					} else {
						this.#serverKnown.set(id, previous);
					}
				}
				this.#errors.push(`Failed to store server rules: ${String(error)}`);
				return;
			}
		} else {
			this.#replica = next;
		}

		for (const rule of localWinners) {
			this.#upload(rule);
		}
	}

	/**
	 * Apply one leader preview set or clear to the ephemeral storage key.
	 *
	 * The write touches only `cssPreviews`; the rules replica, uploads, and
	 * handshake state are untouched. A storage failure is recorded and the
	 * socket stays usable for the next message.
	 */
	async #handlePreviewUpdate(
		ruleId: string,
		entry: CssPreviewEntry | null,
	): Promise<void> {
		try {
			await this.#previews.write(ruleId, entry);
		} catch (error) {
			this.#errors.push(
				`Failed to store CSS preview for ${ruleId}: ${String(error)}`,
			);
		}
	}

	// --- local changes -------------------------------------------------------

	#handleStorageChanged(
		changes: Record<string, StorageChange>,
		areaName: string,
	): void {
		if (areaName !== "local") {
			return;
		}
		const change = changes[RULES_STORAGE_KEY];
		if (change === undefined) {
			return;
		}
		this.#applyLocalChange(change.newValue);
	}

	/**
	 * Detect and upload genuine local winners.
	 *
	 * Records identical to the last replica are ignored. Records equal to the
	 * last write or upload from the leader are echoes and are ignored. Other
	 * records are uploaded only when they beat the last known server state,
	 * so synchronization never creates a redundant revision.
	 */
	#applyLocalChange(newValue: unknown): void {
		const incoming = rulesToMap(parseRuleRecords(newValue));
		const outgoing = this.#pendingUploads(incoming);

		this.#replica = incoming;

		if (!this.#connected) {
			return;
		}

		for (const rule of outgoing) {
			this.#upload(rule);
		}
	}

	/**
	 * Collect the records a change from `previous` to `incoming` must upload.
	 *
	 * Pure detection: nothing is sent and no state changes, so the storage
	 * change path and an explicit flush agree on exactly which records are
	 * genuine local winners.
	 */
	#pendingUploads(incoming: Map<string, StyleRule>): StyleRule[] {
		const previous = this.#replica;
		const outgoing: StyleRule[] = [];
		const collected = new Set<string>();

		for (const [id, rule] of incoming) {
			const before = previous.get(id);
			if (
				before !== undefined &&
				canonicalRuleEncoding(before) === canonicalRuleEncoding(rule)
			) {
				continue;
			}

			const known = this.#serverKnown.get(id);
			if (known !== undefined) {
				const encoding = canonicalRuleEncoding(rule);
				if (encoding === canonicalRuleEncoding(known)) {
					continue;
				}
				if (compareRules(rule, known) <= 0) {
					continue;
				}
			}

			outgoing.push(rule);
			collected.add(id);
		}

		// A record whose upload failed is retried even though storage did not
		// change again, unless it was superseded or the leader now holds it.
		for (const [id, encoding] of this.#unsent) {
			if (collected.has(id)) {
				continue;
			}
			const rule = incoming.get(id);
			if (rule === undefined || canonicalRuleEncoding(rule) !== encoding) {
				this.#unsent.delete(id);
				continue;
			}
			const known = this.#serverKnown.get(id);
			if (known !== undefined && canonicalRuleEncoding(known) === encoding) {
				this.#unsent.delete(id);
				continue;
			}
			outgoing.push(rule);
		}

		return outgoing;
	}

	/**
	 * Send one rule update and remember an upload that did not leave.
	 *
	 * A failed upload stays pending until a later flush retries it or a
	 * handshake supplies the record, so a retry never reports a false success.
	 */
	#upload(rule: StyleRule): boolean {
		const sent = this.#send({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-update",
			rule,
		});
		if (sent) {
			this.#serverKnown.set(rule.id, rule);
			this.#unsent.delete(rule.id);
		} else {
			this.#unsent.set(rule.id, canonicalRuleEncoding(rule));
		}
		return sent;
	}

	// --- storage and wake wiring --------------------------------------------

	async #refreshReplica(): Promise<Map<string, StyleRule>> {
		try {
			this.#replica = await this.#storage.read();
		} catch (error) {
			this.#errors.push(`Failed to read rules: ${String(error)}`);
		}
		return this.#replica;
	}

	#ensureAlarm(): void {
		try {
			const result = this.#chrome.alarms?.create(RECONNECT_ALARM_NAME, {
				periodInMinutes: RECONNECT_ALARM_PERIOD_MINUTES,
			});
			if (result instanceof Promise) {
				void result.catch(() => {
					// A missing alarm permission leaves event-driven retries only.
				});
			}
		} catch {
			// Alarms are an optimization; wake events still retry.
		}
	}

	readonly #onAlarm = (alarm: { name: string }): void => {
		if (alarm.name === RECONNECT_ALARM_NAME) {
			this.wake();
		}
	};

	readonly #onWake = (): void => {
		this.wake();
	};

	readonly #onInstallOrStartup = (): void => {
		this.#ensureAlarm();
		this.wake();
	};

	readonly #onRuntimeMessage = (): void => {
		this.wake();
	};

	readonly #onStorageChanged = (
		changes: Record<string, StorageChange>,
		areaName: string,
	): void => {
		this.#handleStorageChanged(changes, areaName);
	};

	#registerListeners(): void {
		const chrome = this.#chrome;
		chrome.storage.onChanged.addListener(this.#onStorageChanged);
		chrome.alarms?.onAlarm.addListener(this.#onAlarm);
		chrome.runtime?.onStartup?.addListener(this.#onInstallOrStartup);
		chrome.runtime?.onInstalled?.addListener(this.#onInstallOrStartup);
		chrome.runtime?.onMessage?.addListener(this.#onRuntimeMessage);
		chrome.tabs?.onActivated?.addListener(this.#onWake);
		chrome.tabs?.onUpdated?.addListener(this.#onWake);
		chrome.webNavigation?.onCommitted?.addListener(this.#onWake);
	}

	#unregisterListeners(): void {
		const chrome = this.#chrome;
		chrome.storage.onChanged.removeListener?.(this.#onStorageChanged);
		chrome.alarms?.onAlarm.removeListener?.(this.#onAlarm);
		chrome.runtime?.onStartup?.removeListener?.(this.#onInstallOrStartup);
		chrome.runtime?.onInstalled?.removeListener?.(this.#onInstallOrStartup);
		chrome.runtime?.onMessage?.removeListener?.(this.#onRuntimeMessage);
		chrome.tabs?.onActivated?.removeListener?.(this.#onWake);
		chrome.tabs?.onUpdated?.removeListener?.(this.#onWake);
		chrome.webNavigation?.onCommitted?.removeListener?.(this.#onWake);
	}
}

/** Create a controller with the default URL and clock. */
export function createSyncController(
	options: SyncControllerOptions,
): SyncController {
	return new SyncController(options);
}
