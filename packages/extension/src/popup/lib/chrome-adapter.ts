/**
 * Chrome adapter for the toolbar Popup.
 *
 * The adapter owns every browser access the Popup needs: the active tab in
 * the last-focused normal window, the two extension-storage keys, the change
 * subscriptions that make an open Popup live, and the gesture-safe Side Panel
 * call. All dependencies are structural so component and controller tests run
 * against in-memory fakes instead of the real `chrome` namespace.
 */
import type { StyleRule } from "@redesign-anything/shared";
import { StyleRuleSchema } from "@redesign-anything/shared";

/** The extension-storage key that holds every stored rule. */
export const RULES_STORAGE_KEY = "rules";

/** The extension-storage key that holds paused origins. */
export const PAUSED_ORIGINS_STORAGE_KEY = "pausedOrigins";

/** A single `chrome.storage.onChanged` record. */
export interface PopupStorageChange {
	newValue?: unknown;
	oldValue?: unknown;
}

/** Listener shape for `chrome.storage.onChanged`. */
export type PopupStorageChangedListener = (
	changes: Record<string, PopupStorageChange>,
	areaName: string,
) => void;

/** A minimal extension event with optional listener removal. */
export interface PopupChromeEvent<TArgs extends unknown[]> {
	addListener(listener: (...args: TArgs) => void): void;
	removeListener?(listener: (...args: TArgs) => void): void;
}

/** The activation event payload the adapter reads. */
export interface PopupTabActivatedInfo {
	tabId: number;
	windowId?: number;
}

/** The update payload the adapter reads. */
export interface PopupTabChangeInfo {
	/** Present only for a document navigation. */
	url?: string;
	status?: string;
}

/**
 * One tab as Chrome reports it.
 *
 * Every field is optional because a restricted or discarded tab may omit
 * metadata and because Chrome's real shape is wider than the Popup needs.
 */
export interface PopupTabLike {
	id?: number;
	url?: string;
	active?: boolean;
	windowType?: string;
}

/**
 * The tab query the Popup always sends.
 *
 * `windowType: "normal"` excludes app windows, popups, and devtools windows,
 * so the Popup never reports a tab the user cannot see as a browser page.
 */
export interface PopupTabsQuery {
	active: true;
	lastFocusedWindow: true;
	windowType: "normal";
}

/** The `chrome.tabs` surface the Popup needs. */
export interface PopupTabsLike {
	query(query: PopupTabsQuery): Promise<readonly PopupTabLike[]>;
	onActivated?: PopupChromeEvent<[PopupTabActivatedInfo]>;
	onUpdated?: PopupChromeEvent<[number, PopupTabChangeInfo, PopupTabLike]>;
}

/** The `chrome.sidePanel` surface the Popup needs. */
export interface PopupSidePanelLike {
	open(options: { tabId: number }): Promise<void>;
}

/** The `chrome` surface the Popup needs. */
export interface PopupChromeLike {
	tabs: PopupTabsLike;
	storage: {
		local: {
			get(keys: readonly string[]): Promise<Record<string, unknown>>;
		};
		onChanged?: PopupChromeEvent<[Record<string, PopupStorageChange>, string]>;
	};
	sidePanel?: PopupSidePanelLike;
}

/** The exact query the Popup sends to `chrome.tabs.query`. */
export const POPUP_TABS_QUERY: PopupTabsQuery = {
	active: true,
	lastFocusedWindow: true,
	windowType: "normal",
};

/** The active tab the Popup can control. */
export interface PopupEligibleTab {
	tabId: number;
	url: string;
	origin: string;
}

/** Why the Popup cannot control the current context. */
export type PopupUnavailableReason = "no-active-tab" | "unsupported-url";

/** The resolved active-tab context. */
export type PopupTabContext =
	| { kind: "eligible"; tab: PopupEligibleTab }
	| { kind: "unavailable"; reason: PopupUnavailableReason };

/** One complete browser read. */
export interface PopupChromeSnapshot {
	tab: PopupTabContext;
	rules: StyleRule[];
	pausedOrigins: string[];
}

/** The browser surface the Popup state controller consumes. */
export interface PopupChromeAdapter {
	/** Read the active tab and the two storage keys once. */
	read(): Promise<PopupChromeSnapshot>;
	/** Subscribe to the events that invalidate a snapshot; returns cleanup. */
	subscribe(listener: () => void): () => void;
	/** Open the Side Panel for the given tab. */
	openSidePanel(tabId: number): Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate stored rule records individually.
 *
 * One corrupt record must not hide unrelated valid rules, so invalid entries
 * are skipped instead of rejecting the whole array. This mirrors the content
 * startup parser because the Popup must not import content code.
 */
export function parsePopupRules(value: unknown): StyleRule[] {
	if (!Array.isArray(value)) {
		return [];
	}

	const rules: StyleRule[] = [];
	for (const candidate of value) {
		const parsed = StyleRuleSchema.safeParse(candidate);
		if (parsed.success) {
			rules.push(parsed.data);
		}
	}

	return rules;
}

/** Validate the stored pause list, keeping only string origins. */
export function parsePopupPausedOrigins(value: unknown): string[] {
	if (!Array.isArray(value)) {
		return [];
	}

	return value.filter((origin): origin is string => typeof origin === "string");
}

/**
 * Resolve one queried tab into an eligible context or an unavailable reason.
 *
 * Only an active tab in a normal window whose URL parses with the HTTP(S)
 * protocol can be controlled. A `chrome://`, `file:`, extension, or missing
 * URL is reported as unsupported instead of being guessed at.
 */
export function resolveTabContext(
	tabs: readonly PopupTabLike[],
): PopupTabContext {
	const tab = tabs[0];
	if (tab === undefined || tab.id === undefined || tab.active !== true) {
		return { kind: "unavailable", reason: "no-active-tab" };
	}
	if (tab.windowType !== undefined && tab.windowType !== "normal") {
		return { kind: "unavailable", reason: "no-active-tab" };
	}
	if (tab.url === undefined) {
		return { kind: "unavailable", reason: "unsupported-url" };
	}

	let parsed: URL;
	try {
		parsed = new URL(tab.url);
	} catch {
		return { kind: "unavailable", reason: "unsupported-url" };
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return { kind: "unavailable", reason: "unsupported-url" };
	}

	return {
		kind: "eligible",
		tab: { tabId: tab.id, url: tab.url, origin: parsed.origin },
	};
}

/** Construction options for {@link createPopupChromeAdapter}. */
export interface PopupChromeAdapterOptions {
	chrome: PopupChromeLike;
}

/**
 * Create the Popup's Chrome adapter.
 *
 * A storage read failure rejects so the controller can show a bounded error.
 * A tab query failure is treated the same way: the Popup never invents an
 * eligible context.
 */
export function createPopupChromeAdapter(
	options: PopupChromeAdapterOptions,
): PopupChromeAdapter {
	const { chrome } = options;

	return {
		async read(): Promise<PopupChromeSnapshot> {
			const [tabs, stored] = await Promise.all([
				chrome.tabs.query(POPUP_TABS_QUERY),
				chrome.storage.local.get([
					RULES_STORAGE_KEY,
					PAUSED_ORIGINS_STORAGE_KEY,
				]),
			]);
			const data = isRecord(stored) ? stored : {};

			return {
				tab: resolveTabContext(Array.isArray(tabs) ? tabs : []),
				rules: parsePopupRules(data[RULES_STORAGE_KEY]),
				pausedOrigins: parsePopupPausedOrigins(
					data[PAUSED_ORIGINS_STORAGE_KEY],
				),
			};
		},

		subscribe(listener: () => void): () => void {
			const onStorageChanged: PopupStorageChangedListener = (
				changes,
				areaName,
			) => {
				if (areaName !== "local") {
					return;
				}
				if (
					!(RULES_STORAGE_KEY in changes) &&
					!(PAUSED_ORIGINS_STORAGE_KEY in changes)
				) {
					return;
				}
				listener();
			};

			// Any activation can change which tab the Popup controls.
			const onActivated = (): void => {
				listener();
			};

			// Only a URL change of the active tab invalidates the snapshot.
			// Status, title, favicon, and audio updates are noise.
			const onUpdated = (
				_tabId: number,
				changeInfo: PopupTabChangeInfo,
				tab: PopupTabLike,
			): void => {
				if (changeInfo.url === undefined || tab.active !== true) {
					return;
				}
				listener();
			};

			const storageChange = chrome.storage.onChanged;
			const activated = chrome.tabs.onActivated;
			const updated = chrome.tabs.onUpdated;

			storageChange?.addListener(onStorageChanged);
			activated?.addListener(onActivated);
			updated?.addListener(onUpdated);

			let subscribed = true;
			return () => {
				if (!subscribed) {
					return;
				}
				subscribed = false;
				storageChange?.removeListener?.(onStorageChanged);
				activated?.removeListener?.(onActivated);
				updated?.removeListener?.(onUpdated);
			};
		},

		async openSidePanel(tabId: number): Promise<void> {
			if (chrome.sidePanel === undefined) {
				throw new Error("The Side Panel API is not available");
			}
			await chrome.sidePanel.open({ tabId });
		},
	};
}
