/**
 * Generation-protected state controller for the Side Panel rule manager.
 *
 * The controller owns one snapshot of the active tab and the three relevant
 * storage keys. Every refresh opens a generation, and only the newest
 * generation may commit, so a slow read for a previous tab can never replace a
 * newer activation or navigation context. Grouping and active-tab highlighting
 * are derived here, which keeps them testable without rendering and leaves the
 * component a pure projection of the snapshot.
 */
import {
	type CssPreviewsRecord,
	compareCascadeOrder,
	matchesUrl,
	type PatternType,
	type StyleRule,
} from "@redesign-anything/shared";
import type {
	SidePanelChromeAdapter,
	SidePanelChromeSnapshot,
	SidePanelTabContext,
} from "./chrome-adapter";

/** The longest error text the panel renders. */
export const MAX_SIDE_PANEL_ERROR_LENGTH = 500;

/** One list group: either a single-host domain or one raw pattern. */
export interface SidePanelRuleGroup {
	/** Stable group identity, unique across domain and pattern groups. */
	key: string;
	/** The heading text: a hostname or the raw URL pattern. */
	label: string;
	/** The hostname when the patterns in this group share one host. */
	domain: string | null;
	/** Every non-deleted rule in this group, in cascade order. */
	rules: readonly StyleRule[];
}

/** One observable Side Panel state. */
export type SidePanelState =
	| { status: "loading" }
	| { status: "error"; message: string }
	| {
			status: "ready";
			tab: SidePanelTabContext;
			rules: readonly StyleRule[];
			groups: readonly SidePanelRuleGroup[];
			/** IDs of rules whose pattern matches the active tab URL. */
			highlightedRuleIds: readonly string[];
			pausedOrigins: readonly string[];
			cssPreviews: CssPreviewsRecord;
	  };

/** A bound on any displayed error text. */
export function boundSidePanelMessage(message: string): string {
	const normalized = message.trim();
	if (normalized.length <= MAX_SIDE_PANEL_ERROR_LENGTH) {
		return normalized;
	}
	return `${normalized.slice(0, MAX_SIDE_PANEL_ERROR_LENGTH - 1)}…`;
}

/**
 * Pattern types that name a concrete URL.
 *
 * A `regex` pattern is deliberately absent: it is a search expression, not a
 * URL, so its group label stays the raw pattern.
 */
const URL_SHAPED_PATTERN_TYPES: ReadonlySet<PatternType> = new Set([
	"urlpattern",
	"prefix",
	"exact",
	"glob",
]);

/**
 * Derive the single host a pattern targets, or `null`.
 *
 * A pattern that parses as an HTTP(S) URL with one concrete host groups by
 * hostname. Wildcard and variable hosts (a glob `*` or a URLPattern variable)
 * target several hosts, so they fall back to a pattern group. Ports, paths,
 * queries, and fragments are ignored because the label is a domain.
 */
export function deriveRuleDomain(
	rule: Pick<StyleRule, "urlPattern" | "patternType">,
): string | null {
	if (!URL_SHAPED_PATTERN_TYPES.has(rule.patternType)) {
		return null;
	}

	let parsed: URL;
	try {
		parsed = new URL(rule.urlPattern);
	} catch {
		return null;
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return null;
	}

	const hostname = parsed.hostname;
	if (hostname === "") {
		return null;
	}
	// `*` is a glob wildcard and `:` introduces a URLPattern variable. An
	// IPv6 literal also contains `:`, but a bracketed host is rare enough
	// that grouping it by pattern is the safer choice.
	if (hostname.includes("*") || hostname.includes(":")) {
		return null;
	}

	return hostname;
}

/** Compare two strings by UTF-16 code unit, independent of locale. */
function compareCodeUnits(a: string, b: string): number {
	if (a < b) {
		return -1;
	}
	if (a > b) {
		return 1;
	}
	return 0;
}

function groupIdentity(rule: StyleRule): {
	key: string;
	label: string;
	domain: string | null;
} {
	const domain = deriveRuleDomain(rule);
	if (domain !== null) {
		return { key: `domain:${domain}`, label: domain, domain };
	}
	return {
		key: `pattern:${rule.urlPattern}`,
		label: rule.urlPattern,
		domain: null,
	};
}

/**
 * Group every non-deleted rule by its single host or raw pattern.
 *
 * Disabled rules stay listed because their switches must remain reachable;
 * tombstones are excluded because they no longer exist for the user. Groups
 * and their rules are sorted deterministically so repeated storage reads
 * produce an identical render.
 */
export function groupRules(
	rules: readonly StyleRule[],
): readonly SidePanelRuleGroup[] {
	type MutableGroup = Omit<SidePanelRuleGroup, "rules"> & {
		rules: StyleRule[];
	};
	const groups = new Map<string, MutableGroup>();

	for (const rule of rules) {
		if (rule.deletedAt !== undefined) {
			continue;
		}

		const identity = groupIdentity(rule);
		const existing = groups.get(identity.key);
		if (existing === undefined) {
			groups.set(identity.key, { ...identity, rules: [rule] });
			continue;
		}
		existing.rules.push(rule);
	}

	return [...groups.values()]
		.map((group) => ({
			...group,
			rules: group.rules.sort(compareCascadeOrder),
		}))
		.sort(
			(a, b) =>
				compareCodeUnits(a.label, b.label) || compareCodeUnits(a.key, b.key),
		);
}

/**
 * Select the non-deleted rules whose pattern matches the active tab URL.
 *
 * Disabled rules are included: the page view lists what targets this page, and
 * the switch is what tells the user whether it is applied. An unavailable tab
 * context selects nothing. Cascade order keeps the result deterministic, so the
 * page list and the highlight can never disagree.
 */
export function selectPageRules(
	rules: readonly StyleRule[],
	tab: SidePanelTabContext,
): StyleRule[] {
	if (tab.kind !== "eligible") {
		return [];
	}

	return [...rules]
		.filter(
			(rule) => rule.deletedAt === undefined && matchesUrl(rule, tab.tab.url),
		)
		.sort(compareCascadeOrder);
}

/**
 * Select the IDs of rules whose pattern matches the active tab URL.
 *
 * This is the page-rule selector mapped to IDs, so the highlight shows exactly
 * the rules the This page view lists.
 */
export function selectHighlightedRuleIds(
	rules: readonly StyleRule[],
	tab: SidePanelTabContext,
): string[] {
	return selectPageRules(rules, tab).map((rule) => rule.id);
}

/** Construction options for {@link SidePanelStateController}. */
export interface SidePanelStateControllerOptions {
	adapter: Pick<SidePanelChromeAdapter, "read" | "subscribe">;
}

/**
 * Own the Side Panel's authoritative snapshot.
 *
 * `start()` performs the first read and registers the browser subscriptions.
 * `refresh()` is public so an action response can pull the committed state
 * instead of an optimistic copy.
 */
export class SidePanelStateController {
	readonly #adapter: Pick<SidePanelChromeAdapter, "read" | "subscribe">;
	readonly #listeners = new Set<() => void>();

	#state: SidePanelState = { status: "loading" };
	#generation = 0;
	#unsubscribe: (() => void) | null = null;
	#started = false;

	constructor(options: SidePanelStateControllerOptions) {
		this.#adapter = options.adapter;
	}

	/** The current snapshot; the reference changes only on commit. */
	readonly getSnapshot = (): SidePanelState => this.#state;

	/** Subscribe to snapshot commits. */
	readonly subscribe = (listener: () => void): (() => void) => {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	};

	/** Start the browser subscriptions and the first read. */
	start(): void {
		if (this.#started) {
			return;
		}
		this.#started = true;
		this.#unsubscribe = this.#adapter.subscribe(() => {
			void this.refresh();
		});
		void this.refresh();
	}

	/**
	 * Read one new snapshot.
	 *
	 * The read is generation protected and never rejects: a failure becomes a
	 * bounded error state, and a stale result is discarded without side
	 * effects.
	 */
	async refresh(): Promise<void> {
		if (!this.#started) {
			return;
		}

		const generation = ++this.#generation;
		let snapshot: SidePanelChromeSnapshot;
		try {
			snapshot = await this.#adapter.read();
		} catch (error) {
			if (!this.#isCurrent(generation)) {
				return;
			}
			this.#commit({
				status: "error",
				message: boundSidePanelMessage(
					`The extension could not read the rule list: ${String(error)}`,
				),
			});
			return;
		}

		if (!this.#isCurrent(generation)) {
			return;
		}
		this.#commit({
			status: "ready",
			tab: snapshot.tab,
			rules: snapshot.rules,
			groups: groupRules(snapshot.rules),
			highlightedRuleIds: selectHighlightedRuleIds(
				snapshot.rules,
				snapshot.tab,
			),
			pausedOrigins: snapshot.pausedOrigins,
			cssPreviews: snapshot.cssPreviews,
		});
	}

	/** Remove every browser subscription and invalidate pending reads. */
	dispose(): void {
		this.#started = false;
		this.#generation += 1;
		this.#unsubscribe?.();
		this.#unsubscribe = null;
		this.#listeners.clear();
	}

	#isCurrent(generation: number): boolean {
		return this.#started && generation === this.#generation;
	}

	#commit(state: SidePanelState): void {
		this.#state = state;
		for (const listener of [...this.#listeners]) {
			listener();
		}
	}
}
