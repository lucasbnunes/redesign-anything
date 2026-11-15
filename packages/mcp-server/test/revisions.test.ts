import type { StyleRule } from "@redesign-anything/shared";
import { applyCssPatch, MAX_RULE_REVISIONS } from "@redesign-anything/shared";
import { describe, expect, it } from "vitest";
import {
	appendRuleRevision,
	createRuleRevision,
	nextRuleTimestamp,
	trimRuleRevisions,
	withCssRevision,
} from "../src/revisions.js";
import { createTestRule } from "./helpers.js";

describe("createRuleRevision", () => {
	it("omits an absent summary", () => {
		expect(createRuleRevision(2, 500)).toEqual({
			version: 2,
			createdAt: 500,
		});
	});

	it("keeps a supplied summary", () => {
		expect(createRuleRevision(2, 500, "Patch header")).toEqual({
			version: 2,
			createdAt: 500,
			summary: "Patch header",
		});
	});
});

describe("nextRuleTimestamp", () => {
	it("uses the wall clock when it is ahead", () => {
		expect(nextRuleTimestamp(undefined, 1_000)).toBe(1_000);
	});

	it("stays strictly greater than the previous update", () => {
		const rule = createTestRule({ updatedAt: 5_000 });
		expect(nextRuleTimestamp(rule, 5_000)).toBe(5_001);
		expect(nextRuleTimestamp(rule, 1_000)).toBe(5_001);
	});
});

describe("trimRuleRevisions", () => {
	it("keeps the newest entries in ascending version order", () => {
		const revisions = Array.from({ length: 25 }, (_, index) =>
			createRuleRevision(index + 1, index),
		);
		expect(trimRuleRevisions(revisions, 20)).toHaveLength(20);
		expect(trimRuleRevisions(revisions, 20)[0]?.version).toBe(6);
		expect(trimRuleRevisions(revisions, 20)[19]?.version).toBe(25);
	});

	it("sorts unordered input", () => {
		expect(
			trimRuleRevisions(
				[createRuleRevision(3, 3), createRuleRevision(1, 1)],
				20,
			).map((revision) => revision.version),
		).toEqual([1, 3]);
	});
});

describe("appendRuleRevision", () => {
	it("appends the new revision and enforces the bound", () => {
		const revisions = Array.from({ length: MAX_RULE_REVISIONS }, (_, index) =>
			createRuleRevision(index + 1, index),
		);
		const appended = appendRuleRevision(
			revisions,
			createRuleRevision(MAX_RULE_REVISIONS + 1, 99),
		);

		expect(appended).toHaveLength(MAX_RULE_REVISIONS);
		expect(appended.at(-1)?.version).toBe(MAX_RULE_REVISIONS + 1);
		expect(appended[0]?.version).toBe(2);
	});
});

describe("withCssRevision", () => {
	it("normalizes CSS, advances version and timestamp, and appends a revision", () => {
		const rule = createTestRule({ updatedAt: 1_000 });

		const next = withCssRevision(rule, "a {\r\n\tcolor: blue;\r\n}", {
			now: 2_000,
			summary: "Patch body",
		});

		expect(next).not.toBe(rule);
		expect(next.css).toBe("a {\n\tcolor: blue;\n}");
		expect(next.version).toBe(2);
		expect(next.updatedAt).toBe(2_000);
		expect(next.revisions.at(-1)).toEqual({
			version: 2,
			createdAt: 2_000,
			summary: "Patch body",
		});
		expect(rule.revisions).toEqual([{ version: 1, createdAt: 1_000 }]);
	});

	it("keeps snapshots and revisions aligned through create, update, patch, and revert", () => {
		let rule: StyleRule = createTestRule({
			css: "body { color: red; margin: 0; }",
			revisions: [{ version: 1, createdAt: 1_000 }],
		});
		const snapshots = new Map<number, string>([
			[1, "body { color: red; margin: 0; }"],
		]);

		const record = (updated: StyleRule): StyleRule => {
			snapshots.set(updated.version, updated.css);
			return updated;
		};

		rule = record(
			withCssRevision(rule, "body { color: blue; margin: 0; }", {
				now: 1_100,
				summary: "Update color",
			}),
		);
		const patch = applyCssPatch(rule.css, [
			{ search: "margin: 0", replacement: "margin: 8px" },
		]);
		expect(patch.ok).toBe(true);
		if (patch.ok) {
			rule = record(
				withCssRevision(rule, patch.css, {
					now: 1_200,
					summary: "Patch margin",
				}),
			);
		}
		rule = record(
			withCssRevision(rule, snapshots.get(1) ?? rule.css, {
				now: 1_300,
				summary: "Revert to version 1",
			}),
		);

		expect(rule.version).toBe(4);
		expect(rule.revisions.map((revision) => revision.version)).toEqual([
			1, 2, 3, 4,
		]);
		for (const revision of rule.revisions) {
			expect(snapshots.get(revision.version)).toBeDefined();
		}
		expect(rule.css).toBe(snapshots.get(4));
		expect(rule.css).toBe("body { color: red; margin: 0; }");
	});
});
