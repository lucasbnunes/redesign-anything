/**
 * Side Panel state controller tests.
 *
 * Grouping, highlighting, and generation protection are deterministic because
 * every read is settled by the test: a late prior-tab read must never replace
 * a newer context, and disposal must invalidate every pending read.
 */
import { describe, expect, it } from "vitest";
import type { SidePanelChromeSnapshot } from "../lib/chrome-adapter";
import {
	boundSidePanelMessage,
	deriveRuleDomain,
	groupRules,
	MAX_SIDE_PANEL_ERROR_LENGTH,
	SidePanelStateController,
	selectHighlightedRuleIds,
	selectPageRules,
} from "../lib/sidepanel-state";
import { makeRule, ScriptedSidePanelAdapter } from "./fakes";

const URL = "https://example.test/page";
const ORIGIN = "https://example.test";

function snapshot(
	overrides: Partial<SidePanelChromeSnapshot> = {},
): SidePanelChromeSnapshot {
	return {
		tab: {
			kind: "eligible",
			tab: { tabId: 7, url: URL, origin: ORIGIN },
		},
		rules: [makeRule()],
		pausedOrigins: [],
		cssPreviews: {},
		...overrides,
	};
}

async function settle(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("domain derivation", () => {
	it("derives one host from URL-shaped patterns", () => {
		expect(
			deriveRuleDomain({
				urlPattern: "https://example.test/*",
				patternType: "glob",
			}),
		).toBe("example.test");
		expect(
			deriveRuleDomain({
				urlPattern: "https://example.test/app",
				patternType: "prefix",
			}),
		).toBe("example.test");
		expect(
			deriveRuleDomain({
				urlPattern: "https://example.test/page",
				patternType: "exact",
			}),
		).toBe("example.test");
		expect(
			deriveRuleDomain({
				urlPattern: "https://example.test/:id",
				patternType: "urlpattern",
			}),
		).toBe("example.test");
		// A port is not part of the domain label.
		expect(
			deriveRuleDomain({
				urlPattern: "https://example.test:8443/*",
				patternType: "glob",
			}),
		).toBe("example.test");
	});

	it("returns null for regex, wildcard hosts, and non-URL patterns", () => {
		expect(
			deriveRuleDomain({
				urlPattern: "^https://example\\.test/",
				patternType: "regex",
			}),
		).toBeNull();
		expect(
			deriveRuleDomain({
				urlPattern: "https://*.example.test/*",
				patternType: "glob",
			}),
		).toBeNull();
		expect(
			deriveRuleDomain({
				urlPattern: "https://:sub.example.test/*",
				patternType: "urlpattern",
			}),
		).toBeNull();
		expect(
			deriveRuleDomain({
				urlPattern: "/dashboard/*",
				patternType: "glob",
			}),
		).toBeNull();
	});
});

describe("rule grouping", () => {
	it("groups single-host patterns by domain across pattern types", () => {
		const groups = groupRules([
			makeRule({
				id: "rule-glob",
				name: "Glob",
				urlPattern: "https://example.test/*",
				patternType: "glob",
			}),
			makeRule({
				id: "rule-prefix",
				name: "Prefix",
				urlPattern: "https://example.test/app",
				patternType: "prefix",
			}),
			makeRule({
				id: "rule-exact",
				name: "Exact",
				urlPattern: "https://example.test/page",
				patternType: "exact",
			}),
			makeRule({
				id: "rule-urlpattern",
				name: "Urlpattern",
				urlPattern: "https://example.test/:id",
				patternType: "urlpattern",
			}),
		]);

		expect(groups).toHaveLength(1);
		expect(groups[0]).toMatchObject({
			key: "domain:example.test",
			label: "example.test",
			domain: "example.test",
		});
		// Cascade order: glob first, then the tier-2 patterns, then exact.
		expect(groups[0]?.rules.map((rule) => rule.id)).toEqual([
			"rule-glob",
			"rule-prefix",
			"rule-urlpattern",
			"rule-exact",
		]);
	});

	it("groups regex and wildcard-host patterns by their raw pattern", () => {
		const regexPattern = "^https://example\\.test/";
		const wildcardPattern = "https://*.example.test/*";
		const groups = groupRules([
			makeRule({
				id: "rule-regex",
				urlPattern: regexPattern,
				patternType: "regex",
			}),
			makeRule({
				id: "rule-wildcard",
				urlPattern: wildcardPattern,
				patternType: "glob",
			}),
			makeRule({
				id: "rule-host",
				urlPattern: "https://example.test/*",
				patternType: "glob",
			}),
		]);

		expect(groups.map((group) => group.label)).toEqual([
			regexPattern,
			"example.test",
			wildcardPattern,
		]);
		const regexGroup = groups.find(
			(group) => group.key === `pattern:${regexPattern}`,
		);
		const wildcardGroup = groups.find(
			(group) => group.key === `pattern:${wildcardPattern}`,
		);
		expect(regexGroup?.domain).toBeNull();
		expect(wildcardGroup?.domain).toBeNull();
		expect(regexGroup?.rules.map((rule) => rule.id)).toEqual(["rule-regex"]);
		expect(wildcardGroup?.rules.map((rule) => rule.id)).toEqual([
			"rule-wildcard",
		]);
	});

	it("keeps disabled rules and drops tombstones", () => {
		const groups = groupRules([
			makeRule({ id: "rule-enabled", enabled: true }),
			makeRule({ id: "rule-disabled", enabled: false }),
			makeRule({ id: "rule-deleted", deletedAt: 1_700_000_000_500 }),
		]);

		expect(groups).toHaveLength(1);
		expect(groups[0]?.rules.map((rule) => rule.id)).toEqual([
			"rule-disabled",
			"rule-enabled",
		]);
	});

	it("returns no groups for an empty or fully tombstoned list", () => {
		expect(groupRules([])).toEqual([]);
		expect(groupRules([makeRule({ deletedAt: 1_700_000_000_500 })])).toEqual(
			[],
		);
	});
});

describe("active-tab highlighting", () => {
	it("selects every matching non-deleted rule, including disabled ones", () => {
		const rules = [
			makeRule({ id: "rule-enabled" }),
			makeRule({ id: "rule-disabled", enabled: false }),
			makeRule({ id: "rule-deleted", deletedAt: 1_700_000_000_500 }),
			makeRule({ id: "rule-elsewhere", urlPattern: "https://other.test/*" }),
		];

		expect(
			selectHighlightedRuleIds(rules, {
				kind: "eligible",
				tab: { tabId: 7, url: URL, origin: ORIGIN },
			}),
		).toEqual(["rule-disabled", "rule-enabled"]);
	});

	it("highlights nothing when the tab context is unavailable", () => {
		expect(
			selectHighlightedRuleIds([makeRule()], {
				kind: "unavailable",
				reason: "unsupported-url",
			}),
		).toEqual([]);
	});
});

describe("page rule selection", () => {
	it("selects every matching non-deleted rule in cascade order", () => {
		const rules = [
			makeRule({
				id: "rule-exact",
				urlPattern: "https://example.test/page",
				patternType: "exact",
			}),
			makeRule({
				id: "rule-urlpattern",
				urlPattern: "https://example.test/:id",
				patternType: "urlpattern",
			}),
			makeRule({
				id: "rule-prefix",
				urlPattern: "https://example.test/",
				patternType: "prefix",
			}),
			makeRule({ id: "rule-glob" }),
			makeRule({ id: "rule-priority", priority: -1 }),
			makeRule({ id: "rule-disabled", enabled: false }),
			makeRule({ id: "rule-deleted", deletedAt: 1_700_000_000_500 }),
			makeRule({
				id: "rule-elsewhere",
				urlPattern: "https://other.test/*",
			}),
		];

		expect(
			selectPageRules(rules, {
				kind: "eligible",
				tab: { tabId: 7, url: URL, origin: ORIGIN },
			}).map((rule) => rule.id),
		).toEqual([
			// Lower priority first, then tier, then pattern length, then ID.
			"rule-priority",
			"rule-disabled",
			"rule-glob",
			"rule-prefix",
			"rule-urlpattern",
			"rule-exact",
		]);
	});

	it("selects no rules when the tab context is unavailable", () => {
		expect(
			selectPageRules([makeRule()], {
				kind: "unavailable",
				reason: "unsupported-url",
			}),
		).toEqual([]);
	});
});

describe("side panel state controller", () => {
	it("starts in loading and commits the first read", async () => {
		const adapter = new ScriptedSidePanelAdapter();
		const controller = new SidePanelStateController({ adapter });

		controller.start();
		expect(controller.getSnapshot()).toEqual({ status: "loading" });
		expect(adapter.listenerCount).toBe(1);

		adapter.reads[0]?.resolve(snapshot({ pausedOrigins: [ORIGIN] }));
		await settle();

		expect(controller.getSnapshot()).toEqual({
			status: "ready",
			tab: snapshot().tab,
			rules: [makeRule()],
			groups: groupRules([makeRule()]),
			highlightedRuleIds: ["rule-a"],
			pausedOrigins: [ORIGIN],
			cssPreviews: {},
		});
		controller.dispose();
	});

	it("follows an active-tab change while the panel stays open", async () => {
		const adapter = new ScriptedSidePanelAdapter();
		const controller = new SidePanelStateController({ adapter });

		controller.start();
		adapter.reads[0]?.resolve(snapshot());
		await settle();
		expect(controller.getSnapshot()).toMatchObject({
			status: "ready",
			highlightedRuleIds: ["rule-a"],
		});

		// A tab activation opens a new read with the other page's context.
		adapter.emit();
		adapter.reads[1]?.resolve(
			snapshot({
				tab: {
					kind: "eligible",
					tab: {
						tabId: 8,
						url: "https://other.test/page",
						origin: "https://other.test",
					},
				},
			}),
		);
		await settle();

		expect(controller.getSnapshot()).toMatchObject({
			status: "ready",
			tab: {
				kind: "eligible",
				tab: { tabId: 8, url: "https://other.test/page" },
			},
			highlightedRuleIds: [],
		});
		controller.dispose();
	});

	it("reflects an external storage change", async () => {
		const adapter = new ScriptedSidePanelAdapter();
		const controller = new SidePanelStateController({ adapter });

		controller.start();
		adapter.reads[0]?.resolve(snapshot());
		await settle();

		adapter.emit();
		adapter.reads[1]?.resolve(
			snapshot({
				rules: [
					makeRule({
						id: "rule-added",
						name: "Added by an agent",
						urlPattern: "https://other.test/*",
					}),
				],
			}),
		);
		await settle();

		expect(controller.getSnapshot()).toMatchObject({
			status: "ready",
			groups: [
				{
					label: "other.test",
					rules: [{ id: "rule-added" }],
				},
			],
			highlightedRuleIds: [],
		});
		controller.dispose();
	});

	it("discards a late read for a previous tab", async () => {
		const adapter = new ScriptedSidePanelAdapter();
		const controller = new SidePanelStateController({ adapter });

		controller.start();
		adapter.emit();
		expect(adapter.reads).toHaveLength(2);

		const newer = snapshot({
			tab: {
				kind: "unavailable",
				reason: "no-active-tab",
			},
			rules: [makeRule({ id: "rule-new" })],
		});
		adapter.reads[1]?.resolve(newer);
		await settle();

		adapter.reads[0]?.resolve(snapshot());
		await settle();

		expect(controller.getSnapshot()).toMatchObject({
			status: "ready",
			tab: { kind: "unavailable", reason: "no-active-tab" },
			rules: [makeRule({ id: "rule-new" })],
		});
		controller.dispose();
	});

	it("commits a bounded error when a read fails", async () => {
		const adapter = new ScriptedSidePanelAdapter();
		const controller = new SidePanelStateController({ adapter });

		controller.start();
		adapter.reads[0]?.reject(new Error("x".repeat(2_000)));
		await settle();

		const state = controller.getSnapshot();
		expect(state.status).toBe("error");
		if (state.status === "error") {
			expect(state.message.length).toBe(MAX_SIDE_PANEL_ERROR_LENGTH);
			expect(state.message.endsWith("…")).toBe(true);
		}
		controller.dispose();
	});

	it("removes every subscription and invalidates pending reads on dispose", async () => {
		const adapter = new ScriptedSidePanelAdapter();
		const controller = new SidePanelStateController({ adapter });

		controller.start();
		controller.dispose();

		expect(adapter.listenerCount).toBe(0);
		expect(adapter.unsubscribeCount).toBe(1);

		adapter.reads[0]?.resolve(snapshot());
		await settle();
		expect(controller.getSnapshot()).toEqual({ status: "loading" });

		// A disposed controller ignores events and explicit refreshes.
		adapter.emit();
		await controller.refresh();
		expect(adapter.reads).toHaveLength(1);
	});

	it("can restart after a strict-mode unmount cycle", async () => {
		const adapter = new ScriptedSidePanelAdapter();
		const controller = new SidePanelStateController({ adapter });

		controller.start();
		controller.dispose();
		controller.start();

		expect(adapter.listenerCount).toBe(1);
		expect(adapter.reads).toHaveLength(2);

		adapter.reads[1]?.resolve(snapshot());
		await settle();
		expect(controller.getSnapshot()).toMatchObject({ status: "ready" });
		controller.dispose();
	});

	it("recovers from an error after a successful read", async () => {
		const adapter = new ScriptedSidePanelAdapter();
		const controller = new SidePanelStateController({ adapter });

		controller.start();
		adapter.reads[0]?.reject(new Error("unavailable"));
		await settle();
		expect(controller.getSnapshot().status).toBe("error");

		adapter.emit();
		adapter.reads[1]?.resolve(snapshot());
		await settle();
		expect(controller.getSnapshot()).toMatchObject({ status: "ready" });
		controller.dispose();
	});

	it("bounds an arbitrary message exactly once", () => {
		expect(boundSidePanelMessage("  short  ")).toBe("short");
		expect(
			boundSidePanelMessage("y".repeat(MAX_SIDE_PANEL_ERROR_LENGTH)),
		).toHaveLength(MAX_SIDE_PANEL_ERROR_LENGTH);
	});
});
