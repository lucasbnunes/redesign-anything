import { z } from "zod";

/**
 * One ephemeral CSS preview for a rule being edited.
 *
 * `baseVersion` is the rule version the draft was written against, so a
 * style overlay applies only while the committed rule still has that version.
 * Previews are never persisted as rules and never synchronized.
 */
export const CssPreviewEntrySchema = z
	.object({
		css: z.string(),
		baseVersion: z.number().int().positive(),
	})
	.strict();

export type CssPreviewEntry = z.infer<typeof CssPreviewEntrySchema>;

/**
 * The `chrome.storage.local.cssPreviews` payload, keyed by rule ID.
 *
 * Each value is validated by {@link CssPreviewEntrySchema}; unknown keys are
 * rejected by that schema, and a non-object value fails this record schema.
 */
export const CssPreviewsRecordSchema = z.record(
	z.string(),
	CssPreviewEntrySchema,
);

export type CssPreviewsRecord = z.infer<typeof CssPreviewsRecordSchema>;
