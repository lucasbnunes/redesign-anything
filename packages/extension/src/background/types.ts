/**
 * Structural browser and socket interfaces for the MV3 background worker.
 *
 * Everything the background controller touches is injected through these
 * structural types, so unit tests can supply in-memory fakes and the worker
 * never depends on Node modules, React, or `ws`.
 */

/** A single `chrome.storage.onChanged` record. */
export interface StorageChange {
	oldValue?: unknown;
	newValue?: unknown;
}

/** Listener shape for `chrome.storage.onChanged`. */
export type StorageChangedListener = (
	changes: Record<string, StorageChange>,
	areaName: string,
) => void;

/** A minimal extension event with optional listener removal. */
export interface ListenerEventLike<TArgs extends unknown[]> {
	addListener(listener: (...args: TArgs) => void): void;
	removeListener?(listener: (...args: TArgs) => void): void;
}

/** The `chrome.storage.local` surface the worker needs. */
export interface StorageAreaLike {
	get(keys: string | readonly string[]): Promise<Record<string, unknown>>;
	set(items: Record<string, unknown>): Promise<void>;
}

/** The `chrome.alarms.create` options used by the reconnect retry. */
export interface AlarmCreateInfoLike {
	delayInMinutes?: number;
	periodInMinutes?: number;
	when?: number;
}

/** The `chrome.alarms` surface used for the one-minute retry. */
export interface AlarmsApiLike {
	create(name: string, info: AlarmCreateInfoLike): void | Promise<void>;
	onAlarm: ListenerEventLike<[{ name: string }]>;
}

/** The `chrome.runtime` surface used for wake triggers. */
export interface RuntimeApiLike {
	id?: string;
	onStartup?: ListenerEventLike<[]>;
	onInstalled?: ListenerEventLike<[unknown]>;
	onMessage?: ListenerEventLike<
		[
			message: unknown,
			sender: unknown,
			sendResponse?: (response?: unknown) => void,
		]
	>;
}

/** The `chrome.tabs` surface used for wake triggers. */
export interface TabsApiLike {
	onActivated?: ListenerEventLike<[{ tabId: number }]>;
	onUpdated?: ListenerEventLike<[tabId: number, changeInfo: unknown]>;
}

/**
 * One tab as Chrome reports it.
 *
 * Every field is optional because a restricted or discarded tab may omit
 * metadata, and because Chrome's structural shape is wider than this worker
 * needs.
 */
export interface ChromeTabLike {
	id?: number;
	windowId?: number;
	url?: string;
	title?: string;
	active?: boolean;
	/**
	 * Whether the tab is visible in its window.
	 *
	 * `false` is the positive hidden signal the capture gate rejects on;
	 * `undefined` is unknown and never blocks a capture.
	 */
	visible?: boolean;
}

/** The window states Chrome reports through `chrome.windows`. */
export type WindowStateLike =
	| "normal"
	| "minimized"
	| "maximized"
	| "fullscreen"
	| "locked-fullscreen";

/** One window as Chrome reports it. */
export interface ChromeWindowLike {
	id?: number;
	state?: WindowStateLike;
}

/**
 * The `chrome.windows` surface the capture gate needs.
 *
 * It has its own namespace because Chrome keeps tab and window lookups
 * apart, so `get` here is the window lookup, not `chrome.tabs.get`.
 */
export interface BrowserWindowsApiLike {
	get(windowId: number): Promise<ChromeWindowLike>;
}

/**
 * The `chrome.tabs.query` filter subset the resolver and service use.
 *
 * `lastFocusedWindow` and `windowType` keep implicit resolution on a standard
 * browser window; `windowId` selects the window that owns one tab.
 */
export interface TabsQueryInfoLike {
	active?: boolean;
	lastFocusedWindow?: boolean;
	windowId?: number;
	windowType?: "normal" | "popup" | "panel" | "app" | "devtools";
}

/** The activation fields `chrome.tabs.update` accepts. */
export interface TabUpdatePropertiesLike {
	active?: boolean;
}

/**
 * The `chrome.tabs` operations browser requests need.
 *
 * Keeping Chrome namespace access behind this structure is what lets target
 * and failure behavior be unit-tested without a real browser.
 */
export interface BrowserTabsApiLike {
	query(queryInfo: TabsQueryInfoLike): Promise<ChromeTabLike[]>;
	get(tabId: number): Promise<ChromeTabLike>;
	update(
		tabId: number,
		properties: TabUpdatePropertiesLike,
	): Promise<ChromeTabLike>;
	sendMessage(tabId: number, message: unknown): Promise<unknown>;
	captureVisibleTab(
		windowId?: number,
		options?: { format?: "png" | "jpeg"; quality?: number },
	): Promise<string>;
}

/** A resolved browser operation target. */
export interface ResolvedBrowserTarget {
	tabId: number;
	windowId: number;
	url: string;
	title: string;
	active: boolean;
	/** Whether the tab is visible; `undefined` means Chrome did not report it. */
	visible?: boolean;
}

/** The `chrome.webNavigation` surface used for wake triggers. */
export interface WebNavigationApiLike {
	onCommitted?: ListenerEventLike<[details: unknown]>;
}

/** The complete structural Chrome surface injected into the controller. */
export interface ChromeLike {
	storage: {
		local: StorageAreaLike;
		onChanged: ListenerEventLike<
			[changes: Record<string, StorageChange>, areaName: string]
		>;
	};
	alarms?: AlarmsApiLike;
	runtime?: RuntimeApiLike;
	tabs?: TabsApiLike;
	webNavigation?: WebNavigationApiLike;
}

/** Timers and clocks the controller and scheduler use. */
export interface Clock {
	setTimeout(handler: () => void, ms: number): unknown;
	clearTimeout(handle: unknown): void;
	setInterval(handler: () => void, ms: number): unknown;
	clearInterval(handle: unknown): void;
}

/** The system clock, resolved lazily so fake timers can intercept it. */
export const systemClock: Clock = {
	setTimeout(handler, ms) {
		return globalThis.setTimeout(handler, ms);
	},
	clearTimeout(handle) {
		globalThis.clearTimeout(handle as number);
	},
	setInterval(handler, ms) {
		return globalThis.setInterval(handler, ms);
	},
	clearInterval(handle) {
		globalThis.clearInterval(handle as number);
	},
};

/**
 * The native `WebSocket` subset used by the client wrapper.
 *
 * `readyState` is informational; the wrapper tracks its own open state so
 * fakes do not have to reproduce every browser transition.
 */
export interface WebSocketLike {
	readyState: number;
	send(data: string): void;
	close(code?: number, reason?: string): void;
	onopen: ((event: unknown) => void) | null;
	onmessage: ((event: { data: unknown }) => void) | null;
	onclose: ((event: unknown) => void) | null;
	onerror: ((event: unknown) => void) | null;
}

/** Creates a socket for the bridge URL. */
export type WebSocketFactory = (url: string) => WebSocketLike;
