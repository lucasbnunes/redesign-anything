import type { StyleRule } from "@redesign-anything/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readStyleCache } from "./cache";
import { OWNED_STYLE_SELECTOR, REDESIGN_ID_ATTRIBUTE } from "./injector";
import {
	type ChromeStorageLike,
	CSS_PREVIEWS_STORAGE_KEY,
	PAUSED_ORIGINS_STORAGE_KEY,
	RULES_STORAGE_KEY,
	type StorageChange,
	type StorageChangedListener,
	startContentScript,
} from "./startup";

const URL = "https://example.test/page";
const ORIGIN = "https://example.test";

const PREVIEW_CSS = "body { color: preview; }";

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

interface MutableChrome {
	storage: ChromeStorageLike;
	/** The live storage contents every read answers from. */
	data: Record<string, unknown>;
	listeners: StorageChangedListener[];
	emit(changes: Record<string, StorageChange>, areaName?: string): void;
}

/** A Chrome storage mock whose reads always answer with the current data. */
function mutableChrome(initial: Record<string, unknown>): MutableChrome {
	const data = { ...initial };
	const listeners: StorageChangedListener[] = [];

	const chrome: MutableChrome = {
		data,
		storage: {
			local: {
				async get(keys: readonly string[]) {
					const result: Record<string, unknown> = {};
					for (const key of keys) {
						if (key in data) {
							result[key] = data[key];
						}
					}
					return result;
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
		emit(changes, areaName = "local") {
			for (const listener of [...listeners]) {
				listener(changes, areaName);
			}
		},
	};

	return chrome;
}

/** A Chrome storage mock whose single read never resolves. */
function pendingChrome(): ChromeStorageLike {
	return {
		local: {
			get() {
				return new Promise<Record<string, unknown>>(() => {});
			},
		},
		onChanged: {
			addListener() {},
			removeListener() {},
		},
	};
}

/** Write the preview key the way the Side Panel adapter does. */
function setPreviews(chrome: MutableChrome, value: unknown): void {
	chrome.data[CSS_PREVIEWS_STORAGE_KEY] = value;
	chrome.emit({
		[CSS_PREVIEWS_STORAGE_KEY]: { newValue: value },
	});
}

function storedState(
	rules: StyleRule[],
	pausedOrigins: string[] = [],
	cssPreviews?: unknown,
): Record<string, unknown> {
	const state: Record<string, unknown> = {
		[RULES_STORAGE_KEY]: rules,
		[PAUSED_ORIGINS_STORAGE_KEY]: pausedOrigins,
	};
	if (cssPreviews !== undefined) {
		state[CSS_PREVIEWS_STORAGE_KEY] = cssPreviews;
	}
	return state;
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

beforeEach(() => {
	window.localStorage.clear();
	document.documentElement.replaceChildren();
});

describe("CSS preview overlay", () => {
	it("uses preview CSS in the rule's cascade position and leaves other rules unchanged", async () => {
		const rules = [
			makeRule({ id: "rule-a", css: "body { color: red; }" }),
			makeRule({
				id: "rule-b",
				css: "body { color: blue; }",
				priority: 5,
			}),
		];
		const chrome = mutableChrome(
			storedState(rules, [], {
				"rule-a": { css: PREVIEW_CSS, baseVersion: 1 },
			}),
		);
		const handle = start(chrome.storage);

		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-a", "rule-b"]);
		});

		expect(ownedCss()).toEqual([PREVIEW_CSS, "body { color: blue; }"]);

		// The previewed rule keeps its position as the first owned element.
		const order = Array.from(document.documentElement.children);
		expect(
			order
				.slice(-2)
				.map((element) => element.getAttribute(REDESIGN_ID_ATTRIBUTE)),
		).toEqual(["rule-a", "rule-b"]);

		handle.dispose();
	});

	it("ignores previews for disabled, tombstoned, and non-matching rules", async () => {
		const rules = [
			makeRule({ id: "rule-disabled", enabled: false }),
			makeRule({ id: "rule-tombstoned", deletedAt: 1_700_000_000_500 }),
			makeRule({ id: "rule-other", urlPattern: `${ORIGIN}/another-page` }),
			makeRule({ id: "rule-live", css: "body { color: live; }" }),
		];
		const previews = {
			"rule-disabled": { css: PREVIEW_CSS, baseVersion: 1 },
			"rule-tombstoned": { css: PREVIEW_CSS, baseVersion: 1 },
			"rule-other": { css: PREVIEW_CSS, baseVersion: 1 },
			"rule-live": { css: PREVIEW_CSS, baseVersion: 1 },
		};
		const chrome = mutableChrome(storedState(rules, [], previews));
		const handle = start(chrome.storage);

		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-live"]);
		});
		expect(ownedCss()).toEqual([PREVIEW_CSS]);

		handle.dispose();
	});

	it("injects no style for a previewed rule on a paused origin", async () => {
		const chrome = mutableChrome(
			storedState([makeRule()], [ORIGIN], {
				"rule-a": { css: PREVIEW_CSS, baseVersion: 1 },
			}),
		);
		const handle = start(chrome.storage);

		await vi.waitFor(() => {
			expect(handle.injector.paused).toBe(true);
		});
		expect(ownedStyles()).toHaveLength(0);

		handle.dispose();
	});

	it("applies an added preview, a changed preview, and its removal without a reload", async () => {
		const chrome = mutableChrome(
			storedState([makeRule({ css: "body { color: committed; }" })]),
		);
		const handle = start(chrome.storage);

		await vi.waitFor(() => {
			expect(ownedCss()).toEqual(["body { color: committed; }"]);
		});
		const element = ownedStyles()[0];
		expect(element).toBeDefined();

		setPreviews(chrome, {
			"rule-a": { css: PREVIEW_CSS, baseVersion: 1 },
		});
		await vi.waitFor(() => {
			expect(ownedCss()).toEqual([PREVIEW_CSS]);
		});

		setPreviews(chrome, {
			"rule-a": { css: "body { color: preview-2; }", baseVersion: 1 },
		});
		await vi.waitFor(() => {
			expect(ownedCss()).toEqual(["body { color: preview-2; }"]);
		});

		setPreviews(chrome, {});
		await vi.waitFor(() => {
			expect(ownedCss()).toEqual(["body { color: committed; }"]);
		});

		// Every transition reused the same element, so the page never reloaded.
		expect(ownedStyles()[0]).toBe(element);
		expect(handle.injector.currentRules.map((rule) => rule.css)).toEqual([
			"body { color: committed; }",
		]);

		handle.dispose();
	});

	it("ignores a preview whose base version no longer matches the rule", async () => {
		const chrome = mutableChrome(
			storedState(
				[
					makeRule({
						css: "body { color: committed; }",
						version: 2,
						updatedAt: 1_700_000_000_900,
						revisions: [
							{ version: 1, createdAt: 1_700_000_000_000 },
							{ version: 2, createdAt: 1_700_000_000_900 },
						],
					}),
				],
				[],
				{ "rule-a": { css: PREVIEW_CSS, baseVersion: 1 } },
			),
		);
		const handle = start(chrome.storage);

		await vi.waitFor(() => {
			expect(ownedCss()).toEqual(["body { color: committed; }"]);
		});

		// A later update keeps the stale preview inert.
		const updated = makeRule({
			css: "body { color: newer; }",
			version: 3,
			updatedAt: 1_700_000_001_000,
			revisions: [
				{ version: 1, createdAt: 1_700_000_000_000 },
				{ version: 2, createdAt: 1_700_000_000_900 },
				{ version: 3, createdAt: 1_700_000_001_000 },
			],
		});
		chrome.data[RULES_STORAGE_KEY] = [updated];
		chrome.emit({ [RULES_STORAGE_KEY]: { newValue: [updated] } });

		await vi.waitFor(() => {
			expect(ownedCss()).toEqual(["body { color: newer; }"]);
		});

		handle.dispose();
	});

	it("skips corrupt preview entries and keeps valid siblings", async () => {
		const rules = [
			makeRule({ id: "rule-a", css: "body { color: red; }" }),
			makeRule({ id: "rule-b", css: "body { color: blue; }" }),
			makeRule({ id: "rule-c", css: "body { color: green; }" }),
		];
		const chrome = mutableChrome(
			storedState(rules, [], {
				"rule-a": { css: PREVIEW_CSS, baseVersion: 1 },
				"rule-b": { css: 42, baseVersion: 1 },
				"rule-c": { css: "body { color: corrupt; }", baseVersion: 0 },
			}),
		);
		const handle = start(chrome.storage);

		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-a", "rule-b", "rule-c"]);
		});
		expect(ownedCss()).toEqual([
			PREVIEW_CSS,
			"body { color: blue; }",
			"body { color: green; }",
		]);

		// A preview key that is not a record discards every entry.
		setPreviews(chrome, ["not-a-record"]);
		await vi.waitFor(() => {
			expect(ownedCss()).toEqual([
				"body { color: red; }",
				"body { color: blue; }",
				"body { color: green; }",
			]);
		});

		handle.dispose();
	});

	it("keeps previews out of the startup cache and out of a reload", async () => {
		const committed = [makeRule({ css: "body { color: committed; }" })];
		const previews = { "rule-a": { css: PREVIEW_CSS, baseVersion: 1 } };
		const chrome = mutableChrome(storedState(committed, [], previews));
		const handle = start(chrome.storage);

		await vi.waitFor(() => {
			expect(ownedCss()).toEqual([PREVIEW_CSS]);
		});

		// The cache holds the committed CSS while the preview is visible.
		const cache = readStyleCache({
			storage: window.localStorage,
			origin: ORIGIN,
			url: URL,
		});
		expect(cache.cache?.rules.map((rule) => rule.css)).toEqual([
			"body { color: committed; }",
		]);
		expect(JSON.stringify(window.localStorage)).not.toContain(PREVIEW_CSS);

		handle.dispose();

		// A reload restores the cache synchronously, before any storage read.
		document.documentElement.replaceChildren();
		const reloaded = start(pendingChrome());
		expect(ownedCss()).toEqual(["body { color: committed; }"]);
		reloaded.dispose();

		// The preview is still in storage, so the overlay returns afterwards.
		document.documentElement.replaceChildren();
		const reopened = start(chrome.storage);
		await vi.waitFor(() => {
			expect(ownedCss()).toEqual([PREVIEW_CSS]);
		});
		expect(ownedIds()).toEqual(["rule-a"]);
		reopened.dispose();
	});

	it("refreshes the cache with committed rules after a preview event", async () => {
		const chrome = mutableChrome(
			storedState([makeRule({ css: "body { color: committed; }" })]),
		);
		const handle = start(chrome.storage);

		await vi.waitFor(() => {
			expect(ownedCss()).toEqual(["body { color: committed; }"]);
		});

		setPreviews(chrome, {
			"rule-a": { css: PREVIEW_CSS, baseVersion: 1 },
		});
		await vi.waitFor(() => {
			expect(ownedCss()).toEqual([PREVIEW_CSS]);
		});

		const cache = readStyleCache({
			storage: window.localStorage,
			origin: ORIGIN,
			url: URL,
		});
		expect(cache.cache?.rules.map((rule) => rule.css)).toEqual([
			"body { color: committed; }",
		]);

		handle.dispose();
	});
});
