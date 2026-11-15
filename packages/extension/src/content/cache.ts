import {
	type StyleRule,
	StyleRuleSchema,
	selectActiveRules,
} from "@redesign-anything/shared";

/**
 * The single web-storage key that holds the synchronous startup cache.
 *
 * The cache is scoped to one origin because `window.localStorage` is
 * origin-scoped. Its `origin` field is a second guard against stale or copied
 * payloads.
 */
export const CACHE_STORAGE_KEY = "__redesign_anything_cache__";

/** The only cache payload version this module accepts. */
export const CACHE_VERSION = 1;

/**
 * The version 1 cache payload.
 *
 * `rules` holds only active rules that matched `url` at the latest
 * reconciliation. The matching and cascade sort run again during restoration,
 * so a stale route can never apply rules that do not match the current URL.
 */
export interface StyleCacheV1 {
	cacheVersion: 1;
	origin: string;
	url: string;
	paused: boolean;
	rules: StyleRule[];
}

/** The storage methods the adapter needs. */
export type CacheStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * The origin, URL, and storage used by the adapter.
 *
 * Each field is optional at the call site. Omitted fields resolve to the
 * current `window`, which keeps normal content-script calls short while tests
 * can supply a controlled origin, URL, or failing storage.
 */
export interface CacheScope {
	storage: CacheStorage;
	origin: string;
	url: string;
}

/**
 * Why a cache read produced no usable payload.
 *
 * - `ok`: the payload is valid and belongs to the current origin.
 * - `empty`: no cache entry exists.
 * - `invalid`: the JSON, envelope, or at least one rule failed validation.
 * - `other-origin`: the payload is valid but belongs to a different origin.
 * - `unavailable`: reading storage raised an error.
 */
export type CacheReadStatus =
	| "ok"
	| "empty"
	| "invalid"
	| "other-origin"
	| "unavailable";

/** The result of a guarded cache read. `cache` is set only for `ok`. */
export interface CacheReadResult {
	status: CacheReadStatus;
	cache: StyleCacheV1 | null;
}

/** The rules and pause state that apply to one URL. */
export interface CachedRuleSelection {
	paused: boolean;
	rules: StyleRule[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate a decoded cache value with all-or-nothing semantics.
 *
 * The envelope must declare version 1 and all required fields. Every rule is
 * checked with the shared {@link StyleRuleSchema}; if any rule fails, the whole
 * payload is rejected so a partial cache can never produce a guessed cascade.
 *
 * @returns the validated payload, or `null` when any part is invalid.
 */
export function parseStyleCacheV1(value: unknown): StyleCacheV1 | null {
	if (!isRecord(value)) {
		return null;
	}

	if (value.cacheVersion !== CACHE_VERSION) {
		return null;
	}

	if (typeof value.origin !== "string" || value.origin.length === 0) {
		return null;
	}

	if (typeof value.url !== "string" || value.url.length === 0) {
		return null;
	}

	if (typeof value.paused !== "boolean") {
		return null;
	}

	if (!Array.isArray(value.rules)) {
		return null;
	}

	const rules: StyleRule[] = [];
	for (const rule of value.rules) {
		const parsed = StyleRuleSchema.safeParse(rule);
		if (!parsed.success) {
			return null;
		}
		rules.push(parsed.data);
	}

	return {
		cacheVersion: CACHE_VERSION,
		origin: value.origin,
		url: value.url,
		paused: value.paused,
		rules,
	};
}

function parseJson(raw: string): unknown {
	try {
		return JSON.parse(raw);
	} catch {
		return undefined;
	}
}

function resolveScope(scope: Partial<CacheScope>): CacheScope {
	return {
		storage: scope.storage ?? window.localStorage,
		origin: scope.origin ?? window.location.origin,
		url: scope.url ?? window.location.href,
	};
}

/**
 * Read and validate the same-origin startup cache.
 *
 * Every storage access is guarded: a blocked, absent, or throwing
 * `window.localStorage` yields `unavailable` instead of an exception. A wrong
 * origin, malformed JSON, wrong envelope, or invalid rule yields no cache.
 */
export function readStyleCache(
	scope: Partial<CacheScope> = {},
): CacheReadResult {
	try {
		const { storage, origin } = resolveScope(scope);
		const raw = storage.getItem(CACHE_STORAGE_KEY);

		if (raw === null) {
			return { status: "empty", cache: null };
		}

		const cache = parseStyleCacheV1(parseJson(raw));
		if (cache === null) {
			return { status: "invalid", cache: null };
		}

		if (cache.origin !== origin) {
			return { status: "other-origin", cache: null };
		}

		return { status: "ok", cache };
	} catch {
		return { status: "unavailable", cache: null };
	}
}

/**
 * Replace the startup cache with the current state.
 *
 * Only active rules that match the scope URL are stored, so page scripts
 * cannot read unrelated origin rules from web storage. The payload records the
 * current pause state, origin, and URL.
 *
 * @returns `true` when the write succeeded; `false` when storage is
 * unavailable or the write quota is exhausted. This function never throws.
 */
export function writeStyleCache(
	rules: readonly StyleRule[],
	paused: boolean,
	scope: Partial<CacheScope> = {},
): boolean {
	try {
		const { storage, origin, url } = resolveScope(scope);
		const payload: StyleCacheV1 = {
			cacheVersion: CACHE_VERSION,
			origin,
			url,
			paused,
			rules: selectActiveRules(rules, url),
		};

		storage.setItem(CACHE_STORAGE_KEY, JSON.stringify(payload));
		return true;
	} catch {
		return false;
	}
}

/**
 * Remove the startup cache.
 *
 * @returns `true` when the entry was removed; `false` when storage is
 * unavailable. This function never throws.
 */
export function clearStyleCache(scope: Partial<CacheScope> = {}): boolean {
	try {
		const { storage } = resolveScope(scope);
		storage.removeItem(CACHE_STORAGE_KEY);
		return true;
	} catch {
		return false;
	}
}

/**
 * Select the cached rules that apply to `url`.
 *
 * Cached rules are filtered and sorted again with the shared matcher and
 * cascade comparator because a document can load at a different URL than the
 * one stored in the cache. A paused cache restores no styles.
 */
export function selectCachedRules(
	cache: StyleCacheV1 | null,
	url: string,
): CachedRuleSelection {
	if (cache === null) {
		return { paused: false, rules: [] };
	}

	if (cache.paused) {
		return { paused: true, rules: [] };
	}

	return { paused: false, rules: selectActiveRules(cache.rules, url) };
}
