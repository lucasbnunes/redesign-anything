import type { StyleRule } from "@redesign-anything/shared";
import { selectActiveRules } from "@redesign-anything/shared";
import { Window } from "happy-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type CacheStorage, readStyleCache, writeStyleCache } from "./cache";
import { OWNED_STYLE_SELECTOR, REDESIGN_ID_ATTRIBUTE } from "./injector";
import type { ContentRuntimeListener } from "./messages";
import {
	type ChromeStorageLike,
	PAUSED_ORIGINS_STORAGE_KEY,
	RULES_STORAGE_KEY,
	type StorageChangedListener,
	startContentScript,
} from "./startup";

const URL = "https://example.test/page";
const ORIGIN = "https://example.test";

function makeRule(overrides: Partial<StyleRule> = {}): StyleRule {
	return {
		id: "rule-a",
		name: "Fixture rule",
		urlPattern: URL,
		patternType: "exact",
		css: "body { color: red; }",
		enabled: true,
		version: 1,
		updatedAt: 1_700_000_000_000,
		revisions: [{ version: 1, createdAt: 1_700_000_000_000 }],
		...overrides,
	};
}

function seedCache(
	rules: StyleRule[],
	paused = false,
	storage: Storage = window.localStorage,
): void {
	writeStyleCache(rules, paused, { storage, origin: ORIGIN, url: URL });
}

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

interface DeferredChrome {
	storage: ChromeStorageLike;
	listeners: StorageChangedListener[];
	resolve(value: Record<string, unknown>): void;
	reject(error: unknown): void;
}

/** A Chrome storage mock whose only read stays pending until the test allows it. */
function deferredChrome(): DeferredChrome {
	let resolvePromise!: (value: Record<string, unknown>) => void;
	let rejectPromise!: (error: unknown) => void;
	const pending = new Promise<Record<string, unknown>>((resolve, reject) => {
		resolvePromise = resolve;
		rejectPromise = reject;
	});
	const listeners: StorageChangedListener[] = [];

	return {
		storage: {
			local: {
				get() {
					return pending;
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
		listeners,
		resolve: resolvePromise,
		reject: rejectPromise,
	};
}

function staticChrome(value: Record<string, unknown>): ChromeStorageLike {
	return {
		local: {
			async get() {
				return value;
			},
		},
		onChanged: {
			addListener() {},
			removeListener() {},
		},
	};
}

function storageState(
	rules: StyleRule[],
	pausedOrigins: string[] = [],
): Record<string, unknown> {
	return {
		[RULES_STORAGE_KEY]: rules,
		[PAUSED_ORIGINS_STORAGE_KEY]: pausedOrigins,
	};
}

function start(
	chrome: ChromeStorageLike,
	storage: CacheStorage = window.localStorage,
	eventTarget: EventTarget = new EventTarget(),
) {
	return startContentScript({
		getLocation: () => ({ href: URL, origin: ORIGIN }),
		localStorage: storage,
		chrome,
		eventTarget,
	});
}

beforeEach(() => {
	window.localStorage.clear();
	document.documentElement.replaceChildren();
});

describe("content startup", () => {
	it("restores cached matching rules before chrome.storage.local resolves", () => {
		seedCache([makeRule({ id: "rule-a", css: "body { color: cached; }" })]);
		const chrome = deferredChrome();

		const handle = start(chrome.storage);

		// The cache restoration is synchronous with startup.
		expect(ownedIds()).toEqual(["rule-a"]);
		expect(ownedCss()).toEqual(["body { color: cached; }"]);
		expect(ownedStyles()[0]?.getAttribute(REDESIGN_ID_ATTRIBUTE)).toBe(
			"rule-a",
		);
		expect(document.querySelector("#crxjs-app")).toBeNull();

		chrome.resolve(
			storageState([
				makeRule({ id: "rule-a", css: "body { color: stored; }" }),
			]),
		);

		return vi
			.waitFor(() => {
				expect(ownedCss()).toEqual(["body { color: stored; }"]);
			})
			.finally(() => {
				handle.dispose();
			});
	});

	it("converges cache-versus-storage differences exactly", async () => {
		const cachedRules = [
			makeRule({ id: "rule-a", css: "body { color: cached; }" }),
			makeRule({ id: "rule-b", css: "body { color: blue; }" }),
			makeRule({ id: "rule-c", css: "body { color: green; }" }),
		];
		seedCache(cachedRules);

		const storedRules = [
			makeRule({ id: "rule-a", css: "body { color: stored; }" }),
			makeRule({ id: "rule-c", css: "body { color: green; }", priority: 5 }),
			makeRule({
				id: "rule-d",
				css: "html { scroll-behavior: smooth; }",
				priority: -5,
			}),
		];
		const handle = start(staticChrome(storageState(storedRules)));

		const expected = selectActiveRules(storedRules, URL);
		expect(expected.map((rule) => rule.id)).toEqual([
			"rule-d",
			"rule-a",
			"rule-c",
		]);

		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(expected.map((rule) => rule.id));
		});

		expect(ownedCss()).toEqual(expected.map((rule) => rule.css));
		expect(
			ownedStyles().map((element) =>
				element.getAttribute(REDESIGN_ID_ATTRIBUTE),
			),
		).toEqual(expected.map((rule) => rule.id));

		// The elements are the exact last children of the root, in order.
		const order = Array.from(document.documentElement.children);
		expect(
			order
				.slice(-expected.length)
				.map((element) => element.getAttribute(REDESIGN_ID_ATTRIBUTE)),
		).toEqual(expected.map((rule) => rule.id));

		// No duplicate rule element survives.
		expect(new Set(ownedIds()).size).toBe(ownedIds().length);

		// The authoritative state refreshed the origin cache.
		const refreshed = readStyleCache({
			storage: window.localStorage,
			origin: ORIGIN,
			url: URL,
		});
		expect(refreshed.cache?.rules.map((rule) => rule.id)).toEqual([
			"rule-d",
			"rule-a",
			"rule-c",
		]);

		handle.dispose();
	});

	it("removes every extension style when the origin is paused", async () => {
		seedCache([makeRule({ id: "rule-a" })]);
		const handle = start(
			staticChrome(storageState([makeRule({ id: "rule-a" })], [ORIGIN])),
		);

		await vi.waitFor(() => {
			expect(ownedStyles()).toHaveLength(0);
		});

		expect(handle.injector.paused).toBe(true);
		await vi.waitFor(() => {
			expect(
				readStyleCache({
					storage: window.localStorage,
					origin: ORIGIN,
					url: URL,
				}).cache?.paused,
			).toBe(true);
		});

		handle.dispose();
	});

	it("leaves no extension style when no stored rule matches", async () => {
		seedCache([makeRule({ id: "rule-a" })]);
		const handle = start(
			staticChrome(
				storageState([
					makeRule({
						id: "rule-other",
						urlPattern: `${ORIGIN}/another-page`,
					}),
				]),
			),
		);

		await vi.waitFor(() => {
			expect(ownedStyles()).toHaveLength(0);
		});

		handle.dispose();
	});

	it("defers attachment until document.documentElement exists", async () => {
		const win = new Window({ url: URL });
		const documentWithoutRoot = win.document as unknown as Document;
		documentWithoutRoot.removeChild(documentWithoutRoot.documentElement);

		const cacheStorage = win.localStorage as unknown as Storage;
		seedCache(
			[makeRule({ id: "rule-a", css: "body { color: deferred; }" })],
			false,
			cacheStorage,
		);

		const handle = startContentScript({
			document: documentWithoutRoot,
			getLocation: () => ({ href: URL, origin: ORIGIN }),
			localStorage: cacheStorage,
			chrome: staticChrome(
				storageState([
					makeRule({ id: "rule-a", css: "body { color: deferred; }" }),
				]),
			),
			MutationObserver:
				win.MutationObserver as unknown as typeof MutationObserver,
			eventTarget: new EventTarget(),
		});

		expect(documentWithoutRoot.documentElement).toBeNull();

		const root = documentWithoutRoot.createElement("html");
		documentWithoutRoot.appendChild(root);

		await vi.waitFor(() => {
			expect(root.querySelectorAll(OWNED_STYLE_SELECTOR)).toHaveLength(1);
		});

		const element = root.querySelector<HTMLStyleElement>(OWNED_STYLE_SELECTOR);
		expect(element?.getAttribute(REDESIGN_ID_ATTRIBUTE)).toBe("rule-a");
		expect(element?.textContent).toBe("body { color: deferred; }");

		handle.dispose();
	});

	it("registers storage and navigation wiring and removes it on dispose", () => {
		const chrome = deferredChrome();
		const eventTarget = new EventTarget();
		const handle = start(chrome.storage, window.localStorage, eventTarget);

		expect(chrome.listeners).toHaveLength(1);

		handle.dispose();
		expect(chrome.listeners).toHaveLength(0);
		chrome.resolve({});
	});

	it("starts the content message listener and removes it on dispose", () => {
		const listeners: ContentRuntimeListener[] = [];
		const runtime = {
			onMessage: {
				addListener(listener: ContentRuntimeListener) {
					listeners.push(listener);
				},
				removeListener(listener: ContentRuntimeListener) {
					const index = listeners.indexOf(listener);
					if (index >= 0) {
						listeners.splice(index, 1);
					}
				},
			},
		};

		const handle = startContentScript({
			getLocation: () => ({ href: URL, origin: ORIGIN }),
			localStorage: window.localStorage,
			chrome: staticChrome(storageState([])),
			runtime,
			eventTarget: new EventTarget(),
		});

		expect(listeners).toHaveLength(1);
		expect(handle.widgetHooks.size).toBe(0);

		handle.dispose();
		expect(listeners).toHaveLength(0);
	});

	it("leaves storage and cache unchanged across capture suppression", async () => {
		const writes: string[] = [];
		const cache = {
			getItem(key: string) {
				return window.localStorage.getItem(key);
			},
			setItem(key: string, value: string) {
				writes.push(key);
				window.localStorage.setItem(key, value);
			},
			removeItem(key: string) {
				writes.push(key);
				window.localStorage.removeItem(key);
			},
		};

		seedCache([makeRule({ id: "rule-a", css: "body { color: stable; }" })]);
		const handle = start(staticChrome(storageState([makeRule()])), cache);

		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-a"]);
		});
		await vi.waitFor(() => {
			expect(writes.length).toBeGreaterThan(0);
		});

		const storedBefore = JSON.stringify(window.localStorage);
		const writesBefore = writes.length;

		const token = handle.injector.beginCaptureSuppression();
		handle.injector.converge();
		expect(ownedStyles()[0]?.disabled).toBe(true);
		expect(handle.injector.releaseCaptureSuppression(token)).toBe(true);

		expect(writes).toHaveLength(writesBefore);
		expect(JSON.stringify(window.localStorage)).toBe(storedBefore);
		expect(ownedStyles()[0]?.disabled).toBe(false);
		expect(ownedCss()).toEqual(["body { color: red; }"]);

		handle.dispose();
	});
});
