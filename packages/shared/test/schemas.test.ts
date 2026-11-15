import {
	MAX_RULE_REVISIONS,
	RuleRevisionSchema,
	StyleRuleSchema,
} from "@redesign-anything/shared";
import { describe, expect, it } from "vitest";

/** A complete, valid rule fixture used as the base for malformed variants. */
function validRule(): Record<string, unknown> {
	return {
		id: "rule-1",
		name: "Dark theme",
		urlPattern: "https://example.com/*",
		patternType: "glob",
		css: "body { background: #111; color: #eee; }",
		enabled: true,
		priority: -10,
		version: 3,
		updatedAt: 1_700_000_000_000,
		deletedAt: undefined,
		revisions: [
			{ version: 1, createdAt: 1_699_000_000_000 },
			{
				version: 2,
				createdAt: 1_699_500_000_000,
				summary: "Tune contrast",
			},
		],
	};
}

function validRevision(): Record<string, unknown> {
	return {
		version: 1,
		createdAt: 1_700_000_000_000,
		summary: "Initial version",
	};
}

describe("PatternTypeSchema", () => {
	it("is exposed through the package entry point", async () => {
		const { PatternTypeSchema } = await import("@redesign-anything/shared");
		expect(PatternTypeSchema.options).toEqual([
			"urlpattern",
			"glob",
			"prefix",
			"exact",
			"regex",
		]);
	});
});

describe("RuleRevisionSchema", () => {
	it("accepts a revision with an optional summary", () => {
		expect(RuleRevisionSchema.safeParse(validRevision()).success).toBe(true);
	});

	it("accepts a revision without a summary", () => {
		const revision = validRevision();
		delete revision.summary;
		expect(RuleRevisionSchema.safeParse(revision).success).toBe(true);
	});

	it("rejects a revision without a version", () => {
		const revision = validRevision();
		delete revision.version;
		expect(RuleRevisionSchema.safeParse(revision).success).toBe(false);
	});

	it("rejects a revision without a creation timestamp", () => {
		const revision = validRevision();
		delete revision.createdAt;
		expect(RuleRevisionSchema.safeParse(revision).success).toBe(false);
	});

	it.each([0, -1, 1.5])("rejects the version %s", (version) => {
		expect(
			RuleRevisionSchema.safeParse({ ...validRevision(), version }).success,
		).toBe(false);
	});

	it("rejects a negative creation timestamp", () => {
		expect(
			RuleRevisionSchema.safeParse({
				...validRevision(),
				createdAt: -1,
			}).success,
		).toBe(false);
	});
});

describe("StyleRuleSchema", () => {
	it("accepts a complete valid rule and preserves typed values", () => {
		const result = StyleRuleSchema.safeParse(validRule());

		expect(result.success).toBe(true);
		if (!result.success) {
			return;
		}
		expect(result.data.id).toBe("rule-1");
		expect(result.data.patternType).toBe("glob");
		expect(result.data.priority).toBe(-10);
		expect(result.data.version).toBe(3);
		expect(result.data.revisions).toHaveLength(2);
		expect(result.data.revisions[1]?.summary).toBe("Tune contrast");
	});

	it("accepts a rule without the optional fields", () => {
		const rule = validRule();
		delete rule.priority;
		delete rule.deletedAt;
		expect(StyleRuleSchema.safeParse(rule).success).toBe(true);
	});

	it("accepts a deleted rule with a tombstone timestamp", () => {
		expect(
			StyleRuleSchema.safeParse({
				...validRule(),
				deletedAt: 1_700_000_000_100,
			}).success,
		).toBe(true);
	});

	it.each([
		"id",
		"name",
		"urlPattern",
		"patternType",
		"css",
		"enabled",
		"version",
		"updatedAt",
		"revisions",
	])("rejects a rule missing the required field %s", (field) => {
		const rule = validRule();
		delete rule[field];
		expect(StyleRuleSchema.safeParse(rule).success).toBe(false);
	});

	it("rejects an empty id", () => {
		expect(StyleRuleSchema.safeParse({ ...validRule(), id: "" }).success).toBe(
			false,
		);
	});

	it("rejects an empty url pattern", () => {
		expect(
			StyleRuleSchema.safeParse({ ...validRule(), urlPattern: "" }).success,
		).toBe(false);
	});

	it("rejects an unsupported pattern type", () => {
		expect(
			StyleRuleSchema.safeParse({
				...validRule(),
				patternType: "substring",
			}).success,
		).toBe(false);
	});

	it.each([0, -1, 1.5])(
		"rejects the non-positive-integer version %s",
		(version) => {
			expect(
				StyleRuleSchema.safeParse({ ...validRule(), version }).success,
			).toBe(false);
		},
	);

	it.each([
		["priority", Number.POSITIVE_INFINITY],
		["priority", Number.NEGATIVE_INFINITY],
		["priority", Number.NaN],
		["updatedAt", Number.POSITIVE_INFINITY],
		["updatedAt", Number.NaN],
		["deletedAt", Number.NEGATIVE_INFINITY],
		["deletedAt", Number.NaN],
	])("rejects the nonfinite %s value %s", (field, value) => {
		expect(
			StyleRuleSchema.safeParse({ ...validRule(), [field]: value }).success,
		).toBe(false);
	});

	it.each([
		["updatedAt", -1],
		["deletedAt", -1],
	])("rejects the negative timestamp %s=%s", (field, value) => {
		expect(
			StyleRuleSchema.safeParse({ ...validRule(), [field]: value }).success,
		).toBe(false);
	});

	it("rejects a non-integer timestamp", () => {
		expect(
			StyleRuleSchema.safeParse({ ...validRule(), updatedAt: 1.5 }).success,
		).toBe(false);
	});

	it(`accepts exactly ${MAX_RULE_REVISIONS} revisions`, () => {
		const revisions = Array.from(
			{ length: MAX_RULE_REVISIONS },
			(_, index) => ({
				version: index + 1,
				createdAt: 1_700_000_000_000 + index,
			}),
		);
		expect(
			StyleRuleSchema.safeParse({ ...validRule(), revisions }).success,
		).toBe(true);
	});

	it(`rejects ${MAX_RULE_REVISIONS + 1} revisions`, () => {
		const revisions = Array.from(
			{ length: MAX_RULE_REVISIONS + 1 },
			(_, index) => ({
				version: index + 1,
				createdAt: 1_700_000_000_000 + index,
			}),
		);
		expect(
			StyleRuleSchema.safeParse({ ...validRule(), revisions }).success,
		).toBe(false);
	});

	it("rejects an invalid revision inside the rule", () => {
		expect(
			StyleRuleSchema.safeParse({
				...validRule(),
				revisions: [{ version: 0, createdAt: 1_700_000_000_000 }],
			}).success,
		).toBe(false);
	});
});
