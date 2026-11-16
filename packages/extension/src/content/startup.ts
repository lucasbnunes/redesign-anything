import type { CssPreviewsRecord, StyleRule } from "@redesign-anything/shared";
import {
	CssPreviewEntrySchema,
	StyleRuleSchema,
	selectActiveRules,
} from "@redesign-anything/shared";
import {
	type CacheScope,
	type CacheStorage,
	readStyleCache,
	selectCachedRules,
	writeStyleCache,
} from "./cache";
import {
	type FloatingControlLocation,
	FloatingControls,
	type FloatingControlsOptions,
} from "./floating-controls";
import {
	type ReconciliationToken,
	StyleInjector,
	WidgetCaptureHooks,
} from "./injector";
import {
	type ChromeRuntimeLike,
	startContentMessageListener,
} from "./messages";
import { DocumentRootObserver } from "./root-observer";
import type {
	FloatingToggleBridge,
	FloatingToggleModule,
} from "./views/floating-toggle-contract";

/** The extension-storage key that holds every stored rule. */
export const RULES_STORAGE_KEY = "rules";

/** The extension-storage key that holds paused origins. */
export const PAUSED_ORIGINS_STORAGE_KEY = "pausedOrigins";

/** The extension-storage key that holds ephemeral CSS previews. */
export const CSS_PREVIEWS_STORAGE_KEY = "cssPreviews";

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
	runtime?: ChromeRuntimeLike;
	MutationObserver?: typeof MutationObserver;
	eventTarget?: EventTarget;
	/** Override the lazy floating-view loader in tests. */
	loadFloatingView?: () => Promise<FloatingToggleModule>;
	/** Override the runtime-bridge factory in tests. */
	createFloatingControlBridge?: () => FloatingToggleBridge;
}

/** The running content-script controller. */
export interface ContentScriptHandle {
	/** The state owner shared by every convergence path. */
	injector: StyleInjector;
	/** The optional floating-widget capture boundary. */
	widgetHooks: WidgetCaptureHooks;
	/** The UI-free owner of the floating control's presence. */
	floatingControls: FloatingControls;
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
 * Resolve `chrome.runtime` for the content message listener.
 */
function chromeRuntimeFromGlobal(): ChromeRuntimeLike | undefined {
	return (
		globalThis as {
			chrome?: { runtime?: ChromeRuntimeLike };
		}
	).chrome?.runtime;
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
 * Validate stored preview entries individually.
 *
 * Preview entries are ephemeral drafts, so one corrupt entry must not discard
 * valid previews for other rules. Each entry is checked with the shared schema
 * and failures are skipped.
 */
export function parseStoredCssPreviews(value: unknown): CssPreviewsRecord {
	if (!isRecord(value)) {
		return {};
	}

	const previews: CssPreviewsRecord = {};
	for (const [ruleId, candidate] of Object.entries(value)) {
		const parsed = CssPreviewEntrySchema.safeParse(candidate);
		if (parsed.success) {
			previews[ruleId] = parsed.data;
		}
	}

	return previews;
}

/**
 * Replace committed CSS with the preview CSS of each eligible rule.
 *
 * A preview applies only while the rule version it was written against is
 * still the stored version, so a stale draft can never mask a newer committed
 * rule. The input order is preserved, which keeps every style element in its
 * normal cascade position, and every un-previewed rule is returned unchanged.
 */
export function overlayCssPreviews(
	rules: readonly StyleRule[],
	previews: CssPreviewsRecord,
): StyleRule[] {
	return rules.map((rule) => {
		const preview = previews[rule.id];
		if (preview === undefined || preview.baseVersion !== rule.version) {
			return rule;
		}

		return { ...rule, css: preview.css };
	});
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
 * 4. Observe the document root for host mutations and replacement. If
 *    `document.documentElement` does not exist yet, the same observer attaches
 *    the already-computed state as soon as the root exists.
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
	const chromeRuntime = options.runtime ?? chromeRuntimeFromGlobal();
	const Observer = options.MutationObserver ?? MutationObserver;
	const eventTarget = options.eventTarget ?? window;

	const initialLocation = getLocation();
	const injector = new StyleInjector(document, initialLocation.href);
	const widgetHooks = new WidgetCaptureHooks(eventTarget);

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

	// Raw validated rules stay separate from the injector's paused/filtered
	// list, so an origin pause never removes the control that offers Resume.
	// The cache stores its active rules even while paused, so a paused cache
	// still offers an immediate Resume control.
	const cachedPaused = cached.cache?.paused ?? cachedSelection.paused;
	let latestRules: readonly StyleRule[] =
		cached.cache?.rules ?? cachedSelection.rules;
	let latestPausedOrigins: readonly string[] = cachedPaused
		? [initialLocation.origin]
		: [];

	const floatingControlsOptions: FloatingControlsOptions = {
		document,
		widgetHooks,
	};
	if (options.loadFloatingView !== undefined) {
		floatingControlsOptions.loadView = options.loadFloatingView;
	}
	if (options.createFloatingControlBridge !== undefined) {
		floatingControlsOptions.createBridge = options.createFloatingControlBridge;
	}
	const floatingControls = new FloatingControls(floatingControlsOptions);

	/**
	 * Feed the floating-control lifecycle from one resolved location.
	 *
	 * The lifecycle decides whether to mount, update, or unmount; startup only
	 * supplies the latest authoritative inputs.
	 */
	const refreshFloatingControls = (location: FloatingControlLocation): void => {
		floatingControls.update({
			rules: latestRules,
			pausedOrigins: latestPausedOrigins,
			location,
		});
	};

	/**
	 * Read authoritative storage for one generation-protected request.
	 *
	 * The URL and origin are captured when the request starts, so the result
	 * always answers the request that created it. A successful commit
	 * refreshes the origin cache on a best-effort basis without changing
	 * extension storage.
	 *
	 * The committed rules produce the cascade; eligible ephemeral previews
	 * only replace the CSS of their own rule inside that cascade. The cache
	 * write below receives the committed rules, so a preview can never become
	 * the startup state of a later document.
	 */
	const reconcileFrom = async (
		token: ReconciliationToken,
		requestLocation: ContentLocation,
	): Promise<void> => {
		if (chromeStorage === undefined) {
			return;
		}

		let data: Record<string, unknown>;
		try {
			const response = await chromeStorage.local.get([
				RULES_STORAGE_KEY,
				PAUSED_ORIGINS_STORAGE_KEY,
				CSS_PREVIEWS_STORAGE_KEY,
			]);
			data = isRecord(response) ? response : {};
		} catch {
			// A failed read leaves the last known state in place.
			return;
		}

		const allRules = parseStoredRules(data[RULES_STORAGE_KEY]);
		const pausedOrigins = parsePausedOrigins(data[PAUSED_ORIGINS_STORAGE_KEY]);
		const cssPreviews = parseStoredCssPreviews(data[CSS_PREVIEWS_STORAGE_KEY]);
		const paused = pausedOrigins.includes(requestLocation.origin);
		const matchingRules = paused ? [] : selectActiveRules(allRules, token.url);
		const appliedRules = overlayCssPreviews(matchingRules, cssPreviews);

		if (!injector.commit(token, appliedRules, paused)) {
			return;
		}

		latestRules = allRules;
		latestPausedOrigins = pausedOrigins;
		refreshFloatingControls(requestLocation);

		// Cache refresh runs after convergence and never throws; a blocked or
		// full origin storage cannot undo the authoritative DOM state.
		writeStyleCache(
			allRules,
			paused,
			buildCacheScope(cacheStorage, requestLocation.origin, token.url),
		);
	};

	/**
	 * Reconcile the page against authoritative extension storage.
	 *
	 * The read is generation protected: a slower earlier read can never
	 * overwrite a newer result.
	 */
	const reconcile = async (): Promise<void> => {
		if (chromeStorage === undefined) {
			return;
		}

		const requestLocation = getLocation();
		const token = injector.beginReconciliation(requestLocation.href);
		await reconcileFrom(token, requestLocation);
	};

	// Give the floating control the synchronous cache state immediately; the
	// authoritative reconciliation below refreshes it when storage resolves.
	refreshFloatingControls(initialLocation);

	// 2. Start authoritative reconciliation immediately.
	void reconcile();

	// 3. Register listener wiring. Each listener funnels into the same
	// convergence and reconciliation path.
	const onStorageChanged: StorageChangedListener = (changes, areaName) => {
		if (areaName !== "local") {
			return;
		}
		if (
			!(RULES_STORAGE_KEY in changes) &&
			!(PAUSED_ORIGINS_STORAGE_KEY in changes) &&
			!(CSS_PREVIEWS_STORAGE_KEY in changes)
		) {
			return;
		}
		void reconcile();
	};

	chromeStorage?.onChanged?.addListener(onStorageChanged);

	/**
	 * Handle a same-document navigation.
	 *
	 * The URL is read at event delivery. A new generation is opened
	 * immediately, the cached rule data is converged synchronously for that
	 * URL, and only then does the authoritative storage read start. The same
	 * token protects both commits, so a pre-navigation response is discarded
	 * when it resolves late.
	 */
	const onNavigation = (): void => {
		const requestLocation = getLocation();
		const token = injector.beginReconciliation(requestLocation.href);

		const cached = readStyleCache(
			buildCacheScope(
				cacheStorage,
				requestLocation.origin,
				requestLocation.href,
			),
		);
		const selection =
			cached.cache === null
				? {
						paused: injector.paused,
						rules: selectActiveRules(
							injector.currentRules,
							requestLocation.href,
						),
					}
				: selectCachedRules(cached.cache, requestLocation.href);

		injector.commit(token, selection.rules, selection.paused);

		// Route transitions re-evaluate the control synchronously against the
		// latest raw rules, so a link to a matching URL shows it immediately
		// and a link away removes it without waiting for storage.
		refreshFloatingControls(requestLocation);
		void reconcileFrom(token, requestLocation);
	};

	eventTarget.addEventListener("popstate", onNavigation);
	eventTarget.addEventListener("hashchange", onNavigation);

	const navigation = (eventTarget as EventTarget & { navigation?: EventTarget })
		.navigation;
	navigation?.addEventListener("currententrychange", onNavigation);

	// 4. Observe the document root. The observer follows root creation,
	// replacement, and every relevant subtree change, and re-runs convergence
	// against the last committed state.
	const rootObserver = new DocumentRootObserver(document, Observer, () => {
		injector.converge();
	});
	rootObserver.start();
	injector.converge();

	// 5. Start the lightweight browser-message listener. It owns inspection and
	// temporary capture preparation and never imports UI code.
	const contentMessages =
		chromeRuntime === undefined
			? undefined
			: startContentMessageListener({
					injector,
					widgetHooks,
					runtime: chromeRuntime,
					document,
				});

	return {
		injector,
		widgetHooks,
		floatingControls,
		reconcile,
		dispose(): void {
			floatingControls.dispose();
			contentMessages?.dispose();
			chromeStorage?.onChanged?.removeListener?.(onStorageChanged);
			eventTarget.removeEventListener("popstate", onNavigation);
			eventTarget.removeEventListener("hashchange", onNavigation);
			navigation?.removeEventListener("currententrychange", onNavigation);
			rootObserver.disconnect();
		},
	};
}
