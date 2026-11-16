/**
 * Popup Chrome adapter tests.
 *
 * Every browser call goes through the structural fake, so the tests fix the
 * exact query shape, the accepted URL forms, the event filters, and the
 * listener cleanup the real Popup depends on.
 */
import { describe, expect, it } from "vitest";
import {
	createPopupChromeAdapter,
	PAUSED_ORIGINS_STORAGE_KEY,
	POPUP_TABS_QUERY,
	RULES_STORAGE_KEY,
	resolveTabContext,
} from "../lib/chrome-adapter";
import { FakePopupChrome, makeRule } from "./fakes";

const URL = "https://example.test/page";
const ORIGIN = "https://example.test";

function adapterFor(chrome: FakePopupChrome) {
	return createPopupChromeAdapter({ chrome });
}

describe("tab context resolution", () => {
	it("accepts only a normal active tab with an HTTP(S) URL", () => {
		expect(
			resolveTabContext([{ id: 7, active: true, url: `${URL}?tab=1#top` }]),
		).toEqual({
			kind: "eligible",
			tab: { tabId: 7, url: `${URL}?tab=1#top`, origin: ORIGIN },
		});

		expect(
			resolveTabContext([{ id: 7, active: true, url: URL }]),
		).toMatchObject({ kind: "eligible" });
	});

	it("reports missing, inactive, and non-normal tabs as unavailable", () => {
		expect(resolveTabContext([])).toEqual({
			kind: "unavailable",
			reason: "no-active-tab",
		});
		expect(resolveTabContext([{ id: 3, active: false, url: URL }])).toEqual({
			kind: "unavailable",
			reason: "no-active-tab",
		});
		expect(
			resolveTabContext([
				{ id: 3, active: true, windowType: "popup", url: URL },
			]),
		).toEqual({ kind: "unavailable", reason: "no-active-tab" });
		expect(resolveTabContext([{ active: true, url: URL }])).toEqual({
			kind: "unavailable",
			reason: "no-active-tab",
		});
	});

	it("rejects restricted, malformed, and missing URLs", () => {
		expect(
			resolveTabContext([{ id: 1, active: true, url: "chrome://settings" }]),
		).toEqual({ kind: "unavailable", reason: "unsupported-url" });
		expect(
			resolveTabContext([
				{ id: 1, active: true, url: "file:///C:/notes.html" },
			]),
		).toEqual({ kind: "unavailable", reason: "unsupported-url" });
		expect(
			resolveTabContext([{ id: 1, active: true, url: "not a url" }]),
		).toEqual({ kind: "unavailable", reason: "unsupported-url" });
		expect(resolveTabContext([{ id: 1, active: true }])).toEqual({
			kind: "unavailable",
			reason: "unsupported-url",
		});
	});
});

describe("popup snapshot reads", () => {
	it("queries the active tab in the last-focused normal window", async () => {
		const chrome = new FakePopupChrome({
			tab: { id: 7, active: true, url: URL },
			data: {
				[RULES_STORAGE_KEY]: [makeRule()],
				[PAUSED_ORIGINS_STORAGE_KEY]: [ORIGIN, 42],
			},
		});

		const snapshot = await adapterFor(chrome).read();

		expect(chrome.queries).toEqual([POPUP_TABS_QUERY]);
		expect(snapshot.tab).toEqual({
			kind: "eligible",
			tab: { tabId: 7, url: URL, origin: ORIGIN },
		});
		expect(snapshot.rules).toEqual([makeRule()]);
		// Non-string pause entries are ignored.
		expect(snapshot.pausedOrigins).toEqual([ORIGIN]);
	});

	it("skips one corrupt rule without hiding the valid rules", async () => {
		const chrome = new FakePopupChrome({
			tab: { id: 7, active: true, url: URL },
			data: {
				[RULES_STORAGE_KEY]: [
					makeRule({ id: "rule-a" }),
					{ id: "broken" },
					makeRule({ id: "rule-b" }),
				],
			},
		});

		const snapshot = await adapterFor(chrome).read();

		expect(snapshot.rules.map((rule) => rule.id)).toEqual(["rule-a", "rule-b"]);
	});

	it("treats missing storage keys as empty lists", async () => {
		const chrome = new FakePopupChrome({
			tab: { id: 7, active: true, url: URL },
		});

		const snapshot = await adapterFor(chrome).read();

		expect(snapshot.rules).toEqual([]);
		expect(snapshot.pausedOrigins).toEqual([]);
	});

	it("surfaces an unreadable tab query as a rejected read", async () => {
		const chrome = new FakePopupChrome({
			tab: { id: 7, active: true, url: URL },
			queryError: "No permission",
		});

		await expect(adapterFor(chrome).read()).rejects.toThrow("No permission");
	});

	it("surfaces an unreadable storage area as a rejected read", async () => {
		const chrome = new FakePopupChrome({
			tab: { id: 7, active: true, url: URL },
			storageError: "Storage is unavailable",
		});

		await expect(adapterFor(chrome).read()).rejects.toThrow(
			"Storage is unavailable",
		);
	});
});

describe("popup subscriptions", () => {
	it("refreshes on the two relevant storage keys only", () => {
		const chrome = new FakePopupChrome({
			tab: { id: 7, active: true, url: URL },
		});
		let refreshes = 0;
		const unsubscribe = adapterFor(chrome).subscribe(() => {
			refreshes += 1;
		});

		chrome.emitStorageChange({ [RULES_STORAGE_KEY]: { newValue: [] } });
		chrome.emitStorageChange({
			[PAUSED_ORIGINS_STORAGE_KEY]: { newValue: [] },
		});
		chrome.emitStorageChange({ unrelated: { newValue: true } });
		chrome.emitStorageChange({ [RULES_STORAGE_KEY]: { newValue: [] } }, "sync");

		expect(refreshes).toBe(2);
		unsubscribe();
	});

	it("refreshes on activation and on an active-tab URL change only", () => {
		const chrome = new FakePopupChrome({
			tab: { id: 7, active: true, url: URL },
		});
		let refreshes = 0;
		const unsubscribe = adapterFor(chrome).subscribe(() => {
			refreshes += 1;
		});

		chrome.tabActivatedEvent.emit({ tabId: 7 });
		chrome.tabUpdatedEvent.emit(
			7,
			{ status: "loading" },
			{ id: 7, active: true, url: URL },
		);
		chrome.tabUpdatedEvent.emit(
			9,
			{ url: "https://other.test/" },
			{ id: 9, active: false },
		);
		chrome.tabUpdatedEvent.emit(
			7,
			{ url: "https://example.test/next" },
			{ id: 7, active: true },
		);

		expect(refreshes).toBe(2);
		unsubscribe();
	});

	it("removes every listener on cleanup", () => {
		const chrome = new FakePopupChrome({
			tab: { id: 7, active: true, url: URL },
		});
		let refreshes = 0;
		const unsubscribe = adapterFor(chrome).subscribe(() => {
			refreshes += 1;
		});

		expect(chrome.listenerCount).toBe(3);
		unsubscribe();
		// Cleanup is idempotent.
		unsubscribe();
		expect(chrome.listenerCount).toBe(0);

		chrome.emitStorageChange({ [RULES_STORAGE_KEY]: { newValue: [] } });
		chrome.tabActivatedEvent.emit({ tabId: 7 });
		expect(refreshes).toBe(0);
	});
});

describe("side panel access", () => {
	it("opens the panel for the resolved tab", async () => {
		const chrome = new FakePopupChrome({
			tab: { id: 7, active: true, url: URL },
		});

		await adapterFor(chrome).openSidePanel(7);

		expect(chrome.sidePanelCalls).toEqual([7]);
	});

	it("reports a rejected browser call", async () => {
		const chrome = new FakePopupChrome({
			tab: { id: 7, active: true, url: URL },
		});
		chrome.sidePanelError = "A user gesture is required";

		await expect(adapterFor(chrome).openSidePanel(7)).rejects.toThrow(
			"A user gesture is required",
		);
	});

	it("reports a missing side panel API", async () => {
		const chrome = new FakePopupChrome();
		const withoutPanel = {
			tabs: chrome.tabs,
			storage: chrome.storage,
		};

		await expect(
			createPopupChromeAdapter({ chrome: withoutPanel }).openSidePanel(1),
		).rejects.toThrow("The Side Panel API is not available");
	});
});
