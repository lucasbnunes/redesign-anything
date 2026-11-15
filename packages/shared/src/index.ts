/**
 * Shared public API for Redesign Anything.
 *
 * Consumers import schemas, matching, and their inferred types from this entry
 * point and must not depend on internal file paths.
 */

export type { UrlMatchable } from "./matcher.js";
export { globToRegExpSource, matchesUrl } from "./matcher.js";
export type { CascadeRule, RuleActivity } from "./priority.js";
export {
	compareCascadeOrder,
	isActiveRule,
	patternTier,
	selectActiveRules,
} from "./priority.js";
export type { PatternType, RuleRevision, StyleRule } from "./schemas.js";
export {
	MAX_RULE_REVISIONS,
	PatternTypeSchema,
	RuleRevisionSchema,
	StyleRuleSchema,
} from "./schemas.js";
