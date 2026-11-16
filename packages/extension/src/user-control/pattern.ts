/**
 * URL-pattern validity checks for rule mutations.
 *
 * The content matcher never throws: an invalid pattern simply matches
 * nothing. A mutation must fail closed instead, so a stored rule can never be
 * saved with a pattern that the injector cannot compile. The check mirrors the
 * matcher's compile step for each pattern type.
 */
import {
	globToRegExpSource,
	type PatternType,
} from "@redesign-anything/shared";

/** The subset of a `URLPattern` constructor the validity check needs. */
interface UrlPatternConstructorLike {
	new (input: string): unknown;
}

function urlPatternConstructor(): UrlPatternConstructorLike | undefined {
	const candidate = (globalThis as { URLPattern?: unknown }).URLPattern;
	return typeof candidate === "function"
		? (candidate as UrlPatternConstructorLike)
		: undefined;
}

/**
 * Whether `urlPattern` compiles for `patternType`.
 *
 * `exact` and `prefix` compare the pattern string directly, so any non-empty
 * value is valid. `glob` escapes everything except `*`, so it always
 * compiles. `regex` and `urlpattern` can be syntactically invalid; both are
 * checked by constructing them, and a missing `URLPattern` constructor leaves
 * the pattern unverifiable rather than rejecting valid input.
 */
export function isPatternValid(
	patternType: PatternType,
	urlPattern: string,
): boolean {
	if (urlPattern.length === 0) {
		return false;
	}

	try {
		switch (patternType) {
			case "exact":
			case "prefix":
				return true;
			case "glob":
				new RegExp(globToRegExpSource(urlPattern));
				return true;
			case "regex":
				new RegExp(urlPattern);
				return true;
			case "urlpattern": {
				const UrlPattern = urlPatternConstructor();
				if (UrlPattern === undefined) {
					return true;
				}
				new UrlPattern(urlPattern);
				return true;
			}
			default:
				return false;
		}
	} catch {
		return false;
	}
}
