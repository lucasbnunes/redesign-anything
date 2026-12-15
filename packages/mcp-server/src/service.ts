import { randomUUID } from "node:crypto";
import type {
	CssPatch,
	CssPreviewEntry,
	PatternType,
	RuleSummary,
	StyleRule,
} from "@redesign-anything/shared";
import {
	applyCssPatch,
	createRuleSummary,
	matchesUrl,
	normalizeCssNewlines,
} from "@redesign-anything/shared";
import {
	createRuleRevision,
	nextRuleTimestamp,
	withCssRevision,
} from "./revisions.js";
import type { RuleStorage } from "./storage.js";

/**
 * Stable error codes returned by the rule application service.
 *
 * The same codes travel over the MCP tool surface and the leader RPC
 * envelope, so a follower and a leader report identical failures.
 */
export type RuleServiceErrorCode =
	| "rule_not_found"
	| "rule_deleted"
	| "revision_not_found"
	| "no_previous_revision"
	| "patch_conflict"
	| "invalid_params"
	| "invalid_request"
	| "protocol_error"
	| "rpc_unavailable"
	| "commit_failed"
	| "internal_error";

/**
 * A rule operation failure with a machine-readable code and optional details.
 *
 * `details` carries structured context, for example the zero-based
 * `failingIndex` of an ambiguous CSS patch.
 */
export class RuleServiceError extends Error {
	readonly code: RuleServiceErrorCode;
	readonly details: unknown;

	constructor(code: RuleServiceErrorCode, message: string, details?: unknown) {
		super(message);
		this.name = "RuleServiceError";
		this.code = code;
		this.details = details;
	}
}

/**
 * Convert any thrown value into a {@link RuleServiceError}.
 *
 * Storage failures are reported as `commit_failed`; an already coded error is
 * preserved so callers can distinguish validation failures from I/O failure.
 */
export function toRuleServiceError(error: unknown): RuleServiceError {
	if (error instanceof RuleServiceError) {
		return error;
	}
	const message = error instanceof Error ? error.message : String(error);
	return new RuleServiceError("commit_failed", message);
}

/**
 * Input for {@link RuleService.listRules}.
 */
export interface ListRulesQuery {
	/** Restrict results to rules whose URL pattern matches this URL. */
	url?: string | undefined;
	/** Include disabled rules. Deleted tombstones are always hidden. */
	includeDisabled?: boolean | undefined;
}

/**
 * Input for {@link RuleService.getRule}.
 */
export interface GetRuleInput {
	id: string;
}

/**
 * Input for {@link RuleService.upsertRule}.
 *
 * `name`, `urlPattern`, and `css` are required. `patternType`, `enabled`, and
 * `priority` default on creation and are preserved on update when omitted.
 */
export interface UpsertRuleInput {
	id?: string | undefined;
	name: string;
	urlPattern: string;
	patternType?: PatternType | undefined;
	css: string;
	enabled?: boolean | undefined;
	priority?: number | undefined;
}

/**
 * Input for {@link RuleService.patchRuleCss}.
 */
export interface PatchRuleCssInput {
	id: string;
	patches: readonly CssPatch[];
}

/**
 * Input for {@link RuleService.toggleRule}.
 */
export interface ToggleRuleInput {
	id: string;
	enabled: boolean;
}

/**
 * Input for {@link RuleService.deleteRule}.
 */
export interface DeleteRuleInput {
	id: string;
}

/**
 * Input for {@link RuleService.revertRule}.
 */
export interface RevertRuleInput {
	id: string;
	/** Historical CSS version. Omitted selects the preceding revision. */
	version?: number | undefined;
}

/**
 * Input for {@link RuleService.previewRule}.
 *
 * Exactly one action is required; the RPC envelope validates this, and the
 * service repeats the check so direct callers cannot bypass it.
 */
export interface PreviewRuleInput {
	id: string;
	css?: string | undefined;
	clear?: boolean | undefined;
}

/**
 * One accepted preview resolution before delivery.
 *
 * `entry` is the exact storage entry to show, or null to remove the preview.
 * The service never writes these values to rule storage.
 */
export interface PreviewRuleResolution {
	id: string;
	baseVersion: number;
	entry: CssPreviewEntry | null;
}

/**
 * Options for {@link RuleService}.
 */
export interface RuleServiceOptions {
	/** Wall clock, injectable for deterministic tests. Defaults to `Date.now`. */
	now?: (() => number) | undefined;
	/**
	 * Broadcast hook called once per committed rule, after every file write and
	 * the index commit have succeeded. Never called for a failed mutation.
	 */
	onCommitted?: ((rule: StyleRule) => void | Promise<void>) | undefined;
}

function notFound(ruleId: string): RuleServiceError {
	return new RuleServiceError(
		"rule_not_found",
		`Rule ${JSON.stringify(ruleId)} does not exist`,
	);
}

function deleted(ruleId: string): RuleServiceError {
	return new RuleServiceError(
		"rule_deleted",
		`Rule ${JSON.stringify(ruleId)} is deleted and cannot be modified`,
	);
}

function requireRule(rule: StyleRule | undefined): StyleRule {
	if (rule === undefined) {
		throw new Error("Committed mutation did not produce a rule record");
	}
	return rule;
}

/**
 * Apply a mutation that must target one existing, non-deleted rule.
 */
function targetRule(
	rules: ReadonlyMap<string, StyleRule>,
	ruleId: string,
): StyleRule {
	const rule = rules.get(ruleId);
	if (rule === undefined) {
		throw notFound(ruleId);
	}
	if (rule.deletedAt !== undefined) {
		throw deleted(ruleId);
	}
	return rule;
}

/**
 * Return the next lower CSS revision version, or `undefined`.
 */
function precedingRevisionVersion(rule: StyleRule): number | undefined {
	let best: number | undefined;
	for (const revision of rule.revisions) {
		if (revision.version >= rule.version) {
			continue;
		}
		if (best === undefined || revision.version > best) {
			best = revision.version;
		}
	}
	return best;
}

/**
 * Leader-side rule application service.
 *
 * The service is the only code that derives rule versions, timestamps, and CSS
 * revisions for management operations. Every write is delegated to
 * {@link RuleStorage.applyMutation}, so all mutations share one writer queue
 * and a failed operation leaves memory, the index, stylesheets, and history
 * unchanged.
 */
export class RuleService {
	readonly #storage: RuleStorage;
	readonly #now: () => number;
	#unsubscribe: (() => void) | undefined;

	constructor(storage: RuleStorage, options: RuleServiceOptions = {}) {
		this.#storage = storage;
		this.#now = options.now ?? (() => Date.now());
		if (options.onCommitted !== undefined) {
			const onCommitted = options.onCommitted;
			this.#unsubscribe = storage.subscribe(async (changes) => {
				for (const rule of changes.changed) {
					await onCommitted(rule);
				}
			});
		}
	}

	/**
	 * Detach the committed-change listener.
	 */
	close(): void {
		this.#unsubscribe?.();
		this.#unsubscribe = undefined;
	}

	/**
	 * List summaries of non-deleted rules, optionally restricted by URL and
	 * including disabled rules only when requested.
	 */
	listRules(query: ListRulesQuery = {}): RuleSummary[] {
		return this.#storage
			.listRules()
			.filter((rule) => rule.deletedAt === undefined)
			.filter((rule) => query.includeDisabled === true || rule.enabled)
			.filter((rule) => query.url === undefined || matchesUrl(rule, query.url))
			.map(createRuleSummary);
	}

	/**
	 * Return one complete rule, including CSS and revision metadata.
	 *
	 * A known tombstone is returned as stored; only a completely unknown ID
	 * fails.
	 */
	getRule(ruleId: string): StyleRule {
		const rule = this.#storage.getRule(ruleId);
		if (rule === undefined) {
			throw notFound(ruleId);
		}
		return rule;
	}

	/**
	 * Resolve one ephemeral preview action without changing rule state.
	 *
	 * The call only reads the committed rule: it stamps the current version as
	 * the preview base version and normalizes supplied CSS. No version,
	 * revision, timestamp, stylesheet, or history file is touched.
	 */
	previewRule(input: PreviewRuleInput): PreviewRuleResolution {
		const rule = this.#storage.getRule(input.id);
		if (rule === undefined) {
			throw notFound(input.id);
		}
		if (rule.deletedAt !== undefined) {
			throw deleted(input.id);
		}

		if (input.clear === true) {
			if (input.css !== undefined) {
				throw new RuleServiceError(
					"invalid_params",
					"preview_rule requires exactly one of css or clear",
				);
			}
			return { id: rule.id, baseVersion: rule.version, entry: null };
		}

		if (input.clear === false || input.css === undefined) {
			throw new RuleServiceError(
				"invalid_params",
				"preview_rule requires exactly one of css or clear",
			);
		}

		return {
			id: rule.id,
			baseVersion: rule.version,
			entry: {
				css: normalizeCssNewlines(input.css),
				baseVersion: rule.version,
			},
		};
	}

	/**
	 * Create or update a rule.
	 *
	 * A missing ID creates a rule with a generated UUID. A supplied unknown ID
	 * also creates a rule, which keeps caller-provided identities stable across
	 * replicas. A tombstoned ID is rejected rather than silently resurrected.
	 */
	async upsertRule(input: UpsertRuleInput): Promise<StyleRule> {
		let committed: StyleRule | undefined;

		const result = await this.#storage.applyMutation((rules) => {
			const now = this.#now();
			const previous = input.id === undefined ? undefined : rules.get(input.id);

			if (previous !== undefined && previous.deletedAt !== undefined) {
				throw deleted(previous.id);
			}

			const css = normalizeCssNewlines(input.css);

			if (previous === undefined) {
				const updatedAt = nextRuleTimestamp(undefined, now);
				const created: StyleRule = {
					id: input.id ?? randomUUID(),
					name: input.name,
					urlPattern: input.urlPattern,
					patternType: input.patternType ?? "urlpattern",
					css,
					enabled: input.enabled ?? true,
					...(input.priority === undefined ? {} : { priority: input.priority }),
					version: 1,
					updatedAt,
					revisions: [createRuleRevision(1, updatedAt)],
				};
				committed = created;
				const next = new Map(rules);
				next.set(created.id, created);
				return next;
			}

			const updatedBase: StyleRule = {
				...previous,
				name: input.name,
				urlPattern: input.urlPattern,
				patternType: input.patternType ?? previous.patternType,
				enabled: input.enabled ?? previous.enabled,
				...(input.priority === undefined
					? previous.priority === undefined
						? {}
						: { priority: previous.priority }
					: { priority: input.priority }),
			};

			const updated =
				css === previous.css
					? {
							...updatedBase,
							version: previous.version + 1,
							updatedAt: nextRuleTimestamp(previous, now),
						}
					: withCssRevision(updatedBase, css, {
							now,
							summary: "Updated CSS",
						});

			committed = updated;
			const next = new Map(rules);
			next.set(updated.id, updated);
			return next;
		});

		if (!result.ok) {
			throw toRuleServiceError(result.error);
		}
		return requireRule(committed);
	}

	/**
	 * Apply ordered, literal CSS patches atomically.
	 *
	 * Any search block that matches zero or multiple times fails the whole
	 * operation with its index; no version, revision, or file changes.
	 */
	async patchRuleCss(input: PatchRuleCssInput): Promise<StyleRule> {
		let committed: StyleRule | undefined;

		const result = await this.#storage.applyMutation((rules) => {
			const previous = targetRule(rules, input.id);
			const patched = applyCssPatch(previous.css, input.patches);
			if (!patched.ok) {
				throw new RuleServiceError(
					"patch_conflict",
					`Patch ${patched.failingIndex} does not match exactly once in rule ${JSON.stringify(previous.id)}`,
					{ failingIndex: patched.failingIndex },
				);
			}

			const updated = withCssRevision(previous, patched.css, {
				now: this.#now(),
				summary: "Patched CSS",
			});
			committed = updated;
			const next = new Map(rules);
			next.set(updated.id, updated);
			return next;
		});

		if (!result.ok) {
			throw toRuleServiceError(result.error);
		}
		return requireRule(committed);
	}

	/**
	 * Set the enabled state without changing CSS or URL matching fields.
	 *
	 * The rule version and timestamp still advance so replicas observe the
	 * activation change; no CSS revision or snapshot is added.
	 */
	async toggleRule(input: ToggleRuleInput): Promise<StyleRule> {
		let committed: StyleRule | undefined;

		const result = await this.#storage.applyMutation((rules) => {
			const previous = targetRule(rules, input.id);
			const updated: StyleRule = {
				...previous,
				enabled: input.enabled,
				version: previous.version + 1,
				updatedAt: nextRuleTimestamp(previous, this.#now()),
			};
			committed = updated;
			const next = new Map(rules);
			next.set(updated.id, updated);
			return next;
		});

		if (!result.ok) {
			throw toRuleServiceError(result.error);
		}
		return requireRule(committed);
	}

	/**
	 * Replace the active CSS with the requested or preceding historical CSS.
	 *
	 * The restoration is saved as a new monotonic version with its own revision
	 * and snapshot; the historical record is never rewritten.
	 */
	async revertRule(input: RevertRuleInput): Promise<StyleRule> {
		let committed: StyleRule | undefined;

		const result = await this.#storage.applyMutation(async (rules) => {
			const previous = targetRule(rules, input.id);

			const targetVersion = input.version ?? precedingRevisionVersion(previous);
			if (targetVersion === undefined) {
				throw new RuleServiceError(
					"no_previous_revision",
					`Rule ${JSON.stringify(previous.id)} has no preceding CSS revision`,
				);
			}

			const known = previous.revisions.some(
				(revision) => revision.version === targetVersion,
			);
			const css = known
				? await this.#storage.readHistorySnapshot(previous.id, targetVersion)
				: undefined;
			if (css === undefined) {
				throw new RuleServiceError(
					"revision_not_found",
					`Rule ${JSON.stringify(previous.id)} has no CSS revision ${targetVersion}`,
					{ version: targetVersion },
				);
			}

			const restored = withCssRevision(previous, css, {
				now: this.#now(),
				summary: `Reverted to version ${targetVersion}`,
			});
			committed = restored;
			const next = new Map(rules);
			next.set(restored.id, restored);
			return next;
		});

		if (!result.ok) {
			throw toRuleServiceError(result.error);
		}
		return requireRule(committed);
	}

	/**
	 * Mark a rule deleted and let storage remove its active stylesheet.
	 *
	 * The tombstone keeps its revision history for synchronization. Deleting an
	 * already tombstoned ID succeeds without a new version or record change.
	 */
	async deleteRule(input: DeleteRuleInput): Promise<StyleRule> {
		let committed: StyleRule | undefined;

		const result = await this.#storage.applyMutation((rules) => {
			const previous = rules.get(input.id);
			if (previous === undefined) {
				throw notFound(input.id);
			}
			if (previous.deletedAt !== undefined) {
				committed = previous;
				return rules;
			}

			const updatedAt = nextRuleTimestamp(previous, this.#now());
			const tombstone: StyleRule = {
				...previous,
				version: previous.version + 1,
				updatedAt,
				deletedAt: updatedAt,
			};
			committed = tombstone;
			const next = new Map(rules);
			next.set(tombstone.id, tombstone);
			return next;
		});

		if (!result.ok) {
			throw toRuleServiceError(result.error);
		}
		return requireRule(committed);
	}

	/**
	 * Commit a genuine external stylesheet edit as a new CSS version.
	 *
	 * The watcher calls this after comparing file content with the committed
	 * rule. Missing, tombstoned, identical, or empty content is ignored, so a
	 * redundant or mid-rewrite event can never create a revision.
	 */
	async applyExternalEdit(
		ruleId: string,
		css: string,
	): Promise<StyleRule | undefined> {
		let committed: StyleRule | undefined;

		const result = await this.#storage.applyMutation((rules) => {
			const previous = rules.get(ruleId);
			if (previous === undefined || previous.deletedAt !== undefined) {
				return rules;
			}

			const normalized = normalizeCssNewlines(css);
			if (normalized === "" || normalized === previous.css) {
				return rules;
			}

			const updated = withCssRevision(previous, normalized, {
				now: this.#now(),
				summary: "External stylesheet edit",
			});
			committed = updated;
			const next = new Map(rules);
			next.set(updated.id, updated);
			return next;
		});

		if (!result.ok) {
			throw toRuleServiceError(result.error);
		}
		return committed;
	}
}
