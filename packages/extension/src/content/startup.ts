import type { StyleRule } from "@redesign-anything/shared";
import { StyleRuleSchema, selectActiveRules } from "@redesign-anything/shared";
import {
	type CacheScope,
	type CacheStorage,
	readStyleCache,
	selectCachedRules,
	writeStyleCache,
} from "./cache";
import { StyleInjector } from "./injector";

/** The extension-storage key that holds every stored rule. */
export const RULES_STORAGE_KEY = "rules";

/** The extension-storage key that holds paused origins. */
export const PAUSED_ORIGINS_STORAGE_KEY = "pausedOrigins";

/** A single `chrome.storage.onChanged` record. */
export interface StorageChange {
	newValue?: unknown;
	oldValue?: unknown;
}

/** Listener shape for `chrome.storage.onChanged`. */
export type StorageChangedListener = (
	changes: Record<string, StorageChange>,
	areaName: string,
) => void;

/**
 * The minimal `chrome.storage` surface the content startup needs.
 *
 * Declaring it structurally keeps tests independent of the full Chrome
 * namespace while the default path uses the real extension API.
 */
export interface ChromeStorageLike {
	local: {
		get(keys: readonly string[]): Promise<Record<string, unknown>>;
	};
	onChanged?: {
		addListener(listener: StorageChangedListener): void;
		removeListener?(listener: StorageChangedListener): void;
	};
}

/** The current document URL and origin. */
export interface ContentLocation {
	href: string;
	origin: string;
}

/** Injectable dependencies for {@link startContentScript}. */
export interface ContentScriptOptions {
	document?: Document;
	getLocation?: () => ContentLocation;
	localStorage?: CacheStorage;
	chrome?: ChromeStorageLike;
	MutationObserver?: typeof MutationObserver;
	eventTarget?: EventTarget;
}

/** The running content-script controller. */
export interface ContentScriptHandle {
	/** The state owner shared by every convergence path. */
	injector: StyleInjector;
	/** Run an authoritative reconciliation from extension storage. */
	reconcile(): Promise<void>;
	/** Remove every listener and observer that startup registered. */
	dispose(): void;
}

function currentLocation(): ContentLocation {
	return {
		href: window.location.href,
		origin: window.location.origin,
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function chromeStorageFromGlobal(): ChromeStorageLike | undefined {
	const candidate = (
		globalThis as {
			chrome?: { storage?: ChromeStorageLike };
		}
	).chrome?.storage;

	return candidate;
}

/**
 * Resolve the origin storage without letting a blocked `localStorage` getter
 * abort startup. The cache adapter guards its own accesses as well.
 */
function resolveCacheStorage(
	explicit: CacheStorage | undefined,
): CacheStorage | undefined {
	if (explicit !== undefined) {
		return explicit;
	}

	try {
		return window.localStorage;
	} catch {
		return undefined;
	}
}

/**
 * Build a cache scope that omits `storage` when the origin storage could not
 * be resolved. The adapter then retries the default access inside its own
 * guard, so a failure degrades to "unavailable" instead of an exception.
 */
function buildCacheScope(
	storage: CacheStorage | undefined,
	origin: string,
	url: string,
): Partial<CacheScope> {
	return storage === undefined ? { origin, url } : { storage, origin, url };
}

/**
 * Validate stored rule records individually.
 *
 * One corrupt record must not disable unrelated valid rules, so invalid
 * entries are skipped instead of rejecting the whole array.
 */
export function parseStoredRules(value: unknown): StyleRule[] {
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

/**
 * Validate the stored pause list, keeping only string origins.
 */
export function parsePausedOrigins(value: unknown): string[] {
	if (!Array.isArray(value)) {
		return [];
	}

	return value.filter((origin): origin is string => typeof origin === "string");
}

/**
 * Start the content script.
 *
 * Startup order is fixed:
 *
 * 1. Read and validate the same-origin cache synchronously and restore its
 *    matching rules in cascade order.
 * 2. Start authoritative `chrome.storage.local` reconciliation immediately,
 *    without waiting for `DOMContentLoaded`.
 * 3. Register storage, DOM, and navigation listener wiring.
 * 4. If `document.documentElement` does not exist yet, observe document child
 *    additions and attach the already-computed state as soon as the root
 *    exists.
 *
 * The injector keeps the computed state even while no root exists, so cache
 * restoration and the storage result both attach correctly at the first
 * opportunity.
 */
export function startContentScript(
	options: ContentScriptOptions = {},
): ContentScriptHandle {
	const document = options.document ?? globalThis.document;
	const getLocation = options.getLocation ?? currentLocation;
	const cacheStorage = resolveCacheStorage(options.localStorage);
	const chromeStorage = options.chrome ?? chromeStorageFromGlobal();
	const Observer = options.MutationObserver ?? MutationObserver;
	const eventTarget = options.eventTarget ?? window;

	const initialLocation = getLocation();
	const injector = new StyleInjector(document, initialLocation.href);

	// 1. Synchronous cache restoration.
	const cached = readStyleCache(
		buildCacheScope(cacheStorage, initialLocation.origin, initialLocation.href),
	);
	const cachedSelection = selectCachedRules(cached.cache, initialLocation.href);
	injector.applyStartup(
		cachedSelection.rules,
		cachedSelection.paused,
		initialLocation.href,
	);

	/**
	 * Reconcile the page against authoritative extension storage.
	 *
	 * The read is generation protected: a slower earlier read can never
	 * overwrite a newer result. The URL and origin are captured when the
	 * request starts, so the result always answers the request that created
	 * it. A successful commit refreshes the origin cache on a best-effort
	 * basis without changing extension storage.
	 */
	const reconcile = async (): Promise<void> => {
		if (chromeStorage === undefined) {
			return;
		}

		const requestLocation = getLocation();
		const token = injector.beginReconciliation(requestLocation.href);

		let data: Record<string, unknown>;
		try {
			const response = await chromeStorage.local.get([
				RULES_STORAGE_KEY,
				PAUSED_ORIGINS_STORAGE_KEY,
			]);
			data = isRecord(response) ? response : {};
		} catch {
			// A failed read leaves the last known state in place.
			return;
		}

		const allRules = parseStoredRules(data[RULES_STORAGE_KEY]);
		const pausedOrigins = parsePausedOrigins(data[PAUSED_ORIGINS_STORAGE_KEY]);
		const paused = pausedOrigins.includes(requestLocation.origin);
		const matchingRules = paused ? [] : selectActiveRules(allRules, token.url);

		if (!injector.commit(token, matchingRules, paused)) {
			return;
		}

		// Cache refresh runs after convergence and never throws; a blocked or
		// full origin storage cannot undo the authoritative DOM state.
		writeStyleCache(
			allRules,
			paused,
			buildCacheScope(cacheStorage, requestLocation.origin, token.url),
		);
	};

	// 2. Start authoritative reconciliation immediately.
	void reconcile();

	// 3. Register listener wiring. The full storage, mutation, and navigation
	// behavior is completed in later tasks; each listener funnels into the same
	// reconciliation and convergence path.
	const onStorageChanged: StorageChangedListener = (changes, areaName) => {
		if (areaName !== "local") {
			return;
		}
		if (
			!(RULES_STORAGE_KEY in changes) &&
			!(PAUSED_ORIGINS_STORAGE_KEY in changes)
		) {
			return;
		}
		void reconcile();
	};

	chromeStorage?.onChanged?.addListener(onStorageChanged);

	const onNavigation = (): void => {
		void reconcile();
	};

	eventTarget.addEventListener("popstate", onNavigation);
	eventTarget.addEventListener("hashchange", onNavigation);

	const navigation = (eventTarget as EventTarget & { navigation?: EventTarget })
		.navigation;
	navigation?.addEventListener("currententrychange", onNavigation);

	// 4. Defer attachment only until the document root exists.
	let rootObserver: MutationObserver | null = null;
	if (document.documentElement === null) {
		rootObserver = new Observer(() => {
			if (document.documentElement === null) {
				return;
			}
			rootObserver?.disconnect();
			rootObserver = null;
			injector.converge();
		});
		rootObserver.observe(document, { childList: true });
	} else {
		injector.converge();
	}

	return {
		injector,
		reconcile,
		dispose(): void {
			chromeStorage?.onChanged?.removeListener?.(onStorageChanged);
			eventTarget.removeEventListener("popstate", onNavigation);
			eventTarget.removeEventListener("hashchange", onNavigation);
			navigation?.removeEventListener("currententrychange", onNavigation);
			rootObserver?.disconnect();
			rootObserver = null;
		},
	};
}
