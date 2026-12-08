/**
 * Resolve the tab that a browser request acts on.
 *
 * The resolver owns every decision about which tab is a target:
 *
 * - An explicit ID loads exactly that tab and never substitutes another.
 * - Without an ID, the active tab of the last-focused `normal` window wins.
 * - Tabs that cannot host the content script are rejected, never redirected.
 *
 * `chrome.tabs` stays injected so every failure path is unit-testable.
 */
import { BROWSER_ERROR_CODES, BrowserOperationError } from "./browser-errors";
import type {
	BrowserTabsApiLike,
	ChromeTabLike,
	ResolvedBrowserTarget,
} from "./types";

/** URL schemes that can host the extension content script. */
export const INSPECTABLE_PROTOCOLS: ReadonlySet<string> = new Set([
	"http:",
	"https:",
]);

/**
 * Whether a URL can host the extension content script.
 *
 * Anything unparseable or outside HTTP(S) is treated as restricted; a
 * `chrome:`, `file:`, `about:`, or `data:` page has no guaranteed listener.
 */
export function isInspectableUrl(url: string): boolean {
	try {
		return INSPECTABLE_PROTOCOLS.has(new URL(url).protocol);
	} catch {
		return false;
	}
}

function isPositiveInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function metadata(value: unknown): string {
	return typeof value === "string" ? value : "";
}

/**
 * The target resolver used by inspection and screenshot requests.
 */
export class BrowserTargetResolver {
	readonly #tabs: BrowserTabsApiLike;

	constructor(tabs: BrowserTabsApiLike) {
		this.#tabs = tabs;
	}

	/**
	 * Resolve an explicit tab, or the last-focused window's active tab.
	 *
	 * @throws {BrowserOperationError} `target_not_found` when an explicit tab
	 *   no longer exists, `target_unavailable` when no active standard-window
	 *   tab can be resolved, and `target_restricted` when the resolved tab
	 *   cannot host the content script.
	 */
	async resolve(tabId?: number): Promise<ResolvedBrowserTarget> {
		const tab =
			tabId === undefined ? await this.#activeTab() : await this.#load(tabId);
		return this.#toTarget(tab);
	}

	async #load(tabId: number): Promise<ChromeTabLike> {
		let tab: ChromeTabLike;
		try {
			tab = await this.#tabs.get(tabId);
		} catch {
			throw new BrowserOperationError(
				BROWSER_ERROR_CODES.targetNotFound,
				`Tab ${tabId} does not exist`,
			);
		}
		if (!isPositiveInteger(tab.id)) {
			throw new BrowserOperationError(
				BROWSER_ERROR_CODES.targetNotFound,
				`Tab ${tabId} does not exist`,
			);
		}
		return tab;
	}

	/**
	 * Select the active tab in the last-focused normal window.
	 *
	 * The query is deliberately narrow: a popup, app window, or merely
	 * focused background window cannot become an implicit target. When the
	 * query yields no active tab the request fails instead of picking an
	 * unrelated entry.
	 */
	async #activeTab(): Promise<ChromeTabLike> {
		let tabs: ChromeTabLike[];
		try {
			tabs = await this.#tabs.query({
				lastFocusedWindow: true,
				windowType: "normal",
			});
		} catch {
			throw new BrowserOperationError(
				BROWSER_ERROR_CODES.targetUnavailable,
				"No browser window is available for the request",
			);
		}

		const active = tabs.find(
			(tab) => isPositiveInteger(tab.id) && tab.active === true,
		);
		if (active === undefined) {
			throw new BrowserOperationError(
				BROWSER_ERROR_CODES.targetUnavailable,
				"No active tab exists in the last-focused browser window",
			);
		}
		return active;
	}

	#toTarget(tab: ChromeTabLike): ResolvedBrowserTarget {
		const tabId = tab.id;
		if (!isPositiveInteger(tabId)) {
			throw new BrowserOperationError(
				BROWSER_ERROR_CODES.targetNotFound,
				"The tab has no usable identifier",
			);
		}
		if (!isPositiveInteger(tab.windowId)) {
			throw new BrowserOperationError(
				BROWSER_ERROR_CODES.targetUnavailable,
				`Tab ${tabId} has no usable window`,
			);
		}

		const url = metadata(tab.url);
		if (!isInspectableUrl(url)) {
			throw new BrowserOperationError(
				BROWSER_ERROR_CODES.targetRestricted,
				`Tab ${tabId} cannot host the extension content script`,
			);
		}

		const target: ResolvedBrowserTarget = {
			tabId,
			windowId: tab.windowId,
			url,
			title: metadata(tab.title),
			active: tab.active === true,
		};
		if (tab.visible !== undefined) {
			target.visible = tab.visible;
		}
		return target;
	}
}
