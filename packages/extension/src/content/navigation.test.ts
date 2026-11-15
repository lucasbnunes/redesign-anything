import type { StyleRule } from "@redesign-anything/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CACHE_STORAGE_KEY, readStyleCache } from "./cache";
import { OWNED_STYLE_SELECTOR, REDESIGN_ID_ATTRIBUTE } from "./injector";
import {
	type ChromeStorageLike,
	PAUSED_ORIGINS_STORAGE_KEY,
	RULES_STORAGE_KEY,
	type StorageChangedListener,
	startContentScript,
} from "./startup";

const ORIGIN = "https://example.test";
const ROUTE_A = `${ORIGIN}/app/a`;
const ROUTE_B = `${ORIGIN}/app/b`;
const ROUTE_A_FRAGMENT = `${ROUTE_A}#section`;

function makeRule(overrides: Partial<StyleRule> = {}): StyleRule {
	return {
		id: "rule-a",
		name: "Fixture rule",
		urlPattern: ROUTE_A,
		patternType: "exact",
		css: "body { color: red; }",
		enabled: true,
		version: 1,
		updatedAt: 1_700_000_000_000,
		revisions: [{ version: 1, createdAt: 1_700_000_000_000 }],
		...overrides,
	};
}

const SHARED_RULE = makeRule({
	id: "rule-shared",
	name: "Shared route rule",
	urlPattern: `${ORIGIN}/app/*`,
	patternType: "glob",
	css: "body { background: white; }",
	priority: -10,
});

const RULE_A = makeRule({ id: "rule-a", css: "body { color: red; }" });
const RULE_B = makeRule({
	id: "rule-b",
	urlPattern: ROUTE_B,
	css: "body { color: blue; }",
});
const RULE_NEWLY_MATCHING = makeRule({
	id: "rule-new",
	urlPattern: ROUTE_B,
	css: "body { color: purple; }",
	priority: 5,
});
const RULE_FRAGMENT = makeRule({
	id: "rule-fragment",
	urlPattern: ROUTE_A_FRAGMENT,
	css: "body { color: green; }",
});

function ownedStyles(): HTMLStyleElement[] {
	return Array.from(
		document.documentElement.querySelectorAll<HTMLStyleElement>(
			OWNED_STYLE_SELECTOR,
		),
	);
}

function ownedIds(): string[] {
	return ownedStyles().map(
		(element) => element.getAttribute(REDESIGN_ID_ATTRIBUTE) ?? "",
	);
}

function ownedCss(): string[] {
	return ownedStyles().map((element) => element.textContent ?? "");
}

function storedState(rules: unknown[]): Record<string, unknown> {
	return {
		[RULES_STORAGE_KEY]: rules,
		[PAUSED_ORIGINS_STORAGE_KEY]: [],
	};
}

/**
 * Seed the origin cache directly.
 *
 * The startup adapter validates this exact payload shape, so the test can
 * represent cache data produced for any earlier route of the same origin.
 */
function seedCache(rules: StyleRule[], url: string): void {
	window.localStorage.setItem(
		CACHE_STORAGE_KEY,
		JSON.stringify({
			cacheVersion: 1,
			origin: ORIGIN,
			url,
			paused: false,
			rules,
		}),
	);
}

interface PendingRead {
	keys: readonly string[];
	resolve(value: Record<string, unknown>): void;
	reject(error: unknown): void;
}

interface ControlledChrome {
	storage: ChromeStorageLike;
	reads: PendingRead[];
	listeners: StorageChangedListener[];
}

/** A Chrome storage mock that leaves every read pending until the test resolves it. */
function controlledChrome(): ControlledChrome {
	const reads: PendingRead[] = [];
	const listeners: StorageChangedListener[] = [];

	return {
		storage: {
			local: {
				get(keys: readonly string[]) {
					return new Promise<Record<string, unknown>>((resolve, reject) => {
						reads.push({
							keys,
							resolve: (value) => {
								resolve(value ?? {});
							},
							reject,
						});
					});
				},
			},
			onChanged: {
				addListener(listener) {
					listeners.push(listener);
				},
				removeListener(listener) {
					const index = listeners.indexOf(listener);
					if (index >= 0) {
						listeners.splice(index, 1);
					}
				},
			},
		},
		reads,
		listeners,
	};
}

interface NavigationHarness {
	handle: ReturnType<typeof startContentScript>;
	chrome: ControlledChrome;
	navigation: EventTarget;
	navigate(
		href: string,
		eventName: "currententrychange" | "popstate" | "hashchange",
		cached: StyleRule[],
	): void;
}

function createHarness(initialHref: string): NavigationHarness {
	let href = initialHref;
	const chrome = controlledChrome();
	const navigation = new EventTarget();
	const eventTarget = Object.assign(new EventTarget(), { navigation });

	const handle = startContentScript({
		getLocation: () => ({ href, origin: ORIGIN }),
		localStorage: window.localStorage,
		chrome: chrome.storage,
		eventTarget,
	});

	return {
		handle,
		chrome,
		navigation,
		navigate(nextHref, eventName, cached) {
			href = nextHref;
			seedCache(cached, nextHref);
			if (eventName === "currententrychange") {
				navigation.dispatchEvent(new Event("currententrychange"));
			} else {
				eventTarget.dispatchEvent(new Event(eventName));
			}
		},
	};
}

async function waitForReads(
	chrome: ControlledChrome,
	count: number,
): Promise<void> {
	await vi.waitFor(() => {
		expect(chrome.reads.length).toBeGreaterThanOrEqual(count);
	});
}

function latestRead(chrome: ControlledChrome): PendingRead {
	const read = chrome.reads.at(-1);
	if (read === undefined) {
		throw new Error("expected a pending storage read");
	}
	return read;
}

beforeEach(() => {
	window.localStorage.clear();
	document.documentElement.replaceChildren();
	document.documentElement.appendChild(document.createElement("body"));
});

describe("same-document navigation reconciliation", () => {
	it("applies cached route changes on pushState and then adds newly matching stored rules in cascade order", async () => {
		seedCache([SHARED_RULE, RULE_A, RULE_B], ROUTE_A);
		const harness = createHarness(ROUTE_A);

		expect(ownedIds()).toEqual(["rule-shared", "rule-a"]);

		harness.navigate(ROUTE_B, "currententrychange", [
			SHARED_RULE,
			RULE_A,
			RULE_B,
		]);

		// The cached convergence is synchronous with event delivery: the rule
		// that no longer matches is removed and the cached new rule appears.
		expect(ownedIds()).toEqual(["rule-shared", "rule-b"]);

		await waitForReads(harness.chrome, 2);
		latestRead(harness.chrome).resolve(
			storedState([SHARED_RULE, RULE_A, RULE_B, RULE_NEWLY_MATCHING]),
		);

		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-shared", "rule-b", "rule-new"]);
		});
		expect(ownedCss()).toEqual([
			"body { background: white; }",
			"body { color: blue; }",
			"body { color: purple; }",
		]);

		const children = Array.from(document.documentElement.children);
		expect(
			children
				.slice(-3)
				.map((element) => element.getAttribute(REDESIGN_ID_ATTRIBUTE)),
		).toEqual(["rule-shared", "rule-b", "rule-new"]);

		const cache = readStyleCache({
			storage: window.localStorage,
			origin: ORIGIN,
			url: ROUTE_B,
		});
		expect(cache.cache?.url).toBe(ROUTE_B);
		expect(cache.cache?.rules.map((rule) => rule.id)).toEqual([
			"rule-shared",
			"rule-b",
			"rule-new",
		]);

		harness.handle.dispose();
	});

	it("replaces state on replaceState with cached data first and discards a stale pre-navigation response", async () => {
		seedCache([SHARED_RULE, RULE_B], ROUTE_B);
		const harness = createHarness(ROUTE_B);

		expect(ownedIds()).toEqual(["rule-shared", "rule-b"]);

		const updatedA = makeRule({
			id: "rule-a",
			urlPattern: ROUTE_A,
			css: "body { color: green; }",
		});
		const cachedA = makeRule({
			id: "rule-a",
			urlPattern: ROUTE_A,
			css: "body { color: cached; }",
		});

		harness.navigate(ROUTE_A, "currententrychange", [
			SHARED_RULE,
			cachedA,
			RULE_B,
		]);

		// Cached convergence happens before the authoritative read resolves.
		expect(ownedIds()).toEqual(["rule-shared", "rule-a"]);
		expect(ownedCss()).toEqual([
			"body { background: white; }",
			"body { color: cached; }",
		]);

		await waitForReads(harness.chrome, 2);
		const navigationRead = latestRead(harness.chrome);
		navigationRead.resolve(storedState([SHARED_RULE, updatedA, RULE_B]));

		await vi.waitFor(() => {
			expect(ownedCss()).toEqual([
				"body { background: white; }",
				"body { color: green; }",
			]);
		});

		// The startup read is still pending and belongs to the old URL. When
		// it resolves late it must not overwrite the committed navigation.
		harness.chrome.reads[0]?.resolve(
			storedState([SHARED_RULE, RULE_A, RULE_B, RULE_NEWLY_MATCHING]),
		);
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(ownedIds()).toEqual(["rule-shared", "rule-a"]);
		expect(ownedCss()).toEqual([
			"body { background: white; }",
			"body { color: green; }",
		]);
		expect(harness.handle.injector.url).toBe(ROUTE_A);
		expect(harness.handle.injector.generation).toBe(2);

		harness.handle.dispose();
	});

	it("reconciles route changes delivered as popstate traversal", async () => {
		seedCache([SHARED_RULE, RULE_A], ROUTE_A);
		const harness = createHarness(ROUTE_A);

		expect(ownedIds()).toEqual(["rule-shared", "rule-a"]);

		harness.navigate(ROUTE_B, "popstate", [SHARED_RULE, RULE_B]);

		expect(ownedIds()).toEqual(["rule-shared", "rule-b"]);

		await waitForReads(harness.chrome, 2);
		latestRead(harness.chrome).resolve(storedState([SHARED_RULE, RULE_B]));

		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-shared", "rule-b"]);
		});
		expect(ownedStyles()).toHaveLength(2);

		harness.handle.dispose();
	});

	it("removes non-matching rules and adds a fragment rule on hashchange", async () => {
		seedCache([SHARED_RULE, RULE_A], ROUTE_A);
		const harness = createHarness(ROUTE_A);

		expect(ownedIds()).toEqual(["rule-shared", "rule-a"]);

		// The route-specific cache has no fragment rule, so the immediate step
		// can only drop the exact URL rule while the shared glob survives.
		harness.navigate(ROUTE_A_FRAGMENT, "hashchange", [SHARED_RULE, RULE_A]);

		expect(ownedIds()).toEqual(["rule-shared"]);

		await waitForReads(harness.chrome, 2);
		latestRead(harness.chrome).resolve(
			storedState([SHARED_RULE, RULE_A, RULE_FRAGMENT]),
		);

		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-shared", "rule-fragment"]);
		});
		expect(ownedCss()).toEqual([
			"body { background: white; }",
			"body { color: green; }",
		]);
		expect(harness.handle.injector.url).toBe(ROUTE_A_FRAGMENT);

		harness.handle.dispose();
	});

	it("discards an older navigation response when a newer route event arrives first", async () => {
		seedCache([SHARED_RULE, RULE_A, RULE_B], ROUTE_A);
		const harness = createHarness(ROUTE_A);

		harness.navigate(ROUTE_B, "currententrychange", [
			SHARED_RULE,
			RULE_A,
			RULE_B,
		]);
		await waitForReads(harness.chrome, 2);
		const firstNavigationRead = latestRead(harness.chrome);

		harness.navigate(ROUTE_A_FRAGMENT, "hashchange", [SHARED_RULE]);
		await waitForReads(harness.chrome, 3);
		const secondNavigationRead = latestRead(harness.chrome);

		secondNavigationRead.resolve(storedState([SHARED_RULE, RULE_FRAGMENT]));
		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-shared", "rule-fragment"]);
		});

		// The earlier navigation resolves late with route B data.
		firstNavigationRead.resolve(storedState([SHARED_RULE, RULE_B]));
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(ownedIds()).toEqual(["rule-shared", "rule-fragment"]);
		expect(ownedCss()).toEqual([
			"body { background: white; }",
			"body { color: green; }",
		]);
		expect(harness.handle.injector.url).toBe(ROUTE_A_FRAGMENT);

		harness.handle.dispose();
	});
});
