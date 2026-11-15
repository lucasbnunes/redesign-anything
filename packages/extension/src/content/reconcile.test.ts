import type { StyleRule } from "@redesign-anything/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readStyleCache, writeStyleCache } from "./cache";
import { OWNED_STYLE_SELECTOR, REDESIGN_ID_ATTRIBUTE } from "./injector";
import {
	type ChromeStorageLike,
	PAUSED_ORIGINS_STORAGE_KEY,
	RULES_STORAGE_KEY,
	type StorageChange,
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

function storedState(
	rules: unknown[],
	pausedOrigins: unknown[] = [],
): Record<string, unknown> {
	return {
		[RULES_STORAGE_KEY]: rules,
		[PAUSED_ORIGINS_STORAGE_KEY]: pausedOrigins,
	};
}

interface PendingRead {
	keys: readonly string[];
	resolve(value: Record<string, unknown> | undefined): void;
	reject(error: unknown): void;
}

interface ControlledChrome {
	storage: ChromeStorageLike;
	reads: PendingRead[];
	listeners: StorageChangedListener[];
	emit(changes: Record<string, StorageChange>, areaName?: string): void;
}

/** A Chrome storage mock that keeps every read pending until the test resolves it. */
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
		emit(changes, areaName = "local") {
			for (const listener of [...listeners]) {
				listener(changes, areaName);
			}
		},
	};
}

/** A storage whose reads are empty and whose writes always fail. */
function failingWriteStorage(): Storage {
	return {
		length: 0,
		clear() {},
		getItem() {
			return null;
		},
		key() {
			return null;
		},
		removeItem() {},
		setItem() {
			throw new Error("QuotaExceededError");
		},
	} as Storage;
}

function start(
	chrome: ChromeStorageLike,
	storage: Storage = window.localStorage,
): ReturnType<typeof startContentScript> {
	return startContentScript({
		getLocation: () => ({ href: URL, origin: ORIGIN }),
		localStorage: storage,
		chrome,
		eventTarget: new EventTarget(),
	});
}

async function waitForReads(chrome: ControlledChrome, count: number) {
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
});

describe("authoritative reconciliation", () => {
	it("keeps valid rules working when invalid records are stored beside them", async () => {
		const chrome = controlledChrome();
		const handle = start(chrome.storage);

		await waitForReads(chrome, 1);
		latestRead(chrome).resolve(
			storedState([
				makeRule({ id: "rule-a", css: "body { color: red; }" }),
				{ id: "corrupt", urlPattern: 42 },
				makeRule({ id: "rule-b", css: "body { color: blue; }", priority: 5 }),
			]),
		);

		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-a", "rule-b"]);
		});
		expect(ownedCss()).toEqual([
			"body { color: red; }",
			"body { color: blue; }",
		]);

		// The cache records only the valid, matching rules.
		const cache = readStyleCache({
			storage: window.localStorage,
			origin: ORIGIN,
			url: URL,
		});
		expect(cache.cache?.rules.map((rule) => rule.id)).toEqual([
			"rule-a",
			"rule-b",
		]);

		handle.dispose();
	});

	it("applies changed CSS to an open page and refreshes the cache on storage events", async () => {
		const chrome = controlledChrome();
		const handle = start(chrome.storage);

		await waitForReads(chrome, 1);
		latestRead(chrome).resolve(
			storedState([makeRule({ css: "body { color: red; }" })]),
		);
		await vi.waitFor(() => {
			expect(ownedCss()).toEqual(["body { color: red; }"]);
		});

		chrome.emit({
			[RULES_STORAGE_KEY]: {
				newValue: [makeRule({ css: "body { color: green; }" })],
				oldValue: [makeRule({ css: "body { color: red; }" })],
			},
		});

		await waitForReads(chrome, 2);
		latestRead(chrome).resolve(
			storedState([makeRule({ css: "body { color: green; }" })]),
		);

		await vi.waitFor(() => {
			expect(ownedCss()).toEqual(["body { color: green; }"]);
		});

		const cache = readStyleCache({
			storage: window.localStorage,
			origin: ORIGIN,
			url: URL,
		});
		expect(cache.cache?.rules.map((rule) => rule.css)).toEqual([
			"body { color: green; }",
		]);

		handle.dispose();
	});

	it("pauses and resumes without changing rule enabled flags", async () => {
		const rules = [makeRule({ id: "rule-a", enabled: true })];
		const chrome = controlledChrome();
		const handle = start(chrome.storage);

		await waitForReads(chrome, 1);
		latestRead(chrome).resolve(storedState(rules));
		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-a"]);
		});

		// Pause the origin through a storage event.
		chrome.emit({
			[PAUSED_ORIGINS_STORAGE_KEY]: {
				newValue: [ORIGIN],
				oldValue: [],
			},
		});
		await waitForReads(chrome, 2);
		latestRead(chrome).resolve(storedState(rules, [ORIGIN]));

		await vi.waitFor(() => {
			expect(ownedStyles()).toHaveLength(0);
		});
		expect(handle.injector.paused).toBe(true);

		// The stored rule was not mutated, and its enabled flag is still true.
		expect(rules[0]?.enabled).toBe(true);
		const pausedCache = readStyleCache({
			storage: window.localStorage,
			origin: ORIGIN,
			url: URL,
		});
		expect(pausedCache.cache?.paused).toBe(true);
		if (pausedCache.cache === null) {
			throw new Error("expected a refreshed cache");
		}
		expect(pausedCache.cache.rules.map((rule) => rule.enabled)).toEqual([true]);

		// Resume the origin; the cascade returns with the same rule data.
		chrome.emit({
			[PAUSED_ORIGINS_STORAGE_KEY]: {
				newValue: [],
				oldValue: [ORIGIN],
			},
		});
		await waitForReads(chrome, 3);
		latestRead(chrome).resolve(storedState(rules, []));

		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-a"]);
		});
		expect(ownedCss()).toEqual(["body { color: red; }"]);
		expect(handle.injector.paused).toBe(false);

		handle.dispose();
	});

	it("ignores changes outside the local area and unrelated keys", async () => {
		const chrome = controlledChrome();
		const handle = start(chrome.storage);

		await waitForReads(chrome, 1);
		latestRead(chrome).resolve(storedState([makeRule()]));
		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-a"]);
		});

		chrome.emit({ [RULES_STORAGE_KEY]: { newValue: [] } }, "sync");
		chrome.emit({ unrelated: { newValue: 1 } });

		// Give any incorrectly scheduled reconciliation a chance to start.
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(chrome.reads).toHaveLength(1);

		handle.dispose();
	});

	it("still converges when the cache write fails", async () => {
		const chrome = controlledChrome();
		const storage = failingWriteStorage();
		const handle = start(chrome.storage, storage);

		await waitForReads(chrome, 1);
		latestRead(chrome).resolve(
			storedState([
				makeRule({ id: "rule-a", css: "body { color: red; }" }),
				makeRule({ id: "rule-b", css: "body { color: blue; }", priority: 5 }),
			]),
		);

		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-a", "rule-b"]);
		});
		expect(ownedCss()).toEqual([
			"body { color: red; }",
			"body { color: blue; }",
		]);

		// A second reconciliation must keep working after the failed write.
		chrome.emit({ [RULES_STORAGE_KEY]: { newValue: [] } });
		await waitForReads(chrome, 2);
		latestRead(chrome).resolve(
			storedState([makeRule({ css: "body { color: purple; }" })]),
		);
		await vi.waitFor(() => {
			expect(ownedCss()).toEqual(["body { color: purple; }"]);
		});

		handle.dispose();
	});

	it("discards an older read that resolves after a newer one", async () => {
		const chrome = controlledChrome();
		const handle = start(chrome.storage);

		// Generation 1: startup reconciliation, left pending.
		await waitForReads(chrome, 1);

		// Generations 2 and 3 triggered by storage changes.
		chrome.emit({ [RULES_STORAGE_KEY]: { newValue: [] } });
		await waitForReads(chrome, 2);
		chrome.emit({ [RULES_STORAGE_KEY]: { newValue: [] } });
		await waitForReads(chrome, 3);

		const [startupRead, olderRead, newerRead] = chrome.reads;

		newerRead?.resolve(
			storedState([makeRule({ css: "body { color: newest; }" })]),
		);
		await vi.waitFor(() => {
			expect(ownedCss()).toEqual(["body { color: newest; }"]);
		});

		// The older results resolve late and must not overwrite the newest.
		olderRead?.resolve(
			storedState([makeRule({ css: "body { color: older; }" })]),
		);
		startupRead?.resolve(
			storedState([makeRule({ css: "body { color: oldest; }" })]),
		);

		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(ownedCss()).toEqual(["body { color: newest; }"]);
		expect(handle.injector.generation).toBe(3);

		const cache = readStyleCache({
			storage: window.localStorage,
			origin: ORIGIN,
			url: URL,
		});
		expect(cache.cache?.rules.map((rule) => rule.css)).toEqual([
			"body { color: newest; }",
		]);

		handle.dispose();
	});

	it("keeps the last committed state when a storage read rejects", async () => {
		seedCachedRule();
		const chrome = controlledChrome();
		const handle = start(chrome.storage);

		expect(ownedIds()).toEqual(["rule-a"]);

		chrome.emit({ [RULES_STORAGE_KEY]: { newValue: [] } });
		await waitForReads(chrome, 2);
		latestRead(chrome).reject(new Error("storage unavailable"));

		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(ownedIds()).toEqual(["rule-a"]);

		handle.dispose();
	});
});

function seedCachedRule(): void {
	writeStyleCache(
		[makeRule({ id: "rule-a", css: "body { color: cached; }" })],
		false,
		{ storage: window.localStorage, origin: ORIGIN, url: URL },
	);
}
