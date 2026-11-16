import type { StyleRule } from "@redesign-anything/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { writeStyleCache } from "./cache";
import { OWNED_STYLE_SELECTOR } from "./injector";
import {
	type ChromeStorageLike,
	PAUSED_ORIGINS_STORAGE_KEY,
	RULES_STORAGE_KEY,
	type StorageChangedListener,
	startContentScript,
} from "./startup";
import {
	FakeFloatingView,
	recordingBridge,
	successResponse,
} from "./test/floating-control-fakes";
import { FLOATING_TOGGLE_HOST_SELECTOR } from "./views/floating-toggle-contract";

const ORIGIN = "https://example.test";
const ROUTE_A = `${ORIGIN}/app/a`;
const ROUTE_B = `${ORIGIN}/app/b`;
const ROUTE_C = `${ORIGIN}/elsewhere`;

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

const RULE_A = makeRule();
const RULE_B = makeRule({ id: "rule-b", urlPattern: ROUTE_B });

interface PendingRead {
	resolve(value: Record<string, unknown>): void;
	reject(error: unknown): void;
}

interface ChromeHarness {
	storage: ChromeStorageLike;
	reads: PendingRead[];
	listeners: StorageChangedListener[];
	emit(): void;
}

function controlledChrome(): ChromeHarness {
	const reads: PendingRead[] = [];
	const listeners: StorageChangedListener[] = [];

	return {
		storage: {
			local: {
				get() {
					return new Promise<Record<string, unknown>>((resolve, reject) => {
						reads.push({ resolve, reject });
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
		emit() {
			const changes = {
				[RULES_STORAGE_KEY]: {},
				[PAUSED_ORIGINS_STORAGE_KEY]: {},
			};
			for (const listener of [...listeners]) {
				listener(changes, "local");
			}
		},
	};
}

function storedState(
	rules: StyleRule[],
	pausedOrigins: string[] = [],
): Record<string, unknown> {
	return {
		[RULES_STORAGE_KEY]: rules,
		[PAUSED_ORIGINS_STORAGE_KEY]: pausedOrigins,
	};
}

function seedCache(rules: StyleRule[], url: string, paused = false): void {
	writeStyleCache(rules, paused, {
		storage: window.localStorage,
		origin: ORIGIN,
		url,
	});
}

interface Harness {
	handle: ReturnType<typeof startContentScript>;
	chrome: ChromeHarness;
	view: FakeFloatingView;
	navigation: EventTarget;
	setHref(href: string): void;
}

function createHarness(initialHref: string): Harness {
	const chrome = controlledChrome();
	const view = new FakeFloatingView();
	const navigation = new EventTarget();
	const eventTarget = Object.assign(new EventTarget(), { navigation });
	let href = initialHref;

	const handle = startContentScript({
		getLocation: () => ({ href, origin: ORIGIN }),
		localStorage: window.localStorage,
		chrome: chrome.storage,
		eventTarget,
		loadFloatingView: view.loadView,
		createFloatingControlBridge: () =>
			recordingBridge(async (origin, paused) => successResponse(origin, paused))
				.bridge,
	});

	return {
		handle,
		chrome,
		view,
		navigation,
		setHref(next) {
			href = next;
		},
	};
}

function latestRead(chrome: ChromeHarness): PendingRead {
	const read = chrome.reads.at(-1);
	if (read === undefined) {
		throw new Error("expected a pending storage read");
	}
	return read;
}

function host(): HTMLElement | null {
	return document.body.querySelector<HTMLElement>(
		FLOATING_TOGGLE_HOST_SELECTOR,
	);
}

function ownedStyles(): HTMLStyleElement[] {
	return Array.from(
		document.documentElement.querySelectorAll<HTMLStyleElement>(
			OWNED_STYLE_SELECTOR,
		),
	);
}

beforeEach(() => {
	window.localStorage.clear();
	document.documentElement.replaceChildren();
	document.documentElement.appendChild(document.createElement("body"));
});

describe("content startup floating controls", () => {
	it("shows the control from the synchronous cache before storage resolves", async () => {
		seedCache([RULE_A], ROUTE_A);
		const harness = createHarness(ROUTE_A);

		await vi.waitFor(() => {
			expect(harness.view.loadCount).toBe(1);
			expect(harness.handle.floatingControls.mounted).toBe(true);
		});
		expect(host()).not.toBeNull();
		expect(harness.handle.widgetHooks.size).toBe(1);

		latestRead(harness.chrome).resolve(storedState([RULE_A]));

		await vi.waitFor(() => {
			expect(harness.view.latest?.states.at(-1)).toEqual({
				origin: ORIGIN,
				paused: false,
			});
		});
		expect(harness.view.loadCount).toBe(1);

		harness.handle.dispose();
		expect(host()).toBeNull();
	});

	it("keeps the control available when the origin is paused", async () => {
		seedCache([RULE_A], ROUTE_A);
		const harness = createHarness(ROUTE_A);

		latestRead(harness.chrome).resolve(storedState([RULE_A], [ORIGIN]));

		await vi.waitFor(() => {
			expect(harness.view.latest?.states.at(-1)?.paused).toBe(true);
		});
		expect(harness.handle.floatingControls.mounted).toBe(true);
		expect(host()).not.toBeNull();
		expect(ownedStyles()).toHaveLength(0);
		expect(harness.view.loadCount).toBe(1);

		harness.handle.dispose();
	});

	it("offers Resume immediately from a paused cache", async () => {
		seedCache([RULE_A], ROUTE_A, true);
		const harness = createHarness(ROUTE_A);

		await vi.waitFor(() => {
			expect(harness.handle.floatingControls.mounted).toBe(true);
		});
		expect(harness.view.latest?.options.paused).toBe(true);
		expect(ownedStyles()).toHaveLength(0);

		// A storage failure keeps the cached Resume control available.
		latestRead(harness.chrome).reject(new Error("storage unavailable"));
		await vi.waitFor(() => {
			expect(harness.handle.floatingControls.mounted).toBe(true);
		});

		harness.handle.dispose();
	});

	it("removes the control when a stored change leaves no match", async () => {
		seedCache([RULE_A], ROUTE_A);
		const harness = createHarness(ROUTE_A);
		latestRead(harness.chrome).resolve(storedState([RULE_A]));

		await vi.waitFor(() => {
			expect(harness.handle.floatingControls.mounted).toBe(true);
		});

		harness.chrome.emit();
		latestRead(harness.chrome).resolve(storedState([]));

		await vi.waitFor(() => {
			expect(harness.handle.floatingControls.mounted).toBe(false);
		});
		expect(host()).toBeNull();
		expect(harness.handle.widgetHooks.size).toBe(0);

		harness.handle.dispose();
	});

	it("tracks same-document route changes and reuses one import", async () => {
		seedCache([RULE_A], ROUTE_A);
		const harness = createHarness(ROUTE_A);
		latestRead(harness.chrome).resolve(storedState([RULE_A, RULE_B]));

		await vi.waitFor(() => {
			expect(harness.handle.floatingControls.mounted).toBe(true);
		});

		// A route with no match removes the control immediately.
		harness.setHref(ROUTE_C);
		seedCache([RULE_A], ROUTE_C);
		harness.navigation.dispatchEvent(new Event("currententrychange"));

		expect(harness.handle.floatingControls.mounted).toBe(false);
		expect(host()).toBeNull();

		// A later matching route mounts it again from the loaded module.
		harness.setHref(ROUTE_B);
		seedCache([RULE_B], ROUTE_B);
		harness.navigation.dispatchEvent(new Event("currententrychange"));

		expect(harness.handle.floatingControls.mounted).toBe(true);
		expect(harness.view.loadCount).toBe(1);
		expect(harness.view.mounts).toHaveLength(2);

		// The authoritative read keeps it mounted for the new URL.
		latestRead(harness.chrome).resolve(storedState([RULE_A, RULE_B]));
		await vi.waitFor(() => {
			expect(harness.view.latest?.states.at(-1)?.paused).toBe(false);
		});

		harness.handle.dispose();
	});

	it("removes every floating and capture registration on disposal", async () => {
		seedCache([RULE_A], ROUTE_A);
		const harness = createHarness(ROUTE_A);
		latestRead(harness.chrome).resolve(storedState([RULE_A]));

		await vi.waitFor(() => {
			expect(harness.handle.floatingControls.mounted).toBe(true);
		});
		expect(harness.chrome.listeners).toHaveLength(1);

		harness.handle.dispose();

		expect(harness.handle.floatingControls.mounted).toBe(false);
		expect(harness.handle.widgetHooks.size).toBe(0);
		expect(host()).toBeNull();
		expect(harness.chrome.listeners).toHaveLength(0);
	});
});
