import type { StyleRule } from "@redesign-anything/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { writeStyleCache } from "./cache";
import {
	CONTROL_STATE_EVENT,
	type ControlState,
	requestControlState,
} from "./control-state";
import { OWNED_STYLE_SELECTOR } from "./injector";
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
	states: ControlState[];
	navigation: EventTarget;
	eventTarget: EventTarget;
	setHref(href: string): void;
}

function createHarness(initialHref: string): Harness {
	const chrome = controlledChrome();
	const navigation = new EventTarget();
	const eventTarget = Object.assign(new EventTarget(), { navigation });
	const states: ControlState[] = [];

	// The listener must exist before startup runs, because the synchronous
	// cache restoration publishes immediately.
	eventTarget.addEventListener(CONTROL_STATE_EVENT, (event) => {
		states.push((event as CustomEvent<ControlState>).detail);
	});

	let href = initialHref;
	const handle = startContentScript({
		getLocation: () => ({ href, origin: ORIGIN }),
		localStorage: window.localStorage,
		chrome: chrome.storage,
		eventTarget,
	});

	return {
		handle,
		chrome,
		states,
		navigation,
		eventTarget,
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

function lastState(harness: Harness): ControlState | undefined {
	return harness.states.at(-1);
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

describe("content startup control state", () => {
	it("publishes eligibility from the cache before storage resolves", async () => {
		seedCache([RULE_A], ROUTE_A);
		const harness = createHarness(ROUTE_A);

		expect(lastState(harness)).toEqual({
			origin: ORIGIN,
			paused: false,
			eligible: true,
		});

		latestRead(harness.chrome).resolve(storedState([RULE_A]));

		await vi.waitFor(() => {
			expect(harness.states.length).toBeGreaterThan(1);
		});
		expect(lastState(harness)).toEqual({
			origin: ORIGIN,
			paused: false,
			eligible: true,
		});

		harness.handle.dispose();
	});

	it("publishes paused state without removing eligibility", async () => {
		seedCache([RULE_A], ROUTE_A);
		const harness = createHarness(ROUTE_A);

		latestRead(harness.chrome).resolve(storedState([RULE_A], [ORIGIN]));

		await vi.waitFor(() => {
			expect(lastState(harness)?.paused).toBe(true);
		});
		expect(lastState(harness)).toEqual({
			origin: ORIGIN,
			paused: true,
			eligible: true,
		});
		expect(ownedStyles()).toHaveLength(0);

		harness.handle.dispose();
	});

	it("offers eligibility immediately from a paused cache", () => {
		seedCache([RULE_A], ROUTE_A, true);
		const harness = createHarness(ROUTE_A);

		expect(lastState(harness)).toEqual({
			origin: ORIGIN,
			paused: true,
			eligible: true,
		});
		expect(ownedStyles()).toHaveLength(0);

		harness.handle.dispose();
	});

	it("publishes ineligibility when a stored change leaves no match", async () => {
		seedCache([RULE_A], ROUTE_A);
		const harness = createHarness(ROUTE_A);
		latestRead(harness.chrome).resolve(storedState([RULE_A]));

		await vi.waitFor(() => {
			expect(lastState(harness)?.eligible).toBe(true);
		});

		harness.chrome.emit();
		latestRead(harness.chrome).resolve(storedState([]));

		await vi.waitFor(() => {
			expect(lastState(harness)?.eligible).toBe(false);
		});
		expect(lastState(harness)).toEqual({
			origin: ORIGIN,
			paused: false,
			eligible: false,
		});

		harness.handle.dispose();
	});

	it("tracks same-document route changes synchronously", async () => {
		seedCache([RULE_A], ROUTE_A);
		const harness = createHarness(ROUTE_A);
		latestRead(harness.chrome).resolve(storedState([RULE_A, RULE_B]));

		await vi.waitFor(() => {
			expect(lastState(harness)?.eligible).toBe(true);
		});

		// A route with no match becomes ineligible immediately.
		harness.setHref(ROUTE_C);
		seedCache([RULE_A], ROUTE_C);
		harness.navigation.dispatchEvent(new Event("currententrychange"));

		expect(lastState(harness)).toEqual({
			origin: ORIGIN,
			paused: false,
			eligible: false,
		});

		// A later matching route becomes eligible immediately.
		harness.setHref(ROUTE_B);
		seedCache([RULE_B], ROUTE_B);
		harness.navigation.dispatchEvent(new Event("currententrychange"));

		expect(lastState(harness)).toEqual({
			origin: ORIGIN,
			paused: false,
			eligible: true,
		});

		// The authoritative read keeps it eligible for the new URL.
		latestRead(harness.chrome).resolve(storedState([RULE_A, RULE_B]));
		await vi.waitFor(() => {
			expect(lastState(harness)?.eligible).toBe(true);
		});

		harness.handle.dispose();
	});

	it("answers a late state request with the latest state", async () => {
		seedCache([RULE_A], ROUTE_A);
		const harness = createHarness(ROUTE_A);
		latestRead(harness.chrome).resolve(storedState([RULE_A], [ORIGIN]));

		await vi.waitFor(() => {
			expect(lastState(harness)?.paused).toBe(true);
		});
		const published = harness.states.length;
		const latest = lastState(harness);

		requestControlState(harness.eventTarget);

		expect(harness.states).toHaveLength(published + 1);
		expect(lastState(harness)).toEqual(latest);

		harness.handle.dispose();
	});

	it("removes every registration on disposal", async () => {
		seedCache([RULE_A], ROUTE_A);
		const harness = createHarness(ROUTE_A);
		latestRead(harness.chrome).resolve(storedState([RULE_A]));

		await vi.waitFor(() => {
			expect(lastState(harness)?.eligible).toBe(true);
		});
		expect(harness.chrome.listeners).toHaveLength(1);
		const published = harness.states.length;

		harness.handle.dispose();

		expect(harness.chrome.listeners).toHaveLength(0);
		expect(harness.handle.widgetHooks.size).toBe(0);
		requestControlState(harness.eventTarget);
		expect(harness.states).toHaveLength(published);
	});
});
