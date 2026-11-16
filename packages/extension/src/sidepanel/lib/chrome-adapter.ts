/**
 * Chrome adapter for the Side Panel rule manager.
 *
 * The adapter owns every browser access the panel needs: the active tab in the
 * last-focused normal window, the three extension-storage keys the rule
 * manager observes, the change subscriptions that keep an open panel live, and
 * the load-time preview cleanup. All dependencies are structural so controller
 * and component tests run against in-memory fakes instead of the real `chrome`
 * namespace.
 */
import type {
	CssPreviewEntry,
	CssPreviewsRecord,
	StyleRule,
} from "@redesign-anything/shared";
import {
	CssPreviewsRecordSchema,
	StyleRuleSchema,
} from "@redesign-anything/shared";

/** The extension-storage key that holds every stored rule. */
export const RULES_STORAGE_KEY = "rules";

/** The extension-storage key that holds paused origins. */
export const PAUSED_ORIGINS_STORAGE_KEY = "pausedOrigins";

/** The extension-storage key that holds ephemeral CSS previews. */
export const CSS_PREVIEWS_STORAGE_KEY = "cssPreviews";

/** A single `chrome.storage.onChanged` record. */
export interface SidePanelStorageChange {
	newValue?: unknown;
	oldValue?: unknown;
}

/** Listener shape for `chrome.storage.onChanged`. */
export type SidePanelStorageChangedListener = (
	changes: Record<string, SidePanelStorageChange>,
	areaName: string,
) => void;

/** A minimal extension event with optional listener removal. */
export interface SidePanelChromeEvent<TArgs extends unknown[]> {
	addListener(listener: (...args: TArgs) => void): void;
	removeListener?(listener: (...args: TArgs) => void): void;
}

/** The activation event payload the adapter reads. */
export interface SidePanelTabActivatedInfo {
	tabId: number;
	windowId?: number;
}

/** The update payload the adapter reads. */
export interface SidePanelTabChangeInfo {
	/** Present only for a document navigation. */
	url?: string;
	status?: string;
}

/**
 * One tab as Chrome reports it.
 *
 * Every field is optional because a restricted or discarded tab may omit
 * metadata and because Chrome's real shape is wider than the panel needs.
 */
export interface SidePanelTabLike {
	id?: number;
	url?: string;
	active?: boolean;
	windowType?: string;
}

/**
 * The tab query the Side Panel always sends.
 *
 * `windowType: "normal"` excludes app windows, popups, and devtools windows,
 * so the panel never highlights rules for a tab the user cannot see as a
 * browser page.
 */
export interface SidePanelTabsQuery {
	active: true;
	lastFocusedWindow: true;
	windowType: "normal";
}

/** The `chrome.tabs` surface the panel needs. */
export interface SidePanelTabsLike {
	query(query: SidePanelTabsQuery): Promise<readonly SidePanelTabLike[]>;
	onActivated?: SidePanelChromeEvent<[SidePanelTabActivatedInfo]>;
	onUpdated?: SidePanelChromeEvent<
		[number, SidePanelTabChangeInfo, SidePanelTabLike]
	>;
}

/** The `chrome` surface the panel needs. */
export interface SidePanelChromeLike {
	tabs: SidePanelTabsLike;
	storage: {
		local: {
			get(keys: readonly string[]): Promise<Record<string, unknown>>;
			set(items: Record<string, unknown>): Promise<void>;
		};
		onChanged?: SidePanelChromeEvent<
			[Record<string, SidePanelStorageChange>, string]
		>;
	};
}

/** The exact query the panel sends to `chrome.tabs.query`. */
export const SIDE_PANEL_TABS_QUERY: SidePanelTabsQuery = {
	active: true,
	lastFocusedWindow: true,
	windowType: "normal",
};

/** The active tab the panel can highlight rules for. */
export interface SidePanelEligibleTab {
	tabId: number;
	url: string;
	origin: string;
}

/** Why the panel cannot resolve page context. */
export type SidePanelUnavailableReason = "no-active-tab" | "unsupported-url";

/** The resolved active-tab context. */
export type SidePanelTabContext =
	| { kind: "eligible"; tab: SidePanelEligibleTab }
	| { kind: "unavailable"; reason: SidePanelUnavailableReason };

/** One complete browser read. */
export interface SidePanelChromeSnapshot {
	tab: SidePanelTabContext;
	rules: StyleRule[];
	pausedOrigins: string[];
	cssPreviews: CssPreviewsRecord;
}

/** The browser surface the Side Panel state controller consumes. */
export interface SidePanelChromeAdapter {
	/** Read the active tab and the three storage keys once. */
	read(): Promise<SidePanelChromeSnapshot>;
	/** Subscribe to the events that invalidate a snapshot; returns cleanup. */
	subscribe(listener: () => void): () => void;
	/** Write one ephemeral preview entry, preserving every other entry. */
	writePreview(ruleId: string, entry: CssPreviewEntry): Promise<void>;
	/** Remove one ephemeral preview entry; a missing entry is a no-op. */
	removePreview(ruleId: string): Promise<void>;
	/** Remove every ephemeral preview; called once per panel load. */
	clearPreviews(): Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate stored rule records individually.
 *
 * One corrupt record must not hide unrelated valid rules, so invalid entries
 * are skipped instead of rejecting the whole array. This mirrors the content
 * startup parser because the panel must not import content code.
 */
export function parseSidePanelRules(value: unknown): StyleRule[] {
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
export function parseSidePanelPausedOrigins(value: unknown): string[] {
	if (!Array.isArray(value)) {
		return [];
	}

	return value.filter((origin): origin is string => typeof origin === "string");
}

/**
 * Validate the stored preview record.
 *
 * A corrupt record becomes an empty one; previews are ephemeral, so discarding
 * an unreadable draft is always safe.
 */
export function parseSidePanelCssPreviews(value: unknown): CssPreviewsRecord {
	const parsed = CssPreviewsRecordSchema.safeParse(value);
	return parsed.success ? parsed.data : {};
}

/**
 * Resolve one queried tab into an eligible context or an unavailable reason.
 *
 * Only an active tab in a normal window whose URL parses with the HTTP(S)
 * protocol can contribute a highlight. A `chrome://`, `file:`, extension, or
 * missing URL is reported as unsupported instead of being guessed at; the
 * rule list stays usable either way.
 */
export function resolveSidePanelTabContext(
	tabs: readonly SidePanelTabLike[],
): SidePanelTabContext {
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

/** Construction options for {@link createSidePanelChromeAdapter}. */
export interface SidePanelChromeAdapterOptions {
	chrome: SidePanelChromeLike;
}

/**
 * Create the Side Panel Chrome adapter.
 *
 * A storage or tab query failure rejects so the controller can show a bounded
 * error. The panel never invents an eligible context.
 */
export function createSidePanelChromeAdapter(
	options: SidePanelChromeAdapterOptions,
): SidePanelChromeAdapter {
	const { chrome } = options;

	/**
	 * Serialize read-modify-write turns on the preview record.
	 *
	 * One editor writes one entry at a time, but a debounced write and an
	 * explicit removal can overlap; the queue keeps a late read from
	 * resurrecting an entry another turn already removed.
	 */
	let previewTurn: Promise<void> = Promise.resolve();

	function updatePreviews(
		update: (record: CssPreviewsRecord) => CssPreviewsRecord | null,
	): Promise<void> {
		const turn = previewTurn.then(async () => {
			const stored = await chrome.storage.local.get([CSS_PREVIEWS_STORAGE_KEY]);
			const current = parseSidePanelCssPreviews(
				isRecord(stored) ? stored[CSS_PREVIEWS_STORAGE_KEY] : undefined,
			);
			const next = update({ ...current });
			if (next === null) {
				return;
			}
			await chrome.storage.local.set({ [CSS_PREVIEWS_STORAGE_KEY]: next });
		});
		// A failed turn must not block the next one; the caller still sees it.
		previewTurn = turn.catch(() => undefined);
		return turn;
	}

	return {
		async read(): Promise<SidePanelChromeSnapshot> {
			const [tabs, stored] = await Promise.all([
				chrome.tabs.query(SIDE_PANEL_TABS_QUERY),
				chrome.storage.local.get([
					RULES_STORAGE_KEY,
					PAUSED_ORIGINS_STORAGE_KEY,
					CSS_PREVIEWS_STORAGE_KEY,
				]),
			]);
			const data = isRecord(stored) ? stored : {};

			return {
				tab: resolveSidePanelTabContext(Array.isArray(tabs) ? tabs : []),
				rules: parseSidePanelRules(data[RULES_STORAGE_KEY]),
				pausedOrigins: parseSidePanelPausedOrigins(
					data[PAUSED_ORIGINS_STORAGE_KEY],
				),
				cssPreviews: parseSidePanelCssPreviews(data[CSS_PREVIEWS_STORAGE_KEY]),
			};
		},

		subscribe(listener: () => void): () => void {
			const onStorageChanged: SidePanelStorageChangedListener = (
				changes,
				areaName,
			) => {
				if (areaName !== "local") {
					return;
				}
				if (
					!(RULES_STORAGE_KEY in changes) &&
					!(PAUSED_ORIGINS_STORAGE_KEY in changes) &&
					!(CSS_PREVIEWS_STORAGE_KEY in changes)
				) {
					return;
				}
				listener();
			};

			// Any activation can change which tab the panel highlights for.
			const onActivated = (): void => {
				listener();
			};

			// Only a URL change of the active tab invalidates the highlight.
			// Status, title, favicon, and audio updates are noise.
			const onUpdated = (
				_tabId: number,
				changeInfo: SidePanelTabChangeInfo,
				tab: SidePanelTabLike,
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

		async writePreview(ruleId: string, entry: CssPreviewEntry): Promise<void> {
			await updatePreviews((record) => ({ ...record, [ruleId]: entry }));
		},

		async removePreview(ruleId: string): Promise<void> {
			await updatePreviews((record) => {
				if (!(ruleId in record)) {
					return null;
				}
				const { [ruleId]: _removed, ...rest } = record;
				return rest;
			});
		},

		async clearPreviews(): Promise<void> {
			// A killed panel cannot run cleanup, so every load starts from an
			// empty preview record instead of trusting the previous session.
			await chrome.storage.local.set({ [CSS_PREVIEWS_STORAGE_KEY]: {} });
		},
	};
}
