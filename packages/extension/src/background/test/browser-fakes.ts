/**
 * Structural fakes for background browser-operation tests.
 *
 * Only the worker's structural interfaces are imported, so these fakes prove
 * the same code paths the built service worker uses without a browser.
 */

import { CONTENT_RESPONSE_TYPE } from "../../content/messages";
import type {
	BrowserTabsApiLike,
	BrowserWindowsApiLike,
	ChromeTabLike,
	Clock,
	TabsQueryInfoLike,
	TabUpdatePropertiesLike,
	WindowStateLike,
} from "../types";

/**
 * A minimal base64 PNG; the decode step only checks prefix and base64 shape.
 */
export const TINY_PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

export const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_BASE64}`;

/** Let every already-queued microtask run. */
export async function flushMicrotasks(): Promise<void> {
	for (let index = 0; index < 20; index += 1) {
		await Promise.resolve();
	}
}

/** Let pending microtasks and real (non-fake-clock) macrotasks run. */
export function flushTasks(): Promise<void> {
	return new Promise<void>((resolve) => {
		globalThis.setTimeout(resolve, 0);
	});
}

interface TimerEntry {
	at: number;
	handler: () => void;
}

/**
 * A monotonic fake clock with a manually advanced timer queue.
 *
 * Advancing runs every due timer in order and drains microtasks between
 * callbacks, so promise chains that schedule the next wait progress exactly
 * as they would online.
 */
export class ManualClock implements Clock {
	#now = 0;
	#nextId = 1;
	readonly #timers = new Map<number, TimerEntry>();

	readonly now = (): number => this.#now;

	get pending(): number {
		return this.#timers.size;
	}

	setTimeout(handler: () => void, ms: number): unknown {
		const id = this.#nextId;
		this.#nextId += 1;
		this.#timers.set(id, { at: this.#now + Math.max(0, ms), handler });
		return id;
	}

	clearTimeout(handle: unknown): void {
		if (typeof handle === "number") {
			this.#timers.delete(handle);
		}
	}

	setInterval(): unknown {
		// Keep-alive intervals never fire in these tests.
		const id = this.#nextId;
		this.#nextId += 1;
		return id;
	}

	clearInterval(handle: unknown): void {
		if (typeof handle === "number") {
			this.#timers.delete(handle);
		}
	}

	async advance(ms: number): Promise<void> {
		const target = this.#now + Math.max(0, ms);
		for (;;) {
			const due = [...this.#timers.entries()]
				.filter(([, timer]) => timer.at <= target)
				.sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
			if (due === undefined) {
				break;
			}
			const [id, timer] = due;
			this.#timers.delete(id);
			this.#now = Math.max(this.#now, timer.at);
			timer.handler();
			await flushMicrotasks();
		}
		this.#now = target;
		await flushMicrotasks();
	}
}

/** A tab the fake browser reports. */
export interface FakeTab {
	id: number;
	windowId: number;
	url: string;
	title: string;
	active: boolean;
	/** `false` models a tab Chrome cannot see; omitted means visible. */
	visible?: boolean;
}

/**
 * The tab shape Chrome reports.
 *
 * A fake tab is visible unless it opts out, so tests only set the hidden case
 * they care about.
 */
function reportTab(tab: FakeTab): ChromeTabLike {
	return { ...tab, visible: tab.visible !== false };
}

/** One recorded capture attempt. */
export interface CaptureRecord {
	windowId: number | undefined;
	startedAt: number;
}

/**
 * An in-memory `chrome.tabs` implementation.
 *
 * Queries honor the fields the resolver uses, activation changes the owning
 * window's active tab, and every capture records its start time.
 */
export class FakeBrowserTabs implements BrowserTabsApiLike {
	tabs: FakeTab[];
	lastFocusedWindowId: number;
	readonly windowTypes = new Map<number, TabsQueryInfoLike["windowType"]>();
	/** Window state per id; omitted windows report `normal`. */
	readonly windowStates = new Map<number, WindowStateLike>();

	readonly queries: TabsQueryInfoLike[] = [];
	readonly updates: Array<{
		tabId: number;
		properties: TabUpdatePropertiesLike;
	}> = [];
	readonly messages: Array<{ tabId: number; message: unknown }> = [];
	readonly captures: CaptureRecord[] = [];

	/** The data URL `captureVisibleTab` resolves with. */
	captureDataUrl: string = TINY_PNG_DATA_URL;
	/** When set, `captureVisibleTab` rejects with this value. */
	captureError: unknown = null;

	/** The content messaging adapter; `null` means no receiver exists. */
	messageHandler:
		| ((tabId: number, message: unknown) => Promise<unknown>)
		| null = null;

	/** The `chrome.windows` surface the capture gate reads. */
	readonly windows: BrowserWindowsApiLike = {
		get: async (windowId) => {
			const state = this.windowStates.get(windowId);
			if (state === undefined && !this.windowTypes.has(windowId)) {
				throw new Error(`No window with id: ${windowId}`);
			}
			return { id: windowId, state: state ?? "normal" };
		},
	};

	readonly #now: () => number;

	constructor(
		tabs: FakeTab[],
		options: {
			lastFocusedWindowId?: number;
			now?: () => number;
		} = {},
	) {
		this.tabs = tabs;
		this.lastFocusedWindowId = options.lastFocusedWindowId ?? 1;
		this.#now = options.now ?? (() => 0);
		for (const tab of tabs) {
			if (!this.windowTypes.has(tab.windowId)) {
				this.windowTypes.set(tab.windowId, "normal");
			}
		}
	}

	async query(info: TabsQueryInfoLike): Promise<ChromeTabLike[]> {
		this.queries.push(info);
		return this.tabs
			.filter((tab) => {
				if (info.windowId !== undefined && tab.windowId !== info.windowId) {
					return false;
				}
				if (
					info.lastFocusedWindow === true &&
					tab.windowId !== this.lastFocusedWindowId
				) {
					return false;
				}
				if (info.active === true && !tab.active) {
					return false;
				}
				if (info.windowType !== undefined) {
					return this.windowTypes.get(tab.windowId) === info.windowType;
				}
				return true;
			})
			.map((tab) => reportTab(tab));
	}

	async get(tabId: number): Promise<ChromeTabLike> {
		const tab = this.tabs.find((candidate) => candidate.id === tabId);
		if (tab === undefined) {
			throw new Error(`No tab with id: ${tabId}`);
		}
		return reportTab(tab);
	}

	async update(
		tabId: number,
		properties: TabUpdatePropertiesLike,
	): Promise<ChromeTabLike> {
		this.updates.push({ tabId, properties });
		const tab = this.tabs.find((candidate) => candidate.id === tabId);
		if (tab === undefined) {
			throw new Error(`No tab with id: ${tabId}`);
		}
		if (properties.active === true) {
			for (const candidate of this.tabs) {
				if (candidate.windowId === tab.windowId) {
					candidate.active = candidate.id === tabId;
				}
			}
		}
		return reportTab(tab);
	}

	async sendMessage(tabId: number, message: unknown): Promise<unknown> {
		this.messages.push({ tabId, message });
		const handler = this.messageHandler;
		if (handler === null) {
			throw new Error(
				"Could not establish connection. Receiving end does not exist.",
			);
		}
		return handler(tabId, message);
	}

	async captureVisibleTab(
		windowId?: number,
		_options?: { format?: "png" | "jpeg"; quality?: number },
	): Promise<string> {
		this.captures.push({ windowId, startedAt: this.#now() });
		if (this.captureError !== null) {
			throw this.captureError;
		}
		return this.captureDataUrl;
	}
}

/** A content request as the fake channel observed it. */
export interface ContentRequestRecord {
	tabId: number;
	requestId: string;
	operation: string;
	params: unknown;
}

function parseRequest(raw: unknown): ContentRequestRecord {
	const message = raw as {
		requestId?: unknown;
		operation?: unknown;
		params?: unknown;
	};
	return {
		tabId: 0,
		requestId: typeof message.requestId === "string" ? message.requestId : "",
		operation:
			typeof message.operation === "string" ? message.operation : "unknown",
		params: message.params,
	};
}

/** Build one successful content response envelope. */
export function contentEnvelope(requestId: string, result: unknown): unknown {
	return { type: CONTENT_RESPONSE_TYPE, requestId, ok: true, result };
}

/** Build one failed content response envelope. */
export function contentErrorEnvelope(
	requestId: string,
	code: string,
	message: string,
): unknown {
	return {
		type: CONTENT_RESPONSE_TYPE,
		requestId,
		ok: false,
		error: { code, message },
	};
}

/** The valid result each operation returns in the happy path. */
export function defaultContentResults(): Record<string, unknown> {
	return {
		inspect_dom: {
			operation: "inspect_dom",
			root: { tag: "body", classes: [], children: [] },
			truncated: false,
		},
		get_computed_styles: {
			operation: "get_computed_styles",
			matches: [],
			truncated: false,
		},
		capture_prepare: { prepared: true, suppressed: false },
		capture_restore: { restored: true },
	};
}

/**
 * A scripted content channel that records every request.
 *
 * `overrides` replaces the default result for one operation, which lets a
 * test simulate malformed or failing page responses without a real listener.
 */
export function scriptedContentChannel(
	overrides: Record<string, unknown> = {},
): {
	handler(tabId: number, raw: unknown): Promise<unknown>;
	requests: ContentRequestRecord[];
} {
	const results = { ...defaultContentResults(), ...overrides };
	const requests: ContentRequestRecord[] = [];
	return {
		requests,
		async handler(tabId, raw) {
			const request = { ...parseRequest(raw), tabId };
			requests.push(request);
			const result = results[request.operation];
			if (result === undefined) {
				return contentErrorEnvelope(
					request.requestId,
					"UNSUPPORTED_OPERATION",
					"Unsupported operation",
				);
			}
			return contentEnvelope(request.requestId, result);
		},
	};
}

/** One deferred content request a test can settle by hand. */
export interface PendingContentRequest {
	tabId: number;
	request: ContentRequestRecord;
	settle(result: unknown): void;
	settleRaw(response: unknown): void;
	fail(error: unknown): void;
}

/**
 * A content channel that holds every request until the test settles it.
 *
 * This is how late-response and disconnection ordering are proven without
 * sleeping or relying on transport timing.
 */
export class DeferredContentChannel {
	readonly pending: PendingContentRequest[] = [];
	readonly requests: ContentRequestRecord[] = [];

	readonly handler = (tabId: number, raw: unknown): Promise<unknown> =>
		new Promise<unknown>((resolve, reject) => {
			const request = { ...parseRequest(raw), tabId };
			this.requests.push(request);
			this.pending.push({
				tabId,
				request,
				settle: (result) => resolve(contentEnvelope(request.requestId, result)),
				settleRaw: (response) => resolve(response),
				fail: (error) => reject(error),
			});
		});

	/** The request at `index`, or the latest one. */
	at(index: number): PendingContentRequest {
		const request = this.pending[index];
		if (request === undefined) {
			throw new Error(`No pending content request at index ${index}`);
		}
		return request;
	}

	latest(): PendingContentRequest {
		const request = this.pending.at(-1);
		if (request === undefined) {
			throw new Error("No pending content request");
		}
		return request;
	}
}
