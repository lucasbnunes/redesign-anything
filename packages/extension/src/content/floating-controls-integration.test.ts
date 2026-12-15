import type { StyleRule } from "@redesign-anything/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	createUserControlClient,
	USER_CONTROL_RESPONSE_TYPE,
	type UserControlResponse,
} from "../user-control";
import { CACHE_STORAGE_KEY, writeStyleCache } from "./cache";
import { OWNED_STYLE_SELECTOR } from "./injector";
import {
	type ContentResponseMessage,
	type ContentRuntimeListener,
	type ContentTimers,
	type FrameScheduler,
	startContentMessageListener,
} from "./messages";
import {
	type ChromeStorageLike,
	PAUSED_ORIGINS_STORAGE_KEY,
	RULES_STORAGE_KEY,
	type StorageChangedListener,
	startContentScript,
} from "./startup";
import { startUiEntry } from "./ui-startup";
import { FLOATING_TOGGLE_HOST_SELECTOR } from "./views/floating-toggle-contract";

const ORIGIN = "https://example.test";
const URL = `${ORIGIN}/app`;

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

const RULE = makeRule();

interface PauseRequest {
	requestId: string;
	operation: string;
	params: { origin: string; paused: boolean };
}

interface Fixture {
	state: { rules: StyleRule[]; pausedOrigins: string[] };
	chrome: ChromeStorageLike;
	bridge: ReturnType<typeof createUserControlClient>;
	requests: PauseRequest[];
	emit(): void;
}

function createFixture(): Fixture {
	const state = { rules: [RULE], pausedOrigins: [] as string[] };
	const listeners: StorageChangedListener[] = [];
	const requests: PauseRequest[] = [];

	const chrome: ChromeStorageLike = {
		local: {
			async get() {
				return {
					[RULES_STORAGE_KEY]: state.rules,
					[PAUSED_ORIGINS_STORAGE_KEY]: state.pausedOrigins,
				};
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
	};

	const bridge = createUserControlClient({
		transport: {
			async sendMessage(message: unknown) {
				const request = message as PauseRequest;
				requests.push(request);
				if (request.operation !== "set_origin_paused") {
					throw new Error("unexpected operation");
				}

				const { origin, paused } = request.params;
				state.pausedOrigins = paused
					? Array.from(new Set([...state.pausedOrigins, origin]))
					: state.pausedOrigins.filter((entry) => entry !== origin);

				queueMicrotask(() => {
					const changes = {
						[RULES_STORAGE_KEY]: {},
						[PAUSED_ORIGINS_STORAGE_KEY]: {},
					};
					for (const listener of [...listeners]) {
						listener(changes, "local");
					}
				});

				const response: UserControlResponse = {
					type: USER_CONTROL_RESPONSE_TYPE,
					requestId: request.requestId,
					ok: true,
					result: {
						operation: "set_origin_paused",
						origin,
						paused,
						changed: true,
					},
				};
				return response;
			},
		},
		createRequestId: () => `request-${requests.length}`,
	});

	return {
		state,
		chrome,
		bridge,
		requests,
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

interface StartupHarness {
	handle: ReturnType<typeof startContentScript>;
	ui: ReturnType<typeof startUiEntry>;
	fixture: Fixture;
}

function startHarness(): StartupHarness {
	const fixture = createFixture();
	writeStyleCache([RULE], false, {
		storage: window.localStorage,
		origin: ORIGIN,
		url: URL,
	});

	const eventTarget = new EventTarget();
	const handle = startContentScript({
		getLocation: () => ({ href: URL, origin: ORIGIN }),
		localStorage: window.localStorage,
		chrome: fixture.chrome,
		eventTarget,
	});
	const ui = startUiEntry({
		eventTarget,
		createBridge: () => fixture.bridge,
	});

	return { handle, ui, fixture };
}

function host(): HTMLElement | null {
	return document.body.querySelector<HTMLElement>(
		FLOATING_TOGGLE_HOST_SELECTOR,
	);
}

function shadow(): ShadowRoot {
	const element = host();
	if (element === null || element.shadowRoot === null) {
		throw new Error("expected a mounted floating control");
	}
	return element.shadowRoot;
}

function buttonByName(name: string): HTMLButtonElement {
	const button = Array.from(shadow().querySelectorAll("button")).find(
		(candidate) =>
			candidate.getAttribute("aria-label") === name ||
			candidate.textContent?.trim() === name,
	);
	if (button === undefined) {
		throw new Error(`expected a button named ${name}`);
	}
	return button;
}

function ownedStyles(): HTMLStyleElement[] {
	return Array.from(
		document.documentElement.querySelectorAll<HTMLStyleElement>(
			OWNED_STYLE_SELECTOR,
		),
	);
}

interface FakeRuntime {
	listeners: ContentRuntimeListener[];
	runtime: {
		onMessage: {
			addListener(listener: ContentRuntimeListener): void;
			removeListener(listener: ContentRuntimeListener): void;
		};
	};
	send(message: unknown): Promise<ContentResponseMessage>;
}

function fakeRuntime(): FakeRuntime {
	const listeners: ContentRuntimeListener[] = [];
	return {
		listeners,
		runtime: {
			onMessage: {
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
		send(message) {
			return new Promise<ContentResponseMessage>((resolve) => {
				for (const listener of listeners) {
					listener(message, {}, (response) => {
						resolve(response as ContentResponseMessage);
					});
				}
			});
		},
	};
}

interface FakeFrames {
	scheduler: FrameScheduler;
	flush(): boolean;
}

function fakeFrames(): FakeFrames {
	const queue: Array<(time: number) => void> = [];
	let requested = 0;

	return {
		scheduler(callback) {
			requested += 1;
			queue.push(callback);
			return requested;
		},
		flush() {
			const next = queue.shift();
			if (next === undefined) {
				return false;
			}
			next(0);
			return true;
		},
	};
}

function fakeTimers(): ContentTimers {
	let nextId = 1;
	const tasks = new Map<number, () => void>();

	return {
		setTimeout(callback) {
			const id = nextId;
			nextId += 1;
			tasks.set(id, callback);
			return id;
		},
		clearTimeout(handle) {
			tasks.delete(handle as number);
		},
	};
}

function request(operation: string, params: unknown, requestId: string) {
	return {
		type: "redesign-anything:content-request",
		requestId,
		operation,
		params,
	};
}

async function settle(): Promise<void> {
	for (let index = 0; index < 8; index += 1) {
		await Promise.resolve();
	}
}

beforeEach(() => {
	window.localStorage.clear();
	document.documentElement.replaceChildren();
	document.documentElement.appendChild(document.createElement("body"));
});

describe("floating control pause integration", () => {
	it("applies and removes redesign CSS through the storage listener path", async () => {
		const { handle, ui, fixture } = startHarness();

		await vi.waitFor(() => {
			expect(buttonByName("Expand redesign control")).toBeDefined();
		});
		buttonByName("Expand redesign control").click();
		await vi.waitFor(() => {
			expect(buttonByName("Pause redesign")).toBeDefined();
		});
		expect(ownedStyles()).toHaveLength(1);
		expect(fixture.state.rules).toEqual([RULE]);

		buttonByName("Pause redesign").click();

		await vi.waitFor(() => {
			expect(ownedStyles()).toHaveLength(0);
		});
		expect(handle.injector.paused).toBe(true);
		expect(fixture.state.pausedOrigins).toEqual([ORIGIN]);
		expect(fixture.state.rules).toEqual([RULE]);
		expect(fixture.requests).toHaveLength(1);
		expect(fixture.requests[0]?.params).toEqual({
			origin: ORIGIN,
			paused: true,
		});

		await vi.waitFor(() => {
			expect(buttonByName("Resume redesign")).toBeDefined();
		});

		buttonByName("Resume redesign").click();

		await vi.waitFor(() => {
			expect(ownedStyles()).toHaveLength(1);
		});
		expect(handle.injector.paused).toBe(false);
		expect(fixture.state.pausedOrigins).toEqual([]);
		expect(fixture.state.rules).toEqual([RULE]);
		expect(fixture.state.rules[0]?.version).toBe(1);
		expect(fixture.state.rules[0]?.updatedAt).toBe(1_700_000_000_000);

		handle.dispose();
		ui.dispose();
	});
});

describe("floating control capture integration", () => {
	function captureHarness() {
		const { handle, ui, fixture } = startHarness();
		const runtime = fakeRuntime();
		const frames = fakeFrames();
		const messages = startContentMessageListener({
			injector: handle.injector,
			widgetHooks: handle.widgetHooks,
			runtime: runtime.runtime,
			document,
			requestAnimationFrame: frames.scheduler,
			timers: fakeTimers(),
		});

		return {
			handle,
			ui,
			fixture,
			runtime,
			frames,
			dispose() {
				messages.dispose();
				ui.dispose();
				handle.dispose();
			},
		};
	}

	it("hides the host before acknowledging a capture and restores it", async () => {
		const harness = captureHarness();
		await vi.waitFor(() => {
			expect(host()).not.toBeNull();
		});
		const element = host();
		const leftBefore = element?.style.getPropertyValue("left");
		const cacheBefore = window.localStorage.getItem(CACHE_STORAGE_KEY);
		const requestsBefore = harness.fixture.requests.length;

		let acknowledged = false;
		const pending = harness.runtime
			.send(request("capture_prepare", { disableRedesign: false }, "prep-1"))
			.then((response) => {
				acknowledged = true;
				return response;
			});

		await settle();

		// The synchronous hook already hid the host, and no acknowledgement
		// exists until both animation frames have run.
		expect(acknowledged).toBe(false);
		expect(element?.style.getPropertyValue("visibility")).toBe("hidden");
		expect(element?.getAttribute("data-capture-hidden")).toBe("true");

		harness.frames.flush();
		await settle();
		harness.frames.flush();
		const prepared = await pending;

		expect(prepared.ok).toBe(true);
		expect(acknowledged).toBe(true);
		expect(element?.style.getPropertyValue("visibility")).toBe("hidden");

		const restored = await harness.runtime.send(
			request("capture_restore", { prepareRequestId: "prep-1" }, "restore-1"),
		);

		expect(restored.ok).toBe(true);
		expect(element?.style.getPropertyValue("visibility")).toBe("visible");
		expect(element?.getAttribute("data-capture-hidden")).toBe("false");

		// Captures never touch durable state or the control's placement.
		expect(harness.fixture.state.pausedOrigins).toEqual([]);
		expect(harness.fixture.state.rules).toEqual([RULE]);
		expect(harness.fixture.requests).toHaveLength(requestsBefore);
		expect(window.localStorage.getItem(CACHE_STORAGE_KEY)).toBe(cacheBefore);
		expect(element?.style.getPropertyValue("left")).toBe(leftBefore);

		harness.dispose();
	});

	it("does not resurrect an ineligible widget when a capture ends", async () => {
		const harness = captureHarness();
		await vi.waitFor(() => {
			expect(host()).not.toBeNull();
		});

		const pending = harness.runtime.send(
			request("capture_prepare", { disableRedesign: false }, "prep-1"),
		);
		await settle();
		harness.frames.flush();
		await settle();
		harness.frames.flush();
		await pending;
		expect(host()?.style.getPropertyValue("visibility")).toBe("hidden");

		// Eligibility disappears while the control is capture-hidden.
		harness.fixture.state.rules = [];
		harness.fixture.emit();

		await vi.waitFor(() => {
			expect(host()).toBeNull();
		});
		expect(harness.handle.widgetHooks.size).toBe(0);
		expect(harness.ui.controls.mounted).toBe(false);

		const restored = await harness.runtime.send(
			request("capture_restore", { prepareRequestId: "prep-1" }, "restore-1"),
		);

		expect(restored.ok).toBe(true);
		expect(host()).toBeNull();

		// A later eligible update mounts a fresh control.
		harness.fixture.state.rules = [RULE];
		harness.fixture.emit();

		await vi.waitFor(() => {
			expect(host()).not.toBeNull();
		});
		expect(harness.handle.widgetHooks.size).toBe(0);

		harness.dispose();
	});

	it("removes the control and its capture subscription on UI disposal", async () => {
		const harness = captureHarness();
		await vi.waitFor(() => {
			expect(host()).not.toBeNull();
		});
		expect(harness.handle.widgetHooks.size).toBe(0);

		harness.ui.dispose();

		expect(host()).toBeNull();
		expect(harness.ui.controls.mounted).toBe(false);

		expect(() => {
			harness.handle.widgetHooks.setVisible(false);
		}).not.toThrow();
		expect(host()).toBeNull();

		harness.dispose();
	});
});
