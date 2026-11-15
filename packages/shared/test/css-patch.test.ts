import {
	applyCssPatch,
	countLiteralOccurrences,
	normalizeCssNewlines,
} from "@redesign-anything/shared";
import { describe, expect, it } from "vitest";

describe("normalizeCssNewlines", () => {
	it("converts CRLF pairs and lone CR characters to LF", () => {
		expect(normalizeCssNewlines("a\r\nb\rc\n")).toBe("a\nb\nc\n");
	});

	it("leaves LF-only input unchanged", () => {
		expect(normalizeCssNewlines("a\nb\n")).toBe("a\nb\n");
	});
});

describe("countLiteralOccurrences", () => {
	it("counts non-overlapping literal occurrences", () => {
		expect(countLiteralOccurrences("aaaa", "aa")).toBe(2);
	});

	it("treats regular expression metacharacters literally", () => {
		expect(countLiteralOccurrences("x.*y.*z", ".*")).toBe(2);
	});

	it("treats an empty search as zero occurrences", () => {
		expect(countLiteralOccurrences("abc", "")).toBe(0);
	});
});

describe("applyCssPatch", () => {
	it("applies patches sequentially to the current text", () => {
		const result = applyCssPatch("body { color: red; }", [
			{ search: "color: red", replacement: "color: blue" },
			{ search: "color: blue", replacement: "color: green" },
		]);

		expect(result).toEqual({ ok: true, css: "body { color: green; }" });
	});

	it("treats patch text literally instead of as a regular expression", () => {
		const result = applyCssPatch("x.*y", [{ search: ".*", replacement: "@" }]);

		expect(result).toEqual({ ok: true, css: "x@y" });
	});

	it("does not expand replacement patterns such as $&, $1, or backslashes", () => {
		const result = applyCssPatch("content: 'a$&b';", [
			{ search: "a$&b", replacement: "$1\\$&" },
		]);

		expect(result).toEqual({ ok: true, css: "content: '$1\\$&';" });
	});

	it("normalizes CRLF and lone CR before matching", () => {
		const result = applyCssPatch("a\r\nb\rc\r\n", [
			{ search: "a\nb\nc", replacement: "a b c" },
		]);

		expect(result).toEqual({ ok: true, css: "a b c\n" });
	});

	it("returns normalized CSS unchanged for an empty patch list", () => {
		const result = applyCssPatch("a\r\nb\rc", []);

		expect(result).toEqual({ ok: true, css: "a\nb\nc" });
	});

	it("rejects a patch that matches zero times with its index", () => {
		const result = applyCssPatch("body { color: red; }", [
			{ search: "color: red", replacement: "color: blue" },
			{ search: "missing", replacement: "value" },
		]);

		expect(result).toEqual({ ok: false, failingIndex: 1 });
	});

	it("rejects a patch that matches multiple times with its index", () => {
		const result = applyCssPatch("a { color: red; } b { color: red; }", [
			{ search: "a {", replacement: "a{" },
			{ search: "color: red", replacement: "color: blue" },
		]);

		expect(result).toEqual({ ok: false, failingIndex: 1 });
	});

	it("rejects an empty search string", () => {
		const result = applyCssPatch("body {}", [
			{ search: "", replacement: "color: red;" },
		]);

		expect(result).toEqual({ ok: false, failingIndex: 0 });
	});

	it("does not mutate the input CSS or patch list", () => {
		const css = "a { color: red; }";
		const patches = [{ search: "color: red", replacement: "color: blue" }];

		applyCssPatch(css, patches);

		expect(css).toBe("a { color: red; }");
		expect(patches).toEqual([
			{ search: "color: red", replacement: "color: blue" },
		]);
	});
});
