import type {
	CascadeRule,
	PatternType,
	StyleRule,
} from "@redesign-anything/shared";
import {
	compareCascadeOrder,
	isActiveRule,
	matchesUrl,
	patternTier,
	selectActiveRules,
} from "@redesign-anything/shared";
import { describe, expect, it } from "vitest";

const URL_UNDER_TEST = "https://example.com/team/settings?tab=profile#section";

interface RuleOptions {
	id: string;
	urlPattern: string;
	patternType: PatternType;
	enabled?: boolean;
	priority?: number;
	deletedAt?: number;
}

/** Build a complete, valid rule fixture with sensible defaults. */
function makeRule(options: RuleOptions): StyleRule {
	const rule: StyleRule = {
		id: options.id,
		name: options.id,
		urlPattern: options.urlPattern,
		patternType: options.patternType,
		css: `[data-rule="${options.id}"] { color: red; }`,
		enabled: options.enabled ?? true,
		version: 1,
		updatedAt: 1_700_000_000_000,
		revisions: [],
	};

	if (options.priority !== undefined) {
		rule.priority = options.priority;
	}
	if (options.deletedAt !== undefined) {
		rule.deletedAt = options.deletedAt;
	}

	return rule;
}

function makeGlob(
	id: string,
	urlPattern: string,
	extra?: Partial<RuleOptions>,
): StyleRule {
	return makeRule({
		id,
		urlPattern,
		patternType: "glob",
		...extra,
	});
}

function ids(rules: readonly StyleRule[]): string[] {
	return rules.map((rule) => rule.id);
}

describe("pattern tiers", () => {
	it("assigns regex and glob to tier 1, urlpattern and prefix to tier 2, and exact to tier 3", () => {
		expect(patternTier("regex")).toBe(1);
		expect(patternTier("glob")).toBe(1);
		expect(patternTier("urlpattern")).toBe(2);
		expect(patternTier("prefix")).toBe(2);
		expect(patternTier("exact")).toBe(3);
	});
});

describe("isActiveRule", () => {
	it("accepts an enabled rule without a tombstone", () => {
		expect(isActiveRule(makeGlob("active", "https://example.com/*"))).toBe(
			true,
		);
	});

	it("rejects a disabled rule", () => {
		expect(
			isActiveRule(
				makeGlob("disabled", "https://example.com/*", { enabled: false }),
			),
		).toBe(false);
	});

	it("rejects a rule with any deletedAt tombstone, including zero", () => {
		expect(
			isActiveRule(
				makeGlob("deleted", "https://example.com/*", { deletedAt: 0 }),
			),
		).toBe(false);
		expect(
			isActiveRule(
				makeGlob("deleted", "https://example.com/*", {
					deletedAt: 1_700_000_000_000,
				}),
			),
		).toBe(false);
	});
});

describe("selectActiveRules activity filtering", () => {
	it("excludes disabled and deleted rules that would otherwise match", () => {
		const rules = [
			makeGlob("active", "https://example.com/*"),
			makeGlob("disabled", "https://example.com/*", { enabled: false }),
			makeGlob("deleted-zero", "https://example.com/*", { deletedAt: 0 }),
			makeGlob("deleted", "https://example.com/*", {
				deletedAt: 1_700_000_000_000,
			}),
			makeGlob("non-matching", "https://other.example/*"),
		];

		expect(ids(selectActiveRules(rules, URL_UNDER_TEST))).toEqual(["active"]);
	});
});

describe("selectActiveRules manual priority", () => {
	it("sorts negative priorities before default priorities before positive priorities, regardless of tier", () => {
		const rules = [
			makeRule({
				id: "positive-exact",
				urlPattern: URL_UNDER_TEST,
				patternType: "exact",
				priority: 10,
			}),
			makeRule({
				id: "negative-exact",
				urlPattern: URL_UNDER_TEST,
				patternType: "exact",
				priority: -10,
			}),
			makeGlob("default-glob", "https://example.com/*"),
			makeRule({
				id: "positive-prefix",
				urlPattern: "https://example.com/team",
				patternType: "prefix",
				priority: 10,
			}),
		];

		expect(ids(selectActiveRules(rules, URL_UNDER_TEST))).toEqual([
			"negative-exact",
			"default-glob",
			"positive-prefix",
			"positive-exact",
		]);
	});

	it("treats an explicit zero priority like an absent priority", () => {
		const rules = [
			makeRule({
				id: "exact-zero",
				urlPattern: URL_UNDER_TEST,
				patternType: "exact",
				priority: 0,
			}),
			makeGlob("glob-absent", "https://example.com/*"),
			makeRule({
				id: "prefix-zero",
				urlPattern: "https://example.com/team",
				patternType: "prefix",
				priority: 0,
			}),
		];

		expect(ids(selectActiveRules(rules, URL_UNDER_TEST))).toEqual([
			"glob-absent",
			"prefix-zero",
			"exact-zero",
		]);
	});
});

describe("selectActiveRules automatic ordering", () => {
	it("orders every pattern type by ascending tier when priority is equal", () => {
		const rules = [
			makeRule({
				id: "exact",
				urlPattern: URL_UNDER_TEST,
				patternType: "exact",
			}),
			makeRule({
				id: "prefix",
				urlPattern: "https://example.com/team/settings",
				patternType: "prefix",
			}),
			makeRule({
				id: "urlpattern",
				urlPattern: "https://example.com/t*",
				patternType: "urlpattern",
			}),
			makeGlob("glob", "https://example.com/*"),
			makeRule({
				id: "regex",
				urlPattern: "^https://",
				patternType: "regex",
			}),
		];

		for (const rule of rules) {
			expect(matchesUrl(rule, URL_UNDER_TEST)).toBe(true);
		}

		expect(ids(selectActiveRules(rules, URL_UNDER_TEST))).toEqual([
			"regex",
			"glob",
			"urlpattern",
			"prefix",
			"exact",
		]);
	});

	it("sorts longer urlPattern strings later within the same tier", () => {
		const rules = [
			makeGlob("long", "https://example.com/team/*"),
			makeGlob("short", "https://example.com/*"),
		];

		expect(ids(selectActiveRules(rules, URL_UNDER_TEST))).toEqual([
			"short",
			"long",
		]);
	});

	it("breaks equal priority, tier, and length ties by ascending code-unit id", () => {
		const pattern = "https://example.com/*";
		const rules = [
			makeGlob("c-rule", pattern),
			makeGlob("a-rule", pattern),
			makeGlob("b-rule", pattern),
		];

		expect(ids(selectActiveRules(rules, URL_UNDER_TEST))).toEqual([
			"a-rule",
			"b-rule",
			"c-rule",
		]);
	});

	it("uses code-unit order for ids instead of locale-sensitive order", () => {
		const pattern = "https://example.com/*";
		const rules = [
			makeGlob("a-rule", pattern),
			makeGlob("B-rule", pattern),
			makeGlob("A-rule", pattern),
		];

		// Code units order uppercase before lowercase; a locale-aware sort
		// would typically interleave "a-rule" with the uppercase IDs.
		expect(ids(selectActiveRules(rules, URL_UNDER_TEST))).toEqual([
			"A-rule",
			"B-rule",
			"a-rule",
		]);
	});
});

describe("selectActiveRules repeatability and immutability", () => {
	it("returns a new array in the same order for repeated and reordered evaluation", () => {
		const rules = [
			makeRule({
				id: "exact",
				urlPattern: URL_UNDER_TEST,
				patternType: "exact",
			}),
			makeGlob("glob", "https://example.com/*"),
			makeRule({
				id: "negative-prefix",
				urlPattern: "https://example.com/team",
				patternType: "prefix",
				priority: -5,
			}),
			makeRule({
				id: "regex",
				urlPattern: "^https://",
				patternType: "regex",
			}),
			makeGlob("disabled", "https://example.com/*", { enabled: false }),
		];

		const first = selectActiveRules(rules, URL_UNDER_TEST);
		const second = selectActiveRules([...rules].reverse(), URL_UNDER_TEST);
		const third = selectActiveRules(rules, URL_UNDER_TEST);

		expect(ids(first)).toEqual(["negative-prefix", "regex", "glob", "exact"]);
		expect(ids(second)).toEqual(ids(first));
		expect(ids(third)).toEqual(ids(first));
	});

	it("does not mutate the caller's array or rule objects", () => {
		const rules = [
			makeGlob("long", "https://example.com/team/*"),
			makeGlob("short", "https://example.com/*"),
			makeGlob("disabled", "https://example.com/*", { enabled: false }),
		];
		const originalOrder = [...rules];
		const snapshots = rules.map((rule) => ({ ...rule }));

		const selected = selectActiveRules(rules, URL_UNDER_TEST);

		expect(selected).not.toBe(rules);
		expect(rules).toEqual(snapshots);
		expect(rules).toEqual(originalOrder);
	});

	it("accepts a frozen caller-owned array", () => {
		const rules = Object.freeze([
			makeGlob("b-rule", "https://example.com/*"),
			makeGlob("a-rule", "https://example.com/*"),
		]);

		expect(ids(selectActiveRules(rules, URL_UNDER_TEST))).toEqual([
			"a-rule",
			"b-rule",
		]);
	});
});

describe("compareCascadeOrder", () => {
	it("returns zero for equal priority, tier, length, and id", () => {
		const base: CascadeRule = {
			id: "same-id",
			urlPattern: "https://example.com/*",
			patternType: "glob",
			priority: 0,
		};

		expect(compareCascadeOrder(base, { ...base })).toBe(0);
	});

	it("compares priorities numerically before any other part", () => {
		const low: CascadeRule = {
			id: "z-last-id",
			urlPattern: URL_UNDER_TEST,
			patternType: "exact",
			priority: -1,
		};
		const high: CascadeRule = {
			id: "a-first-id",
			urlPattern: "https://",
			patternType: "regex",
			priority: 1,
		};

		expect(compareCascadeOrder(low, high)).toBeLessThan(0);
		expect(compareCascadeOrder(high, low)).toBeGreaterThan(0);
	});

	it("compares ids by code unit when all earlier parts are equal", () => {
		const upper: CascadeRule = {
			id: "B-rule",
			urlPattern: "https://example.com/*",
			patternType: "glob",
		};
		const lower: CascadeRule = {
			id: "a-rule",
			urlPattern: "https://example.com/*",
			patternType: "glob",
		};

		expect(compareCascadeOrder(upper, lower)).toBeLessThan(0);
		expect(compareCascadeOrder(lower, upper)).toBeGreaterThan(0);
	});
});
