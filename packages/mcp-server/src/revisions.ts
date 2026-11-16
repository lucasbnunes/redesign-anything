/**
 * Revision helpers now live in `@redesign-anything/shared` so the server and
 * the extension share one implementation. This module re-exports them to keep
 * existing server imports stable.
 */
export type { CssRevisionOptions } from "@redesign-anything/shared";
export {
	appendRuleRevision,
	createRuleRevision,
	nextRuleTimestamp,
	trimRuleRevisions,
	withCssRevision,
} from "@redesign-anything/shared";
