import type { PatternType, UrlMatchable } from "@redesign-anything/shared";
import { matchesUrl } from "@redesign-anything/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

function rule(patternType: PatternType, urlPattern: string): UrlMatchable {
	return { patternType, urlPattern };
}

describe("exact URL matching", () => {
	it("matches only when the complete URL string is equal", () => {
		const url = "https://example.com/team/settings?tab=profile#section";

		expect(matchesUrl(rule("exact", url), url)).toBe(true);
		expect(
			matchesUrl(rule("exact", "https://example.com/team/settings"), url),
		).toBe(false);
		expect(matchesUrl(rule("exact", `${url}/extra`), url)).toBe(false);
	});

	it("is case-sensitive", () => {
		expect(
			matchesUrl(
				rule("exact", "https://example.com/Team"),
				"https://example.com/team",
			),
		).toBe(false);
	});
});

describe("prefix URL matching", () => {
	it("matches when the complete URL starts with the pattern", () => {
		expect(
			matchesUrl(
				rule("prefix", "https://example.com/team"),
				"https://example.com/team/settings?tab=profile",
			),
		).toBe(true);
	});

	it("anchors the comparison to the first character of the URL", () => {
		expect(
			matchesUrl(
				rule("prefix", "example.com/team"),
				"https://example.com/team/settings",
			),
		).toBe(false);
		expect(
			matchesUrl(
				rule("prefix", "https://other.example.com"),
				"https://example.com/team",
			),
		).toBe(false);
	});
});

describe("glob URL matching", () => {
	it("lets a wildcard span path, query, and fragment components", () => {
		const glob = rule("glob", "https://example.com/*/settings*");

		expect(
			matchesUrl(glob, "https://example.com/team/settings?tab=profile"),
		).toBe(true);
		expect(matchesUrl(glob, "https://example.com/team/profile")).toBe(false);
	});

	it("lets a wildcard span the host and the path", () => {
		const glob = rule("glob", "https://*.example.com/*");

		expect(
			matchesUrl(glob, "https://api.example.com/team/settings?tab=x"),
		).toBe(true);
		expect(matchesUrl(glob, "https://example.com/team/settings")).toBe(false);
	});

	it("lets a wildcard match an empty sequence", () => {
		const glob = rule("glob", "https://example.com/*settings");

		expect(matchesUrl(glob, "https://example.com/settings")).toBe(true);
		expect(matchesUrl(glob, "https://example.com/team/settings")).toBe(true);
	});

	it("anchors the pattern to the complete URL", () => {
		expect(
			matchesUrl(rule("glob", "example.com"), "https://example.com/team"),
		).toBe(false);
		expect(
			matchesUrl(
				rule("glob", "https://example.com"),
				"https://example.com/team",
			),
		).toBe(false);
		expect(
			matchesUrl(
				rule("glob", "https://example.com/team"),
				"https://example.com/team/",
			),
		).toBe(false);
	});

	it("treats regular-expression metacharacters as literal text", () => {
		expect(
			matchesUrl(
				rule("glob", "https://example.com/a+b"),
				"https://example.com/a+b",
			),
		).toBe(true);
		expect(
			matchesUrl(
				rule("glob", "https://example.com/a+b"),
				"https://example.com/aaab",
			),
		).toBe(false);
		expect(
			matchesUrl(
				rule("glob", "https://example.com/a.b"),
				"https://example.com/axb",
			),
		).toBe(false);
		expect(
			matchesUrl(
				rule("glob", "https://example.com/(x)"),
				"https://example.com/x",
			),
		).toBe(false);
		expect(
			matchesUrl(
				rule("glob", "https://example.com/[x]"),
				"https://example.com/x",
			),
		).toBe(false);
		expect(
			matchesUrl(
				rule("glob", "https://example.com/a$"),
				"https://example.com/a",
			),
		).toBe(false);
		expect(
			matchesUrl(
				rule("glob", "https://example.com/a^b"),
				"https://example.com/ab",
			),
		).toBe(false);
		expect(
			matchesUrl(
				rule("glob", "https://example.com/a|b"),
				"https://example.com/ab",
			),
		).toBe(false);
		expect(
			matchesUrl(
				rule("glob", "https://example.com/a{2}"),
				"https://example.com/aa",
			),
		).toBe(false);
	});

	it("keeps URL punctuation literal in the query string", () => {
		const glob = rule("glob", "https://example.com/search?q=1&lang=en");

		expect(matchesUrl(glob, "https://example.com/search?q=1&lang=en")).toBe(
			true,
		);
		expect(matchesUrl(glob, "https://example.com/search?q=1")).toBe(false);
		expect(matchesUrl(glob, "https://example.com/searchq=1&lang=en")).toBe(
			false,
		);
	});
});

describe("URLPattern matching", () => {
	it("uses standard named-group semantics", () => {
		const pattern = rule(
			"urlpattern",
			"https://example.com/team/:member/settings",
		);

		expect(
			matchesUrl(pattern, "https://example.com/team/core/settings?tab=profile"),
		).toBe(true);
		expect(matchesUrl(pattern, "https://example.com/team/core/profile")).toBe(
			false,
		);
	});

	it("supports wildcard path segments", () => {
		const pattern = rule("urlpattern", "https://example.com/team/*");

		expect(matchesUrl(pattern, "https://example.com/team/a/b?x=1")).toBe(true);
		expect(matchesUrl(pattern, "https://example.com/other")).toBe(false);
	});

	it("supports URLPattern regular-expression groups", () => {
		const pattern = rule("urlpattern", "https://example.com/user/:id(\\d+)");

		expect(matchesUrl(pattern, "https://example.com/user/42")).toBe(true);
		expect(matchesUrl(pattern, "https://example.com/user/abc")).toBe(false);
	});

	it("matches the scheme and host exactly", () => {
		const pattern = rule("urlpattern", "https://example.com/*");

		expect(matchesUrl(pattern, "https://example.com/team")).toBe(true);
		expect(matchesUrl(pattern, "http://example.com/team")).toBe(false);
		expect(matchesUrl(pattern, "https://other.com/team")).toBe(false);
	});
});

describe("regular-expression matching", () => {
	it("finds a match anywhere in the complete URL", () => {
		expect(
			matchesUrl(
				rule("regex", "team/(core|design)/settings"),
				"https://example.com/team/core/settings?tab=profile",
			),
		).toBe(true);
		expect(
			matchesUrl(
				rule("regex", "settings$"),
				"https://example.com/team/core/settings",
			),
		).toBe(true);
	});

	it("does not match a URL outside the expression", () => {
		expect(
			matchesUrl(
				rule("regex", "^https://example\\.com/admin/"),
				"https://example.com/team/core/settings",
			),
		).toBe(false);
	});
});

describe("invalid patterns fail closed", () => {
	it("returns false for an invalid regular expression", () => {
		expect(() =>
			matchesUrl(
				rule("regex", "https://example.com/("),
				"https://example.com/(",
			),
		).not.toThrow();
		expect(
			matchesUrl(
				rule("regex", "https://example.com/("),
				"https://example.com/x",
			),
		).toBe(false);
	});

	it("returns false for an invalid URLPattern", () => {
		expect(
			matchesUrl(
				rule("urlpattern", "https://example.com/:id(("),
				"https://example.com/team",
			),
		).toBe(false);
	});

	it("keeps evaluating other rules after an invalid pattern", () => {
		const rules: UrlMatchable[] = [
			rule("regex", "https://example.com/("),
			rule("glob", "https://example.com/*"),
			rule("exact", "https://example.com/team/settings"),
		];

		const matched = rules.filter((candidate) =>
			matchesUrl(candidate, "https://example.com/team/settings"),
		);

		expect(matched).toEqual([
			rule("glob", "https://example.com/*"),
			rule("exact", "https://example.com/team/settings"),
		]);
	});

	it("treats an unknown pattern type as non-matching", () => {
		const unknown = {
			patternType: "substring",
			urlPattern: "example.com",
		} as unknown as UrlMatchable;

		expect(matchesUrl(unknown, "https://example.com/")).toBe(false);
	});
});

describe("URLPattern runtime fallback", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.resetModules();
	});

	it("uses urlpattern-polyfill when the runtime has no native constructor", async () => {
		vi.resetModules();
		vi.stubGlobal("URLPattern", undefined);

		const { matchesUrl: matchesWithFallback } = await import(
			"../src/matcher.js"
		);

		// Without a native constructor, the static polyfill fallback is used, so
		// URLPattern rules still evaluate instead of failing closed.
		expect(
			matchesWithFallback(
				rule("urlpattern", "https://example.com/team/:member"),
				"https://example.com/team/core",
			),
		).toBe(true);
		expect(
			matchesWithFallback(
				rule("urlpattern", "https://example.com/team/:member"),
				"https://example.com/team",
			),
		).toBe(false);
	});
});
