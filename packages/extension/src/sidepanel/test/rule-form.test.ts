/**
 * Rule form draft tests.
 *
 * Dirty detection decides whether navigation must confirm before it discards a
 * draft, so it is pure and compared field by field against the current stored
 * record or the empty create form.
 */
import { describe, expect, it } from "vitest";
import { emptyRuleDraft, isDraftDirty, ruleDraftFrom } from "../lib/rule-form";
import { makeRule } from "./fakes";

describe("draft dirty detection", () => {
	it("treats an untouched create form as clean", () => {
		expect(isDraftDirty(emptyRuleDraft(), null, undefined)).toBe(false);
	});

	it("treats any create input as dirty", () => {
		const draft = { ...emptyRuleDraft(), name: "Typed name" };
		expect(isDraftDirty(draft, null, undefined)).toBe(true);
	});

	it("treats an existing draft equal to the stored rule as clean", () => {
		const stored = makeRule();
		expect(isDraftDirty(ruleDraftFrom(stored), stored.id, stored)).toBe(false);
	});

	it("ignores stored metadata that the draft does not carry", () => {
		const stored = makeRule();
		const newer = makeRule({ version: 4, updatedAt: 1_700_000_000_900 });
		expect(isDraftDirty(ruleDraftFrom(stored), newer.id, newer)).toBe(false);
	});

	it("detects a changed field on an existing rule", () => {
		const stored = makeRule();
		const draft = { ...ruleDraftFrom(stored), css: "body { color: blue; }" };
		expect(isDraftDirty(draft, stored.id, stored)).toBe(true);
	});

	it("treats a vanished stored rule as dirty", () => {
		expect(isDraftDirty(emptyRuleDraft(), "rule-gone", undefined)).toBe(true);
	});
});
