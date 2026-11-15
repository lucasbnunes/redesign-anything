import type { StyleRule } from "./schemas.js";

/**
 * The handshake summary both peers exchange for every known rule.
 *
 * Summaries carry only conflict metadata; complete records move separately.
 */
export interface RuleSummary {
	id: string;
	updatedAt: number;
	version: number;
	deletedAt?: number | undefined;
}

/**
 * The conflict-relevant metadata shared by rules and rule summaries.
 */
export interface RuleMetadata {
	updatedAt: number;
	version: number;
	deletedAt?: number | undefined;
}

/**
 * A rule collection accepted by the reconciliation helpers.
 *
 * Both the in-memory `Map` used by the server and the plain objects held in
 * extension storage are supported.
 */
export type RuleCollection =
	| ReadonlyMap<string, StyleRule>
	| Readonly<Record<string, StyleRule>>;

/**
 * Create the handshake summary for a rule without modifying it.
 *
 * The optional `deletedAt` key is omitted for active rules so serialized
 * summaries stay minimal.
 */
export function createRuleSummary(rule: StyleRule): RuleSummary {
	const summary: RuleSummary = {
		id: rule.id,
		updatedAt: rule.updatedAt,
		version: rule.version,
	};
	if (rule.deletedAt !== undefined) {
		summary.deletedAt = rule.deletedAt;
	}
	return summary;
}

/**
 * Compare two strings by UTF-16 code unit, independent of the runtime locale.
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
 * Compare two records' conflict metadata.
 *
 * Returns a positive number when `a` wins, a negative number when `b` wins,
 * and zero when the metadata is indistinguishable. Precedence is:
 *
 * 1. higher `updatedAt`;
 * 2. higher `version`;
 * 3. a tombstone (`deletedAt` present) over an active record;
 * 4. higher `deletedAt` between two tombstones.
 */
export function compareRuleMetadata(a: RuleMetadata, b: RuleMetadata): number {
	const timeComparison = compareNumbers(a.updatedAt, b.updatedAt);
	if (timeComparison !== 0) {
		return timeComparison;
	}

	const versionComparison = compareNumbers(a.version, b.version);
	if (versionComparison !== 0) {
		return versionComparison;
	}

	const aDeleted = a.deletedAt !== undefined;
	const bDeleted = b.deletedAt !== undefined;
	if (aDeleted !== bDeleted) {
		return aDeleted ? 1 : -1;
	}

	if (aDeleted && bDeleted) {
		return compareNumbers(a.deletedAt ?? 0, b.deletedAt ?? 0);
	}

	return 0;
}

/**
 * Recursively copy a JSON-compatible value with object keys sorted.
 *
 * `undefined` properties are omitted, matching `JSON.stringify` behavior, so
 * equivalent records with absent optional fields encode identically.
 */
function canonicalize(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(canonicalize);
	}
	if (value !== null && typeof value === "object") {
		const source = value as Record<string, unknown>;
		const result: Record<string, unknown> = {};
		for (const key of Object.keys(source).sort(compareCodeUnits)) {
			const entry = source[key];
			if (entry !== undefined) {
				result[key] = canonicalize(entry);
			}
		}
		return result;
	}
	return value;
}

/**
 * Return the deterministic canonical encoding of a complete rule.
 *
 * Sorted keys make the encoding independent of property insertion order, so
 * two peers with identical content always produce the same string.
 */
export function canonicalRuleEncoding(rule: StyleRule): string {
	return JSON.stringify(canonicalize(rule));
}

/**
 * Compare two complete rules for conflict resolution.
 *
 * Applies {@link compareRuleMetadata} first. When metadata is equal, the rule
 * with the lexicographically greater {@link canonicalRuleEncoding} wins. The
 * tie-break is symmetric: both replicas independently choose the same winner,
 * and identical content compares as equal.
 */
export function compareRules(a: StyleRule, b: StyleRule): number {
	const metadataComparison = compareRuleMetadata(a, b);
	if (metadataComparison !== 0) {
		return metadataComparison;
	}

	const aEncoding = canonicalRuleEncoding(a);
	const bEncoding = canonicalRuleEncoding(b);
	return compareCodeUnits(aEncoding, bEncoding);
}

/**
 * Compare a complete rule with a peer's handshake summary.
 *
 * Returns a positive number when the local rule wins, a negative number when
 * the summary wins, and zero when the metadata matches. Equal metadata cannot
 * reveal divergent content; complete-record comparison finalizes that case.
 */
export function compareRuleToSummary(
	rule: StyleRule,
	summary: RuleSummary,
): number {
	return compareRuleMetadata(rule, summary);
}

/**
 * Select the winning record for one rule ID.
 *
 * Accepts a missing record on either side: the present record wins unchanged.
 * When both are present, {@link compareRules} decides. The returned object is
 * one of the inputs, so its version, timestamps, and revisions are preserved
 * exactly.
 */
export function selectRuleWinner(
	local: StyleRule | undefined,
	remote: StyleRule | undefined,
): StyleRule | undefined {
	if (local === undefined) {
		return remote;
	}
	if (remote === undefined) {
		return local;
	}
	return compareRules(local, remote) >= 0 ? local : remote;
}

/**
 * Normalize a rule collection to a read-only keyed map.
 */
function toRuleMap(rules: RuleCollection): ReadonlyMap<string, StyleRule> {
	return rules instanceof Map
		? (rules as ReadonlyMap<string, StyleRule>)
		: new Map(Object.entries(rules));
}

/**
 * The full-record merge plan for one replica.
 */
export interface RuleMerge {
	/** Complete remote records this replica must persist. */
	toStore: StyleRule[];
	/** IDs of local winning records the peer must persist. */
	toSend: string[];
	/** IDs where both replicas hold the same winning encoding. */
	inSync: string[];
}

/**
 * Reconcile two replicas that hold complete rule records.
 *
 * Every ID is compared with {@link compareRules}. Remote winners (including
 * records missing locally) are returned in `toStore`; local winners
 * (including records missing remotely) are returned by ID in `toSend`.
 * Records are never merged field-by-field and no metadata is incremented, so
 * the winning record's version, timestamps, and revisions are preserved.
 *
 * IDs are returned in a stable code-unit order to keep plans deterministic.
 */
export function reconcileRules(
	local: RuleCollection,
	remote: RuleCollection,
): RuleMerge {
	const localRules = toRuleMap(local);
	const remoteRules = toRuleMap(remote);
	const ids = new Set([...localRules.keys(), ...remoteRules.keys()]);
	const toStore: StyleRule[] = [];
	const toSend: string[] = [];
	const inSync: string[] = [];

	for (const id of [...ids].sort(compareCodeUnits)) {
		const localRule = localRules.get(id);
		const remoteRule = remoteRules.get(id);

		if (remoteRule === undefined) {
			if (localRule !== undefined) {
				toSend.push(id);
			}
			continue;
		}

		if (localRule === undefined) {
			toStore.push(remoteRule);
			continue;
		}

		const comparison = compareRules(localRule, remoteRule);
		if (comparison > 0) {
			toSend.push(id);
		} else if (comparison < 0) {
			toStore.push(remoteRule);
		} else {
			inSync.push(id);
		}
	}

	return { toStore, toSend, inSync };
}

/**
 * The handshake transfer plan based on peer summaries.
 */
export interface SummaryReconciliation {
	/** IDs whose complete records this replica must request from the peer. */
	toRequest: string[];
	/** IDs of local winning records the peer must request. */
	toSend: string[];
	/** IDs with indistinguishable conflict metadata. */
	inSync: string[];
}

/**
 * Plan the record transfers for a handshake that exchanged summaries.
 *
 * A remote summary wins when this replica has no matching record or the
 * summary has newer conflict metadata, so the full record must be requested.
 * A local record wins when the peer has no summary or local metadata is newer,
 * so the peer is asked to request it. Equal metadata is reported as `inSync`;
 * divergent content with identical metadata still converges because a later
 * full-record {@link compareRules} applies the canonical tie-break whenever a
 * record is transferred.
 */
export function reconcileRuleSummaries(
	local: RuleCollection,
	remoteSummaries: readonly RuleSummary[],
): SummaryReconciliation {
	const localRules = toRuleMap(local);
	const summaries = new Map<string, RuleSummary>();
	for (const summary of remoteSummaries) {
		summaries.set(summary.id, summary);
	}

	const ids = new Set([...localRules.keys(), ...summaries.keys()]);
	const toRequest: string[] = [];
	const toSend: string[] = [];
	const inSync: string[] = [];

	for (const id of [...ids].sort(compareCodeUnits)) {
		const localRule = localRules.get(id);
		const summary = summaries.get(id);

		if (summary === undefined) {
			if (localRule !== undefined) {
				toSend.push(id);
			}
			continue;
		}

		if (localRule === undefined) {
			toRequest.push(id);
			continue;
		}

		const comparison = compareRuleToSummary(localRule, summary);
		if (comparison < 0) {
			toRequest.push(id);
		} else if (comparison > 0) {
			toSend.push(id);
		} else {
			inSync.push(id);
		}
	}

	return { toRequest, toSend, inSync };
}
