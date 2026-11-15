import { matchesUrl } from "./matcher.js";
import type { PatternType, StyleRule } from "./schemas.js";

/**
 * The rule fields that participate in the four-part cascade comparator.
 *
 * Using a structural subset keeps the comparator usable with validated
 * {@link StyleRule} records and with lightweight test fixtures.
 */
export type CascadeRule = Pick<
	StyleRule,
	"id" | "urlPattern" | "patternType" | "priority"
>;

/** The fields that decide whether a rule is eligible at all. */
export type RuleActivity = Pick<StyleRule, "enabled" | "deletedAt">;

/**
 * Automatic cascade tier for each pattern type.
 *
 * Lower tiers sort first, so broad selectors such as regex and glob rules
 * inject before more specific URLPattern, prefix, and exact rules.
 */
const PATTERN_TIERS: Record<PatternType, number> = {
	regex: 1,
	glob: 1,
	urlpattern: 2,
	prefix: 2,
	exact: 3,
};

/**
 * Return the automatic cascade tier for a pattern type.
 *
 * - Tier 1: `regex` and `glob`
 * - Tier 2: `urlpattern` and `prefix`
 * - Tier 3: `exact`
 */
export function patternTier(patternType: PatternType): number {
	return PATTERN_TIERS[patternType];
}

/**
 * Compare two strings by UTF-16 code unit.
 *
 * Relational string comparison is code-unit based and therefore independent
 * of the runtime locale, unlike `String.prototype.localeCompare`.
 */
function compareCodeUnits(a: string, b: string): number {
	if (a < b) {
		return -1;
	}
	if (a > b) {
		return 1;
	}
	return 0;
}

/**
 * Compare two numbers, returning a negative, zero, or positive result.
 */
function compareNumbers(a: number, b: number): number {
	if (a < b) {
		return -1;
	}
	if (a > b) {
		return 1;
	}
	return 0;
}

/**
 * Compare rules by the deterministic four-part cascade tuple.
 *
 * Ascending order by `(priority ?? 0, patternTier, urlPattern.length, id)`.
 * Higher-precedence rules therefore sort later and win the CSS cascade.
 * Invalid numeric priorities are rejected by the schema before they reach
 * this comparator.
 */
export function compareCascadeOrder(a: CascadeRule, b: CascadeRule): number {
	const priorityComparison = compareNumbers(a.priority ?? 0, b.priority ?? 0);
	if (priorityComparison !== 0) {
		return priorityComparison;
	}

	const tierComparison = compareNumbers(
		patternTier(a.patternType),
		patternTier(b.patternType),
	);
	if (tierComparison !== 0) {
		return tierComparison;
	}

	const lengthComparison = compareNumbers(
		a.urlPattern.length,
		b.urlPattern.length,
	);
	if (lengthComparison !== 0) {
		return lengthComparison;
	}

	return compareCodeUnits(a.id, b.id);
}

/**
 * Decide whether a rule may participate in matching and CSS application.
 *
 * Disabled rules and rules with a `deletedAt` tombstone are inactive.
 */
export function isActiveRule(rule: RuleActivity): boolean {
	return rule.enabled && rule.deletedAt === undefined;
}

/**
 * Select the active rules that match `url`, in cascade order.
 *
 * Returns a new array, sorted ascending by
 * {@link compareCascadeOrder}; the caller's array and rule objects are never
 * mutated, so validated storage data can be passed directly.
 */
export function selectActiveRules(
	rules: readonly StyleRule[],
	url: string,
): StyleRule[] {
	return rules
		.filter((rule) => isActiveRule(rule) && matchesUrl(rule, url))
		.sort(compareCascadeOrder);
}
