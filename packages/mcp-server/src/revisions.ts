/**
 * Revision helpers now live in `@restyle-anything/shared` so the server and
 * the extension share one implementation. This module re-exports them to keep
 * existing server imports stable.
 */
export type { CssRevisionOptions } from "@restyle-anything/shared";
export {
	appendRuleRevision,
	createRuleRevision,
	nextRuleTimestamp,
	trimRuleRevisions,
	withCssRevision,
} from "@restyle-anything/shared";
