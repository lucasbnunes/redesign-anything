/**
 * Side Panel Chrome adapter tests.
 *
 * Every browser call goes through the structural fake, so the tests fix the
 * exact query shape, the accepted URL forms, the three observed storage keys,
 * the event filters, and the listener cleanup the real panel depends on.
 */
import { describe, expect, it } from "vitest";
import {
	CSS_PREVIEWS_STORAGE_KEY,
	createSidePanelChromeAdapter,
	PAUSED_ORIGINS_STORAGE_KEY,
	RULES_STORAGE_KEY,
	resolveSidePanelTabContext,
	SIDE_PANEL_TABS_QUERY,
} from "../lib/chrome-adapter";
import { FakeSidePanelChrome, makeRule } from "./fakes";

const URL = "https://example.test/page";
const ORIGIN = "https://example.test";

function adapterFor(chrome: FakeSidePanelChrome) {
	return createSidePanelChromeAdapter({ chrome });
}

describe("tab context resolution", () => {
	it("accepts only a normal active tab with an HTTP(S) URL", () => {
		expect(
			resolveSidePanelTabContext([
				{ id: 7, active: true, url: `${URL}?tab=1#top` },
			]),
		).toEqual({
			kind: "eligible",
			tab: { tabId: 7, url: `${URL}?tab=1#top`, origin: ORIGIN },
		});
	});

	it("reports missing, inactive, and non-normal tabs as unavailable", () => {
		expect(resolveSidePanelTabContext([])).toEqual({
			kind: "unavailable",
			reason: "no-active-tab",
		});
		expect(
			resolveSidePanelTabContext([{ id: 3, active: false, url: URL }]),
		).toEqual({ kind: "unavailable", reason: "no-active-tab" });
		expect(
			resolveSidePanelTabContext([
				{ id: 3, active: true, windowType: "popup", url: URL },
			]),
		).toEqual({ kind: "unavailable", reason: "no-active-tab" });
		expect(resolveSidePanelTabContext([{ active: true, url: URL }])).toEqual({
			kind: "unavailable",
			reason: "no-active-tab",
		});
	});

	it("rejects restricted, malformed, and missing URLs", () => {
		expect(
			resolveSidePanelTabContext([
				{ id: 1, active: true, url: "chrome://settings" },
			]),
		).toEqual({ kind: "unavailable", reason: "unsupported-url" });
		expect(
			resolveSidePanelTabContext([
				{ id: 1, active: true, url: "file:///C:/notes.html" },
			]),
		).toEqual({ kind: "unavailable", reason: "unsupported-url" });
		expect(
			resolveSidePanelTabContext([{ id: 1, active: true, url: "not a url" }]),
		).toEqual({ kind: "unavailable", reason: "unsupported-url" });
		expect(resolveSidePanelTabContext([{ id: 1, active: true }])).toEqual({
			kind: "unavailable",
			reason: "unsupported-url",
		});
	});
});

describe("side panel snapshot reads", () => {
	it("queries the active tab and reads the three managed keys", async () => {
		const chrome = new FakeSidePanelChrome({
			tab: { id: 7, active: true, url: URL },
			data: {
				[RULES_STORAGE_KEY]: [makeRule()],
				[PAUSED_ORIGINS_STORAGE_KEY]: [ORIGIN, 42],
				[CSS_PREVIEWS_STORAGE_KEY]: {
					"rule-a": { css: "body { color: blue; }", baseVersion: 1 },
				},
			},
		});

		const snapshot = await adapterFor(chrome).read();

		expect(chrome.queries).toEqual([SIDE_PANEL_TABS_QUERY]);
		expect(snapshot.tab).toEqual({
			kind: "eligible",
			tab: { tabId: 7, url: URL, origin: ORIGIN },
		});
		expect(snapshot.rules).toEqual([makeRule()]);
		// Non-string pause entries are ignored.
		expect(snapshot.pausedOrigins).toEqual([ORIGIN]);
		expect(snapshot.cssPreviews).toEqual({
			"rule-a": { css: "body { color: blue; }", baseVersion: 1 },
		});
	});

	it("skips one corrupt rule without hiding the valid rules", async () => {
		const chrome = new FakeSidePanelChrome({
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

	it("treats a corrupt preview record as empty", async () => {
		const chrome = new FakeSidePanelChrome({
			tab: { id: 7, active: true, url: URL },
			data: {
				[CSS_PREVIEWS_STORAGE_KEY]: {
					"rule-a": { css: 7, baseVersion: 0 },
				},
			},
		});

		const snapshot = await adapterFor(chrome).read();

		expect(snapshot.cssPreviews).toEqual({});
	});

	it("treats missing storage keys as empty values", async () => {
		const chrome = new FakeSidePanelChrome({
			tab: { id: 7, active: true, url: URL },
		});

		const snapshot = await adapterFor(chrome).read();

		expect(snapshot.rules).toEqual([]);
		expect(snapshot.pausedOrigins).toEqual([]);
		expect(snapshot.cssPreviews).toEqual({});
	});

	it("surfaces an unreadable tab query as a rejected read", async () => {
		const chrome = new FakeSidePanelChrome({
			tab: { id: 7, active: true, url: URL },
			queryError: "No permission",
		});

		await expect(adapterFor(chrome).read()).rejects.toThrow("No permission");
	});

	it("surfaces an unreadable storage area as a rejected read", async () => {
		const chrome = new FakeSidePanelChrome({
			tab: { id: 7, active: true, url: URL },
			storageError: "Storage is unavailable",
		});

		await expect(adapterFor(chrome).read()).rejects.toThrow(
			"Storage is unavailable",
		);
	});
});

describe("side panel subscriptions", () => {
	it("refreshes on the three relevant storage keys only", () => {
		const chrome = new FakeSidePanelChrome({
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
		chrome.emitStorageChange({ [CSS_PREVIEWS_STORAGE_KEY]: { newValue: {} } });
		chrome.emitStorageChange({ unrelated: { newValue: true } });
		chrome.emitStorageChange({ [RULES_STORAGE_KEY]: { newValue: [] } }, "sync");

		expect(refreshes).toBe(3);
		unsubscribe();
	});

	it("refreshes on activation and on an active-tab URL change only", () => {
		const chrome = new FakeSidePanelChrome({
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
		const chrome = new FakeSidePanelChrome({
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

describe("preview writes", () => {
	const PREVIEW_CSS = "body { color: blue; }";

	it("writes one entry and preserves every other entry", async () => {
		const chrome = new FakeSidePanelChrome({
			tab: { id: 7, active: true, url: URL },
			data: {
				[CSS_PREVIEWS_STORAGE_KEY]: {
					"rule-b": { css: "body { color: red; }", baseVersion: 2 },
				},
			},
		});
		const adapter = adapterFor(chrome);

		await adapter.writePreview("rule-a", {
			css: PREVIEW_CSS,
			baseVersion: 3,
		});

		expect(chrome.data[CSS_PREVIEWS_STORAGE_KEY]).toEqual({
			"rule-b": { css: "body { color: red; }", baseVersion: 2 },
			"rule-a": { css: PREVIEW_CSS, baseVersion: 3 },
		});
		// Rule records are never part of a preview write.
		expect(chrome.writes).toHaveLength(1);
	});

	it("keeps concurrent writes from losing an entry", async () => {
		const chrome = new FakeSidePanelChrome({
			tab: { id: 7, active: true, url: URL },
			data: { [CSS_PREVIEWS_STORAGE_KEY]: {} },
		});
		const adapter = adapterFor(chrome);

		await Promise.all([
			adapter.writePreview("rule-a", { css: PREVIEW_CSS, baseVersion: 1 }),
			adapter.writePreview("rule-b", { css: PREVIEW_CSS, baseVersion: 1 }),
		]);

		expect(chrome.data[CSS_PREVIEWS_STORAGE_KEY]).toEqual({
			"rule-a": { css: PREVIEW_CSS, baseVersion: 1 },
			"rule-b": { css: PREVIEW_CSS, baseVersion: 1 },
		});
	});

	it("removes one entry and skips the write when nothing matches", async () => {
		const chrome = new FakeSidePanelChrome({
			tab: { id: 7, active: true, url: URL },
			data: {
				[CSS_PREVIEWS_STORAGE_KEY]: {
					"rule-a": { css: PREVIEW_CSS, baseVersion: 1 },
					"rule-b": { css: PREVIEW_CSS, baseVersion: 1 },
				},
			},
		});
		const adapter = adapterFor(chrome);

		await adapter.removePreview("rule-a");
		expect(chrome.data[CSS_PREVIEWS_STORAGE_KEY]).toEqual({
			"rule-b": { css: PREVIEW_CSS, baseVersion: 1 },
		});

		const writes = chrome.writes.length;
		await adapter.removePreview("rule-a");
		expect(chrome.writes).toHaveLength(writes);
	});

	it("surfaces a rejected preview write", async () => {
		const chrome = new FakeSidePanelChrome({
			tab: { id: 7, active: true, url: URL },
			setError: "Storage is unavailable",
		});

		await expect(
			adapterFor(chrome).writePreview("rule-a", {
				css: PREVIEW_CSS,
				baseVersion: 1,
			}),
		).rejects.toThrow("Storage is unavailable");
	});
});

describe("preview cleanup", () => {
	it("clears every stored preview when the panel loads", async () => {
		const chrome = new FakeSidePanelChrome({
			tab: { id: 7, active: true, url: URL },
			data: {
				[CSS_PREVIEWS_STORAGE_KEY]: {
					"rule-a": { css: "body { color: blue; }", baseVersion: 1 },
				},
				[RULES_STORAGE_KEY]: [makeRule()],
			},
		});

		await adapterFor(chrome).clearPreviews();

		expect(chrome.writes).toEqual([{ [CSS_PREVIEWS_STORAGE_KEY]: {} }]);
		expect(chrome.data[CSS_PREVIEWS_STORAGE_KEY]).toEqual({});
		// Rule records are never part of preview cleanup.
		expect(chrome.data[RULES_STORAGE_KEY]).toEqual([makeRule()]);
	});

	it("reports a rejected write", async () => {
		const chrome = new FakeSidePanelChrome({
			tab: { id: 7, active: true, url: URL },
			setError: "Storage is unavailable",
		});

		await expect(adapterFor(chrome).clearPreviews()).rejects.toThrow(
			"Storage is unavailable",
		);
	});
});
