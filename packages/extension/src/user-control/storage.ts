/**
 * `chrome.storage.local` adapter for background user-control mutations.
 *
 * The adapter reads the two keys user controls own and writes exactly one
 * key per mutation. Reading returns every valid stored rule in storage order
 * plus the pause list, so the controller always acts on the latest records
 * instead of a caller snapshot.
 */
import { type StyleRule, StyleRuleSchema } from "@redesign-anything/shared";
import { parseRuleRecords, RULES_STORAGE_KEY } from "../background/storage";
import type { StorageAreaLike } from "../background/types";

/** The extension-storage key that holds paused origins. */
export const PAUSED_ORIGINS_STORAGE_KEY = "pausedOrigins";

/** The current user-control state of extension storage. */
export interface UserControlState {
	rules: StyleRule[];
	pausedOrigins: string[];
}

/** The read/write surface the user-control controller depends on. */
export interface UserControlStorage {
	/** Read the latest stored rules and pause list. */
	read(): Promise<UserControlState>;
	/** Replace only the pause list. */
	writePausedOrigins(origins: readonly string[]): Promise<void>;
	/** Replace only the rules array. */
	writeRules(rules: readonly StyleRule[]): Promise<void>;
}

/**
 * Validate the stored pause list, keeping only string entries.
 *
 * Entries are preserved verbatim: a pause list written by an older build may
 * hold values this build would not accept as new origins, and a mutation
 * must not silently drop them.
 */
export function parsePausedOrigins(value: unknown): string[] {
	if (!Array.isArray(value)) {
		return [];
	}

	return value.filter((origin): origin is string => typeof origin === "string");
}

/** The injected Chrome surface the adapter needs. */
export interface UserControlChromeLike {
	storage: {
		local: StorageAreaLike;
	};
}

/** Extension-storage implementation of {@link UserControlStorage}. */
export class ChromeUserControlStorage implements UserControlStorage {
	readonly #chrome: UserControlChromeLike;

	constructor(chrome: UserControlChromeLike) {
		this.#chrome = chrome;
	}

	async read(): Promise<UserControlState> {
		const stored = await this.#chrome.storage.local.get([
			RULES_STORAGE_KEY,
			PAUSED_ORIGINS_STORAGE_KEY,
		]);

		return {
			rules: parseRuleRecords(stored[RULES_STORAGE_KEY]),
			pausedOrigins: parsePausedOrigins(stored[PAUSED_ORIGINS_STORAGE_KEY]),
		};
	}

	async writePausedOrigins(origins: readonly string[]): Promise<void> {
		await this.#chrome.storage.local.set({
			[PAUSED_ORIGINS_STORAGE_KEY]: [...origins],
		});
	}

	/**
	 * Write complete, validated records to the rules key.
	 *
	 * The write is all-or-nothing: one invalid record throws before anything
	 * reaches storage, and every other storage key keeps its value.
	 */
	async writeRules(rules: readonly StyleRule[]): Promise<void> {
		const validated = rules.map((rule) => StyleRuleSchema.parse(rule));
		await this.#chrome.storage.local.set({
			[RULES_STORAGE_KEY]: validated,
		});
	}
}

/** Create the extension-storage adapter. */
export function createChromeUserControlStorage(
	chrome: UserControlChromeLike,
): ChromeUserControlStorage {
	return new ChromeUserControlStorage(chrome);
}
