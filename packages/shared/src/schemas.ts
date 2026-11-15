import { z } from "zod";

/**
 * Supported URL pattern modes for a {@link StyleRule}.
 *
 * Mirrors the five pattern types in PLAN.md section 3.3.
 */
export const PatternTypeSchema = z.enum([
	"urlpattern",
	"glob",
	"prefix",
	"exact",
	"regex",
]);

export type PatternType = z.infer<typeof PatternTypeSchema>;

/**
 * A nonnegative, integer Unix timestamp in milliseconds.
 *
 * `z.number().int()` rejects `NaN` and both infinities in addition to
 * non-integral values.
 */
const TimestampSchema = z.number().int().nonnegative();

/**
 * Metadata for one historical version of a rule.
 *
 * Revision summaries are optional; the version and creation time are required
 * and validated with the same rules as the owning rule.
 */
export const RuleRevisionSchema = z.object({
	version: z.number().int().positive(),
	createdAt: TimestampSchema,
	summary: z.string().optional(),
});

export type RuleRevision = z.infer<typeof RuleRevisionSchema>;

/**
 * Maximum number of revision entries retained per rule.
 */
export const MAX_RULE_REVISIONS = 20;

/**
 * A persisted CSS rule.
 *
 * Required numeric values are finite integers where applicable, and revision
 * history is bounded to {@link MAX_RULE_REVISIONS} entries.
 */
export const StyleRuleSchema = z.object({
	id: z.string().min(1),
	name: z.string(),
	urlPattern: z.string().min(1),
	patternType: PatternTypeSchema,
	css: z.string(),
	enabled: z.boolean(),
	priority: z.number().optional(),
	version: z.number().int().positive(),
	updatedAt: TimestampSchema,
	deletedAt: TimestampSchema.optional(),
	revisions: z.array(RuleRevisionSchema).max(MAX_RULE_REVISIONS),
});

export type StyleRule = z.infer<typeof StyleRuleSchema>;
