/**
 * `list_tabs` discovery for the background worker.
 *
 * Discovery deliberately does not resolve a target: restricted tabs still
 * appear so an agent learns they exist, and a tab without a numeric Chrome
 * identifier is left out because no later request could name it.
 */
import {
	type ListTabsResult,
	type StyleRule,
	selectActiveRules,
	type TabDescriptor,
} from "@redesign-anything/shared";
import { BROWSER_ERROR_CODES, BrowserOperationError } from "./browser-errors";
import type { RulesStorageAdapter } from "./storage";
import type { BrowserTabsApiLike, ChromeTabLike } from "./types";

/** Injectable `list_tabs` dependencies. */
export interface ListTabsOptions {
	tabs: BrowserTabsApiLike;
	storage: RulesStorageAdapter;
}

function isPositiveInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function metadata(value: unknown): string {
	return typeof value === "string" ? value : "";
}

/**
 * Describe the one tab, or `null` when it cannot be named later.
 *
 * A missing window ID or tab ID means no browser request could address the
 * entry, so it is omitted rather than reported with invented metadata.
 */
function describeTab(
	tab: ChromeTabLike,
	rules: readonly StyleRule[],
): TabDescriptor | null {
	if (!isPositiveInteger(tab.id) || !isPositiveInteger(tab.windowId)) {
		return null;
	}

	const url = metadata(tab.url);
	return {
		tabId: tab.id,
		windowId: tab.windowId,
		url,
		title: metadata(tab.title),
		active: tab.active === true,
		// Origin pause is intentionally not consulted: it hides presentation
		// without disabling the rule, and these IDs answer "what matches".
		matchedRuleIds: selectActiveRules(rules, url).map((rule) => rule.id),
	};
}

/**
 * Enumerate every discoverable tab with its currently matching rules.
 *
 * @throws {BrowserOperationError} `browser_unavailable` when Chrome or
 *   extension storage cannot be read.
 */
export async function listTabs(
	options: ListTabsOptions,
): Promise<ListTabsResult> {
	let chromeTabs: ChromeTabLike[];
	try {
		chromeTabs = await options.tabs.query({});
	} catch {
		throw new BrowserOperationError(
			BROWSER_ERROR_CODES.browserUnavailable,
			"Open tabs could not be listed",
		);
	}

	let rules: readonly StyleRule[];
	try {
		rules = [...(await options.storage.read()).values()];
	} catch {
		throw new BrowserOperationError(
			BROWSER_ERROR_CODES.browserUnavailable,
			"Stored rules could not be read",
		);
	}

	const tabs: TabDescriptor[] = [];
	for (const tab of chromeTabs) {
		const descriptor = describeTab(tab, rules);
		if (descriptor !== null) {
			tabs.push(descriptor);
		}
	}

	return { operation: "list_tabs", tabs };
}
