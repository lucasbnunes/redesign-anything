import {
	CssPreviewEntrySchema,
	CssPreviewsRecordSchema,
} from "@redesign-anything/shared";
import { describe, expect, it } from "vitest";

/** A complete, valid preview entry used as the base for malformed variants. */
function validEntry(): Record<string, unknown> {
	return {
		css: "body { background: #111; }",
		baseVersion: 3,
	};
}

function validRecord(): Record<string, unknown> {
	return {
		"rule-1": validEntry(),
		"rule-2": { css: "a { color: blue; }", baseVersion: 1 },
	};
}

describe("CssPreviewEntrySchema", () => {
	it("accepts a valid entry and preserves typed values", () => {
		const result = CssPreviewEntrySchema.safeParse(validEntry());

		expect(result.success).toBe(true);
		if (!result.success) {
			return;
		}
		expect(result.data.css).toBe("body { background: #111; }");
		expect(result.data.baseVersion).toBe(3);
	});

	it("accepts empty CSS", () => {
		expect(
			CssPreviewEntrySchema.safeParse({ ...validEntry(), css: "" }).success,
		).toBe(true);
	});

	it.each(["css", "baseVersion"])(
		"rejects an entry missing the required field %s",
		(field) => {
			const entry = validEntry();
			delete entry[field];
			expect(CssPreviewEntrySchema.safeParse(entry).success).toBe(false);
		},
	);

	it.each([
		["baseVersion", 0],
		["baseVersion", -1],
		["baseVersion", 1.5],
		["baseVersion", "3"],
		["baseVersion", Number.POSITIVE_INFINITY],
		["baseVersion", Number.NaN],
	])("rejects the invalid baseVersion %s=%s", (field, value) => {
		expect(
			CssPreviewEntrySchema.safeParse({ ...validEntry(), [field]: value })
				.success,
		).toBe(false);
	});

	it.each([
		["css", 42],
		["css", null],
		["css", ["body { }"]],
	])("rejects the non-string css %s=%s", (field, value) => {
		expect(
			CssPreviewEntrySchema.safeParse({ ...validEntry(), [field]: value })
				.success,
		).toBe(false);
	});

	it("rejects an entry with an unknown key", () => {
		expect(
			CssPreviewEntrySchema.safeParse({
				...validEntry(),
				enabled: true,
			}).success,
		).toBe(false);
	});

	it("rejects a non-object entry", () => {
		expect(CssPreviewEntrySchema.safeParse("body { }").success).toBe(false);
		expect(CssPreviewEntrySchema.safeParse(null).success).toBe(false);
	});
});

describe("CssPreviewsRecordSchema", () => {
	it("accepts a valid record keyed by rule ID", () => {
		const result = CssPreviewsRecordSchema.safeParse(validRecord());

		expect(result.success).toBe(true);
		if (!result.success) {
			return;
		}
		expect(Object.keys(result.data)).toEqual(["rule-1", "rule-2"]);
		expect(result.data["rule-2"]?.baseVersion).toBe(1);
	});

	it("accepts an empty record", () => {
		expect(CssPreviewsRecordSchema.safeParse({}).success).toBe(true);
	});

	it("rejects a record containing an invalid entry", () => {
		expect(
			CssPreviewsRecordSchema.safeParse({
				...validRecord(),
				"rule-3": { css: "a { }", baseVersion: 0 },
			}).success,
		).toBe(false);
	});

	it("rejects a record containing an entry with an unknown key", () => {
		expect(
			CssPreviewsRecordSchema.safeParse({
				"rule-1": { ...validEntry(), stale: true },
			}).success,
		).toBe(false);
	});

	it.each([
		["a string", "preview"],
		["an array", [validEntry()]],
		["null", null],
	])("rejects %s instead of a record", (_label, value) => {
		expect(CssPreviewsRecordSchema.safeParse(value).success).toBe(false);
	});
});
