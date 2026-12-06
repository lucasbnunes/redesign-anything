/**
 * `chrome.storage.local` adapter for the rule replica.
 *
 * Extension storage stays authoritative for the content script. The adapters
 * read and write only the `rules` and `cssPreviews` keys, so `pausedOrigins`
 * and every other key keep their current value.
 */
import {
	type CssPreviewEntry,
	CssPreviewEntrySchema,
	type CssPreviewsRecord,
	CssPreviewsRecordSchema,
	type StyleRule,
	StyleRuleSchema,
} from "@redesign-anything/shared";
import type { ChromeLike } from "./types";

/** The extension-storage key that holds every stored rule. */
export const RULES_STORAGE_KEY = "rules";

/** The extension-storage key that holds ephemeral CSS previews. */
export const CSS_PREVIEWS_STORAGE_KEY = "cssPreviews";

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

/**
 * Parse the stored preview record, treating any corrupt value as empty.
 *
 * One malformed entry must not block a valid preview for another rule, so the
 * background handler replaces the record with a validated copy before writing.
 */
export function parseStoredPreviews(value: unknown): CssPreviewsRecord {
	const parsed = CssPreviewsRecordSchema.safeParse(value);
	return parsed.success ? parsed.data : {};
}

/**
 * Write or remove one `cssPreviews` entry for the background sync controller.
 *
 * Every turn reads the current record and writes only that key, so unrelated
 * previews and every other storage key keep their value. Turns are serialized
 * so a clear that follows a set cannot be overwritten by the set's stale read.
 */
export class PreviewStorageAdapter {
	readonly #chrome: ChromeLike;
	#turn: Promise<void> = Promise.resolve();

	constructor(chrome: ChromeLike) {
		this.#chrome = chrome;
	}

	/**
	 * Set or clear the preview for one rule.
	 *
	 * A null entry removes the rule's preview; clearing an absent preview is a
	 * no-op that writes nothing. The entry is validated before any storage
	 * read, so a malformed value never reaches storage.
	 */
	async write(ruleId: string, entry: CssPreviewEntry | null): Promise<void> {
		const validated =
			entry === null ? null : CssPreviewEntrySchema.parse(entry);

		const turn = this.#turn.then(async () => {
			const stored = await this.#chrome.storage.local.get([
				CSS_PREVIEWS_STORAGE_KEY,
			]);
			const next: CssPreviewsRecord = {
				...parseStoredPreviews(stored[CSS_PREVIEWS_STORAGE_KEY]),
			};

			if (validated === null) {
				if (!(ruleId in next)) {
					return;
				}
				delete next[ruleId];
			} else {
				next[ruleId] = validated;
			}

			await this.#chrome.storage.local.set({
				[CSS_PREVIEWS_STORAGE_KEY]: next,
			});
		});
		// A failed turn must not block the next one; the caller still sees it.
		this.#turn = turn.catch(() => undefined);
		return turn;
	}
}
