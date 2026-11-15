/**
 * `chrome.storage.local` adapter for the rule replica.
 *
 * Extension storage stays authoritative for the content script. The adapter
 * only reads and writes the `rules` key, so `pausedOrigins` and every other
 * key keep their current value.
 */
import { type StyleRule, StyleRuleSchema } from "@redesign-anything/shared";
import type { ChromeLike } from "./types";

/** The extension-storage key that holds every stored rule. */
export const RULES_STORAGE_KEY = "rules";

/**
 * Parse stored records individually with the shared rule schema.
 *
 * A corrupt record must not disable unrelated valid rules, so invalid entries
 * are skipped instead of rejecting the whole array.
 */
export function parseRuleRecords(value: unknown): StyleRule[] {
	if (!Array.isArray(value)) {
		return [];
	}

	const rules: StyleRule[] = [];
	for (const candidate of value) {
		const parsed = StyleRuleSchema.safeParse(candidate);
		if (parsed.success) {
			rules.push(parsed.data);
		}
	}

	return rules;
}

/** Keyed records in their original storage order. */
export function rulesToMap(
	rules: readonly StyleRule[],
): Map<string, StyleRule> {
	const map = new Map<string, StyleRule>();
	for (const rule of rules) {
		map.set(rule.id, rule);
	}
	return map;
}

/** The read/write rule replica surface used by the sync controller. */
export class RulesStorageAdapter {
	readonly #chrome: ChromeLike;

	constructor(chrome: ChromeLike) {
		this.#chrome = chrome;
	}

	/**
	 * Read every valid rule in storage order.
	 *
	 * Invalid records are dropped from the returned map; they are never sent
	 * to a peer and never injected.
	 */
	async read(): Promise<Map<string, StyleRule>> {
		const stored = await this.#chrome.storage.local.get([RULES_STORAGE_KEY]);
		return rulesToMap(parseRuleRecords(stored[RULES_STORAGE_KEY]));
	}

	/**
	 * Replace the `rules` key with complete, validated records.
	 *
	 * The write is all-or-nothing: one invalid record throws before anything
	 * reaches storage. Other storage keys are left untouched.
	 *
	 * @returns the exact validated records written, in order.
	 */
	async write(rules: Iterable<StyleRule>): Promise<StyleRule[]> {
		const validated: StyleRule[] = [];
		for (const rule of rules) {
			validated.push(StyleRuleSchema.parse(rule));
		}

		await this.#chrome.storage.local.set({
			[RULES_STORAGE_KEY]: validated,
		});
		return validated;
	}
}
