import { normalizeCssNewlines } from "./css-patch.js";
import type { RuleRevision, StyleRule } from "./schemas.js";
import { MAX_RULE_REVISIONS } from "./schemas.js";

/**
 * Create revision metadata without an `undefined` summary key.
 */
export function createRuleRevision(
	version: number,
	createdAt: number,
	summary?: string,
): RuleRevision {
	return summary === undefined
		? { version, createdAt }
		: { version, createdAt, summary };
}

/**
 * Return the monotonic timestamp for a rule mutation.
 *
 * Rapid edits must stay ordered even when the wall clock does not advance, so
 * the result is always greater than the previous update time.
 */
export function nextRuleTimestamp(
	previous: StyleRule | undefined,
	now: number = Date.now(),
): number {
	const base = previous === undefined ? 0 : previous.updatedAt + 1;
	return Math.max(Math.max(now, 0), base);
}

/**
 * Keep the newest `max` revisions, in ascending version order.
 */
export function trimRuleRevisions(
	revisions: readonly RuleRevision[],
	max: number = MAX_RULE_REVISIONS,
): RuleRevision[] {
	const sorted = [...revisions].sort((a, b) => a.version - b.version);
	return sorted.slice(Math.max(0, sorted.length - max));
}

/**
 * Append one revision and enforce the history bound.
 */
export function appendRuleRevision(
	revisions: readonly RuleRevision[],
	revision: RuleRevision,
	max: number = MAX_RULE_REVISIONS,
): RuleRevision[] {
	return trimRuleRevisions([...revisions, revision], max);
}

/**
 * Options for {@link withCssRevision}.
 */
export interface CssRevisionOptions {
	/** Wall clock used for the new revision timestamp. */
	now?: number;
	/** Human-readable summary stored with the revision. */
	summary?: string;
	/** Revision bound. Defaults to {@link MAX_RULE_REVISIONS}. */
	maxRevisions?: number;
}

/**
 * Produce the next rule record for a CSS-changing operation.
 *
 * The returned record has normalized CSS, a monotonically incremented version
 * and timestamp, and a matching revision entry trimmed to the history bound.
 * It is a new object; the input rule is never mutated.
 *
 * Callers must only use this helper when the CSS actually changes. A
 * metadata-only commit (for example an unchanged CSS upsert) advances the
 * version and timestamp without a revision, so this helper would record a
 * spurious history entry for it.
 */
export function withCssRevision(
	rule: StyleRule,
	css: string,
	options: CssRevisionOptions = {},
): StyleRule {
	const updatedAt = nextRuleTimestamp(rule, options.now);
	const version = rule.version + 1;
	const revisions = appendRuleRevision(
		rule.revisions,
		createRuleRevision(version, updatedAt, options.summary),
		options.maxRevisions,
	);

	return {
		...rule,
		css: normalizeCssNewlines(css),
		version,
		updatedAt,
		revisions,
	};
}
