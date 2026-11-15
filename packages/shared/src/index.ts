/**
 * Shared public API for Redesign Anything.
 *
 * Consumers import schemas and their inferred types from this entry point and
 * must not depend on internal file paths.
 */
export {
	MAX_RULE_REVISIONS,
	PatternTypeSchema,
	RuleRevisionSchema,
	StyleRuleSchema,
} from "./schemas.js";
export type { PatternType, RuleRevision, StyleRule } from "./schemas.js";
