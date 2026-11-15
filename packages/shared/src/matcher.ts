import type { StyleRule } from "./schemas.js";
import { resolveUrlPatternConstructor } from "./url-pattern.js";

/**
 * The rule fields required to decide whether a URL matches.
 *
 * Using a structural subset keeps the matcher usable with validated
 * {@link StyleRule} records and with lightweight test fixtures.
 */
export type UrlMatchable = Pick<StyleRule, "urlPattern" | "patternType">;

/**
 * Regular-expression metacharacters that a glob treats as literal text.
 *
 * `*` is intentionally absent: it is the only glob operator.
 */
const REGEX_METACHARACTERS = /[.*+?^${}()|[\]\\]/g;

/**
 * Convert a glob pattern into an anchored regular-expression source.
 *
 * Every regular-expression metacharacter except `*` is escaped, each `*`
 * becomes `.*`, and the result is anchored to the complete input string. A
 * `*` can therefore span the host, path, query, and fragment of a URL.
 */
export function globToRegExpSource(pattern: string): string {
	const source = pattern
		.split("*")
		.map((segment) => segment.replace(REGEX_METACHARACTERS, "\\$&"))
		.join(".*");

	return `^${source}$`;
}

function matchesGlob(pattern: string, url: string): boolean {
	return new RegExp(globToRegExpSource(pattern)).test(url);
}

function matchesRegex(pattern: string, url: string): boolean {
	return new RegExp(pattern).test(url);
}

function matchesUrlPattern(pattern: string, url: string): boolean {
	const UrlPattern = resolveUrlPatternConstructor();
	if (!UrlPattern) {
		return false;
	}

	return new UrlPattern(pattern).test(url);
}

/**
 * Decide whether `url` matches the rule's URL pattern.
 *
 * Pattern semantics:
 * - `exact`: the complete URL string equals `urlPattern`.
 * - `prefix`: the complete URL string starts with `urlPattern`.
 * - `glob`: `*` matches any sequence of characters; all other characters are
 *   literal, and the pattern is anchored to the complete URL.
 * - `urlpattern`: standard `URLPattern` matching.
 * - `regex`: a JavaScript `RegExp` search in the complete URL string.
 *
 * Any invalid pattern, unknown pattern type, or malformed input returns
 * `false`; this function never throws into the caller. One invalid rule
 * therefore cannot prevent other rules from being evaluated.
 */
export function matchesUrl(rule: UrlMatchable, url: string): boolean {
	try {
		switch (rule.patternType) {
			case "exact":
				return url === rule.urlPattern;
			case "prefix":
				return url.startsWith(rule.urlPattern);
			case "glob":
				return matchesGlob(rule.urlPattern, url);
			case "urlpattern":
				return matchesUrlPattern(rule.urlPattern, url);
			case "regex":
				return matchesRegex(rule.urlPattern, url);
			default:
				return false;
		}
	} catch {
		return false;
	}
}
