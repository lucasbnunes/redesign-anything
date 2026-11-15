import type { StyleRule } from "@redesign-anything/shared";
import { describe, expect, it } from "vitest";
import { BrowserOperationError } from "./browser-errors";
import { listTabs } from "./list-tabs";
import { RulesStorageAdapter } from "./storage";
import { FakeBrowserTabs, type FakeTab } from "./test/browser-fakes";
import { FakeChrome } from "./test/fakes";

const BASE_TIME = 1_700_000_000_000;

function makeRule(overrides: Partial<StyleRule> = {}): StyleRule {
	return {
		id: "rule-a",
		name: "Fixture rule",
		urlPattern: "https://example.test/*",
		patternType: "glob",
		css: "body { color: red; }",
		enabled: true,
		version: 1,
		updatedAt: BASE_TIME,
		revisions: [{ version: 1, createdAt: BASE_TIME }],
		...overrides,
	};
}

function page(overrides: Partial<FakeTab> = {}): FakeTab {
	return {
		id: 1,
		windowId: 1,
		url: "https://example.test/page",
		title: "Example",
		active: true,
		...overrides,
	};
}

describe("listTabs", () => {
	it("reports metadata and matching enabled non-deleted rules", async () => {
		const chrome = new FakeChrome({
			rules: [
				makeRule({ id: "rule-a" }),
				makeRule({
					id: "rule-disabled",
					enabled: false,
					version: 2,
					revisions: [{ version: 2, createdAt: BASE_TIME + 1 }],
				}),
				makeRule({
					id: "rule-deleted",
					enabled: false,
					version: 3,
					deletedAt: BASE_TIME + 2,
					revisions: [{ version: 3, createdAt: BASE_TIME + 2 }],
				}),
				makeRule({
					id: "rule-other",
					urlPattern: "https://other.test/*",
					version: 2,
					revisions: [{ version: 2, createdAt: BASE_TIME + 1 }],
				}),
				makeRule({
					id: "rule-b",
					urlPattern: "https://example.test/page",
					patternType: "exact",
					version: 2,
					revisions: [{ version: 2, createdAt: BASE_TIME + 1 }],
				}),
			],
			// A paused origin hides presentation but keeps the rule enabled, so
			// it must not remove the rule from these IDs.
			pausedOrigins: ["https://example.test"],
		});
		const tabs = new FakeBrowserTabs([page()]);

		const result = await listTabs({
			tabs,
			storage: new RulesStorageAdapter(chrome),
		});

		expect(result.operation).toBe("list_tabs");
		expect(result.tabs).toEqual([
			{
				tabId: 1,
				windowId: 1,
				url: "https://example.test/page",
				title: "Example",
				active: true,
				matchedRuleIds: ["rule-a", "rule-b"],
			},
		]);
		expect(chrome.writes).toEqual([]);
	});

	it("returns metadata for restricted tabs with empty matches", async () => {
		const chrome = new FakeChrome({ rules: [makeRule()] });
		const tabs = new FakeBrowserTabs([
			page({
				id: 4,
				url: "chrome://settings",
				title: "Settings",
				active: false,
			}),
		]);

		const result = await listTabs({
			tabs,
			storage: new RulesStorageAdapter(chrome),
		});

		expect(result.tabs).toEqual([
			{
				tabId: 4,
				windowId: 1,
				url: "chrome://settings",
				title: "Settings",
				active: false,
				matchedRuleIds: [],
			},
		]);
	});

	it("uses empty strings for unavailable URL and title metadata", async () => {
		const chrome = new FakeChrome({ rules: [] });
		const tabs = new FakeBrowserTabs([
			{
				id: 7,
				windowId: 1,
				url: undefined as unknown as string,
				title: undefined as unknown as string,
				active: true,
			},
		]);

		const result = await listTabs({
			tabs,
			storage: new RulesStorageAdapter(chrome),
		});

		expect(result.tabs[0]?.url).toBe("");
		expect(result.tabs[0]?.title).toBe("");
		expect(result.tabs[0]?.matchedRuleIds).toEqual([]);
	});

	it("omits entries without a numeric Chrome tab ID", async () => {
		const chrome = new FakeChrome({ rules: [] });
		const tabs = new FakeBrowserTabs([page({ id: 1 }), page({ id: 2 })]);
		tabs.tabs.push({
			windowId: 1,
			url: "https://example.test/missing",
			title: "Missing ID",
			active: false,
		} as unknown as FakeTab);

		const result = await listTabs({
			tabs,
			storage: new RulesStorageAdapter(chrome),
		});

		expect(result.tabs.map((tab) => tab.tabId)).toEqual([1, 2]);
	});

	it("reports a structured failure when stored rules cannot be read", async () => {
		const chrome = new FakeChrome({ rules: [] });
		chrome.storage.local.get = async () => {
			throw new Error("storage unavailable");
		};
		const tabs = new FakeBrowserTabs([page()]);

		await expect(
			listTabs({ tabs, storage: new RulesStorageAdapter(chrome) }),
		).rejects.toBeInstanceOf(BrowserOperationError);
	});
});
