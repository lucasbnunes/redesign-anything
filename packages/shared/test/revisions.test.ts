import {
	appendRuleRevision,
	createRuleRevision,
	MAX_RULE_REVISIONS,
	nextRuleTimestamp,
	type StyleRule,
	trimRuleRevisions,
	withCssRevision,
} from "@redesign-anything/shared";
import { describe, expect, it } from "vitest";

const BASE_TIME = 1_700_000_000_000;

/** A complete, valid rule fixture used as the base for revision variants. */
function rule(overrides: Partial<StyleRule> = {}): StyleRule {
	return {
		id: "rule-1",
		name: "Dark theme",
		urlPattern: "https://example.com/*",
		patternType: "glob",
		css: "body { background: #111; }",
		enabled: true,
		version: 1,
		updatedAt: BASE_TIME,
		revisions: [{ version: 1, createdAt: BASE_TIME }],
		...overrides,
	};
}

function revisionsAt(versions: readonly number[]) {
	return versions.map((version, index) =>
		createRuleRevision(version, BASE_TIME + index),
	);
}

describe("createRuleRevision", () => {
	it("omits an absent summary", () => {
		expect(createRuleRevision(2, 500)).toEqual({
			version: 2,
			createdAt: 500,
		});
	});

	it("keeps a supplied summary", () => {
		expect(createRuleRevision(2, 500, "Updated CSS")).toEqual({
			version: 2,
			createdAt: 500,
			summary: "Updated CSS",
		});
	});
});

describe("nextRuleTimestamp", () => {
	it("uses the wall clock when no previous rule exists", () => {
		expect(nextRuleTimestamp(undefined, 1_000)).toBe(1_000);
	});

	it("clamps a negative wall clock to zero", () => {
		expect(nextRuleTimestamp(undefined, -5)).toBe(0);
	});

	it("uses the wall clock when it is ahead of the previous update", () => {
		expect(nextRuleTimestamp(rule({ updatedAt: 1_000 }), 5_000)).toBe(5_000);
	});

	it("stays strictly greater than the previous update", () => {
		const previous = rule({ updatedAt: 5_000 });
		expect(nextRuleTimestamp(previous, 5_000)).toBe(5_001);
		expect(nextRuleTimestamp(previous, 1_000)).toBe(5_001);
	});

	it("advances monotonically across successive mutations", () => {
		const seen: number[] = [];
		let current: StyleRule | undefined;

		for (let index = 0; index < 5; index += 1) {
			const updatedAt = nextRuleTimestamp(current, BASE_TIME);
			seen.push(updatedAt);
			current = rule({ updatedAt, version: index + 2 });
		}

		expect(seen).toEqual([
			BASE_TIME,
			BASE_TIME + 1,
			BASE_TIME + 2,
			BASE_TIME + 3,
			BASE_TIME + 4,
		]);
		for (let index = 1; index < seen.length; index += 1) {
			expect(seen[index]).toBeGreaterThan(seen[index - 1] ?? 0);
		}
	});
});

describe("trimRuleRevisions", () => {
	it("keeps the newest entries in ascending version order", () => {
		const revisions = revisionsAt(
			Array.from({ length: 25 }, (_, index) => index + 1),
		);

		const trimmed = trimRuleRevisions(revisions);

		expect(trimmed).toHaveLength(MAX_RULE_REVISIONS);
		expect(trimmed[0]?.version).toBe(6);
		expect(trimmed[19]?.version).toBe(25);
	});

	it("sorts unordered input", () => {
		expect(
			trimRuleRevisions(revisionsAt([3, 1])).map(
				(revision) => revision.version,
			),
		).toEqual([1, 3]);
	});

	it("returns every entry when below the bound", () => {
		expect(trimRuleRevisions(revisionsAt([1, 2, 3]))).toHaveLength(3);
	});
});

describe("appendRuleRevision", () => {
	it("adds the newest revision", () => {
		const appended = appendRuleRevision(
			revisionsAt([1, 2]),
			createRuleRevision(3, BASE_TIME + 2),
		);

		expect(appended.map((revision) => revision.version)).toEqual([1, 2, 3]);
	});

	it("trims to the bound, dropping the oldest entry", () => {
		const revisions = revisionsAt(
			Array.from({ length: MAX_RULE_REVISIONS }, (_, index) => index + 1),
		);

		const appended = appendRuleRevision(
			revisions,
			createRuleRevision(MAX_RULE_REVISIONS + 1, BASE_TIME + 99),
		);

		expect(appended).toHaveLength(MAX_RULE_REVISIONS);
		expect(appended.at(-1)?.version).toBe(MAX_RULE_REVISIONS + 1);
		expect(appended[0]?.version).toBe(2);
	});

	it("does not mutate the input list", () => {
		const revisions = revisionsAt([1]);
		appendRuleRevision(revisions, createRuleRevision(2, BASE_TIME + 1));

		expect(revisions).toHaveLength(1);
	});
});

describe("withCssRevision", () => {
	it("normalizes CSS, advances version and timestamp, and appends one revision", () => {
		const previous = rule({ updatedAt: 1_000 });

		const next = withCssRevision(previous, "a {\r\n\tcolor: blue;\r\n}", {
			now: 2_000,
			summary: "Updated CSS",
		});

		expect(next).not.toBe(previous);
		expect(next.css).toBe("a {\n\tcolor: blue;\n}");
		expect(next.version).toBe(2);
		expect(next.updatedAt).toBe(2_000);
		expect(next.revisions).toHaveLength(2);
		expect(next.revisions.at(-1)).toEqual({
			version: 2,
			createdAt: 2_000,
			summary: "Updated CSS",
		});
	});

	it("leaves the input rule untouched", () => {
		const previous = rule({ updatedAt: 1_000 });
		withCssRevision(previous, "body { color: blue; }", { now: 2_000 });

		expect(previous.css).toBe("body { background: #111; }");
		expect(previous.version).toBe(1);
		expect(previous.updatedAt).toBe(1_000);
		expect(previous.revisions).toEqual([{ version: 1, createdAt: BASE_TIME }]);
	});

	it("enforces the revision bound on the appended history", () => {
		const previous = rule({
			version: MAX_RULE_REVISIONS,
			revisions: revisionsAt(
				Array.from({ length: MAX_RULE_REVISIONS }, (_, index) => index + 1),
			),
		});

		const next = withCssRevision(previous, "body { color: blue; }", {
			now: BASE_TIME + 100,
		});

		expect(next.revisions).toHaveLength(MAX_RULE_REVISIONS);
		expect(next.revisions[0]?.version).toBe(2);
		expect(next.revisions.at(-1)?.version).toBe(MAX_RULE_REVISIONS + 1);
	});

	it("always appends a revision, so unchanged-CSS commits must skip it", () => {
		// The server's upsert path advances version and timestamp without a
		// revision when the CSS is unchanged. This helper is only for
		// CSS-changing commits; calling it with identical CSS would record a
		// spurious history entry.
		const previous = rule({ css: "body { color: red; }", updatedAt: 1_000 });

		const next = withCssRevision(previous, "body { color: red; }", {
			now: 2_000,
		});

		expect(next.css).toBe(previous.css);
		expect(next.version).toBe(2);
		expect(next.revisions).toHaveLength(2);
		expect(next.revisions.at(-1)).toEqual({
			version: 2,
			createdAt: 2_000,
		});
	});
});
