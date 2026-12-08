import type { StyleRule } from "@redesign-anything/shared";
import { Window } from "happy-dom";
import { beforeEach, describe, expect, it } from "vitest";
import {
	CAPTURE_END_EVENT,
	CAPTURE_START_EVENT,
	OWNED_STYLE_SELECTOR,
	StyleInjector,
	WidgetCaptureHooks,
} from "./injector";
import type {
	DomSerializationOptions,
	DomSerializationResult,
} from "./inspector";
import {
	CONTENT_RESPONSE_TYPE,
	type ContentMessageListenerOptions,
	type ContentResponseMessage,
	type ContentRuntimeListener,
	type ContentTimers,
	type FrameScheduler,
	startContentMessageListener,
} from "./messages";

const URL = "https://example.test/page";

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
					const handled = listener(message, {}, (response) => {
						resolve(response as ContentResponseMessage);
					});
					expect(handled).toBe(true);
				}
			});
		},
	};
}

interface FakeFrames {
	scheduler: FrameScheduler;
	readonly requested: number;
	readonly pending: number;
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
		get requested() {
			return requested;
		},
		get pending() {
			return queue.length;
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

interface FakeTimers {
	timers: ContentTimers;
	advance(ms: number): void;
	readonly pending: number;
}

function fakeTimers(): FakeTimers {
	let now = 0;
	let nextId = 1;
	const tasks = new Map<number, { at: number; run: () => void }>();

	return {
		timers: {
			setTimeout(callback, delay) {
				const id = nextId;
				nextId += 1;
				tasks.set(id, { at: now + delay, run: callback });
				return id;
			},
			clearTimeout(handle) {
				tasks.delete(handle as number);
			},
		},
		advance(ms) {
			now += ms;
			for (const [id, task] of Array.from(tasks)) {
				if (task.at <= now) {
					tasks.delete(id);
					task.run();
				}
			}
		},
		get pending() {
			return tasks.size;
		},
	};
}

function request(
	operation: string,
	params: unknown,
	requestId = "req-1",
): Record<string, unknown> {
	return {
		type: "redesign-anything:content-request",
		requestId,
		operation,
		params,
	};
}

async function settle(): Promise<void> {
	for (let index = 0; index < 5; index += 1) {
		await Promise.resolve();
	}
}

interface Harness {
	runtime: FakeRuntime;
	frames: FakeFrames;
	timers: FakeTimers;
	hooks: WidgetCaptureHooks;
	events: EventTarget;
	injector: StyleInjector;
	dispose(): void;
}

function startHarness(
	options: {
		document?: Document;
		injector?: StyleInjector;
		requestTimeoutMs?: number;
		captureTimeoutMs?: number;
		serializeDom?: (options: DomSerializationOptions) => DomSerializationResult;
	} = {},
): Harness {
	const runtime = fakeRuntime();
	const frames = fakeFrames();
	const timers = fakeTimers();
	const events = new EventTarget();
	const hooks = new WidgetCaptureHooks(events);
	const injector = options.injector ?? new StyleInjector(document, URL);

	const listenerOptions: ContentMessageListenerOptions = {
		injector,
		widgetHooks: hooks,
		runtime: runtime.runtime,
		document: options.document ?? document,
		requestAnimationFrame: frames.scheduler,
		timers: timers.timers,
	};
	if (options.requestTimeoutMs !== undefined) {
		listenerOptions.requestTimeoutMs = options.requestTimeoutMs;
	}
	if (options.captureTimeoutMs !== undefined) {
		listenerOptions.captureTimeoutMs = options.captureTimeoutMs;
	}
	if (options.serializeDom !== undefined) {
		listenerOptions.serializeDom = options.serializeDom;
	}

	const handle = startContentMessageListener(listenerOptions);

	return {
		runtime,
		frames,
		timers,
		hooks,
		events,
		injector,
		dispose: handle.dispose,
	};
}

beforeEach(() => {
	document.body.replaceChildren();
	document.head.replaceChildren();
});

describe("content message listener routing", () => {
	it("routes scoped inspect_dom requests and echoes the request ID", async () => {
		document.body.innerHTML = `
			<div id="outside"></div>
			<section id="target"><p class="note">hello</p></section>
		`;
		const harness = startHarness();

		const response = await harness.runtime.send(
			request("inspect_dom", {
				selector: "#target",
				maxDepth: 4,
				includeAttributes: false,
			}),
		);

		expect(response.type).toBe(CONTENT_RESPONSE_TYPE);
		expect(response.ok).toBe(true);
		expect(response.requestId).toBe("req-1");
		if (response.ok) {
			expect(response.result).toMatchObject({
				operation: "inspect_dom",
				truncated: false,
				root: {
					tag: "section",
					id: "target",
					classes: [],
					children: [{ tag: "p", classes: ["note"], text: "hello" }],
				},
			});
		}

		harness.dispose();
	});

	it("routes computed-style requests with requested properties", async () => {
		document.body.innerHTML =
			"<div id='box' style='color: rgb(1, 2, 3)'>box</div>";
		const harness = startHarness();

		const response = await harness.runtime.send(
			request("get_computed_styles", {
				selector: "#box",
				properties: ["color"],
			}),
		);

		expect(response.ok).toBe(true);
		if (response.ok) {
			const result = response.result as {
				operation: string;
				matches: Array<{
					computedStyles: Record<string, string>;
					inlineStyles: Record<string, string>;
					rect: unknown;
				}>;
				truncated: boolean;
			};
			expect(result.operation).toBe("get_computed_styles");
			expect(result.truncated).toBe(false);
			expect(result.matches).toHaveLength(1);
			expect(result.matches[0]?.inlineStyles).toEqual({
				color: "rgb(1, 2, 3)",
			});
			expect(Object.keys(result.matches[0]?.computedStyles ?? {})).toEqual([
				"color",
			]);
		}

		harness.dispose();
	});

	it("returns a bounded invalid-selector error", async () => {
		const harness = startHarness();

		const response = await harness.runtime.send(
			request("inspect_dom", { selector: "div[" }),
		);

		expect(response.ok).toBe(false);
		if (!response.ok) {
			expect(response.error.code).toBe("INVALID_SELECTOR");
			expect(response.error.message.length).toBeLessThanOrEqual(500);
		}

		harness.dispose();
	});

	it("rejects malformed requests without throwing", async () => {
		const harness = startHarness();

		const malformed = await harness.runtime.send({ type: "other" });
		expect(malformed.ok).toBe(false);
		if (!malformed.ok) {
			expect(malformed.error.code).toBe("INVALID_MESSAGE");
		}

		const invalidParams = await harness.runtime.send(
			request("inspect_dom", { maxDepth: 999 }),
		);
		expect(invalidParams.ok).toBe(false);
		if (!invalidParams.ok) {
			expect(invalidParams.error.code).toBe("INVALID_MESSAGE");
		}

		harness.dispose();
	});

	it("bounds unexpected read failures behind a generic error", async () => {
		const harness = startHarness({
			serializeDom() {
				throw new Error("hostile page detail");
			},
		});

		const response = await harness.runtime.send(request("inspect_dom", {}));

		expect(response.ok).toBe(false);
		if (!response.ok) {
			expect(response.error.code).toBe("INTERNAL_ERROR");
			expect(response.error.message).not.toContain("hostile page detail");
		}

		harness.dispose();
	});

	it("reports restricted pages", async () => {
		const window = new Window({ url: URL });
		window.document.removeChild(window.document.documentElement);
		const harness = startHarness({
			document: window.document as unknown as Document,
		});

		const response = await harness.runtime.send(request("inspect_dom", {}));

		expect(response.ok).toBe(false);
		if (!response.ok) {
			expect(response.error.code).toBe("RESTRICTED_PAGE");
		}

		harness.dispose();
	});

	it("stops listening after dispose", async () => {
		const harness = startHarness();
		expect(harness.runtime.listeners).toHaveLength(1);

		harness.dispose();
		expect(harness.runtime.listeners).toHaveLength(0);
	});
});

describe("capture preparation", () => {
	function seededInjector(): StyleInjector {
		const injector = new StyleInjector(document, URL);
		injector.applyStartup([makeRule()], false, URL);
		return injector;
	}

	it("waits for two sequential frames before acknowledging", async () => {
		document.body.innerHTML = "<div>page</div>";
		const injector = seededInjector();
		const harness = startHarness({ injector });
		const style =
			document.querySelector<HTMLStyleElement>(OWNED_STYLE_SELECTOR);

		let response: ContentResponseMessage | undefined;
		const pending = harness.runtime
			.send(request("capture_prepare", { disableRedesign: true }, "prep-1"))
			.then((value) => {
				response = value;
			});

		await settle();

		// Preparation applied its controls but has not answered yet.
		expect(response).toBeUndefined();
		expect(harness.frames.requested).toBe(1);
		expect(style?.disabled).toBe(true);
		expect(injector.captureSuppressed).toBe(true);

		expect(harness.frames.flush()).toBe(true);
		await settle();

		// The second frame is only requested after the first callback runs.
		expect(harness.frames.requested).toBe(2);
		expect(response).toBeUndefined();

		expect(harness.frames.flush()).toBe(true);
		await pending;

		expect(response?.ok).toBe(true);
		if (response?.ok) {
			expect(response.result).toEqual({
				prepared: true,
				suppressed: true,
			});
		}

		harness.dispose();
	});

	it("leaves presentation enabled when redesign suppression is not requested", async () => {
		const injector = seededInjector();
		const harness = startHarness({ injector });
		const style =
			document.querySelector<HTMLStyleElement>(OWNED_STYLE_SELECTOR);

		const pending = harness.runtime.send(
			request("capture_prepare", { disableRedesign: false }, "prep-1"),
		);
		await settle();

		expect(injector.captureSuppressed).toBe(false);
		expect(style?.disabled).toBe(false);

		harness.frames.flush();
		await settle();
		harness.frames.flush();
		const response = await pending;

		expect(response.ok).toBe(true);
		if (response.ok) {
			expect(response.result).toEqual({
				prepared: true,
				suppressed: false,
			});
		}

		harness.dispose();
	});

	it("releases capture controls on restoration", async () => {
		const injector = seededInjector();
		const harness = startHarness({ injector });
		const style =
			document.querySelector<HTMLStyleElement>(OWNED_STYLE_SELECTOR);
		const visibility: boolean[] = [];
		harness.hooks.register((visible) => visibility.push(visible));
		const events: string[] = [];
		harness.events.addEventListener(CAPTURE_START_EVENT, () =>
			events.push("start"),
		);
		harness.events.addEventListener(CAPTURE_END_EVENT, () =>
			events.push("end"),
		);

		const pending = harness.runtime.send(
			request("capture_prepare", { disableRedesign: true }, "prep-1"),
		);
		await settle();
		harness.frames.flush();
		await settle();
		harness.frames.flush();
		await pending;

		expect(visibility).toEqual([false]);
		expect(events).toEqual(["start"]);

		const restored = await harness.runtime.send(
			request("capture_restore", { prepareRequestId: "prep-1" }, "restore-1"),
		);

		expect(restored.ok).toBe(true);
		if (restored.ok) {
			expect(restored.result).toEqual({ restored: true });
		}
		expect(style?.disabled).toBe(false);
		expect(injector.captureSuppressed).toBe(false);
		expect(visibility).toEqual([false, true]);
		expect(events).toEqual(["start", "end"]);

		harness.dispose();
	});

	it("ignores a restore that names a different capture", async () => {
		const injector = seededInjector();
		const harness = startHarness({ injector });

		const pending = harness.runtime.send(
			request("capture_prepare", { disableRedesign: true }, "prep-1"),
		);
		await settle();
		harness.frames.flush();
		await settle();
		harness.frames.flush();
		await pending;

		const stale = await harness.runtime.send(
			request("capture_restore", { prepareRequestId: "prep-old" }, "restore-1"),
		);

		expect(stale.ok).toBe(true);
		if (stale.ok) {
			expect(stale.result).toEqual({ restored: false });
		}
		expect(injector.captureSuppressed).toBe(true);

		const current = await harness.runtime.send(
			request("capture_restore", { prepareRequestId: "prep-1" }, "restore-2"),
		);
		expect(current.ok).toBe(true);
		expect(injector.captureSuppressed).toBe(false);

		harness.dispose();
	});

	it("rejects a second preparation while one is active", async () => {
		const harness = startHarness();

		const first = harness.runtime.send(
			request("capture_prepare", { disableRedesign: true }, "prep-1"),
		);
		await settle();
		harness.frames.flush();
		await settle();
		harness.frames.flush();
		await first;

		const second = await harness.runtime.send(
			request("capture_prepare", { disableRedesign: true }, "prep-2"),
		);

		expect(second.ok).toBe(false);
		if (!second.ok) {
			expect(second.error.code).toBe("CAPTURE_IN_PROGRESS");
		}
		expect(harness.frames.requested).toBe(2);

		harness.dispose();
	});

	it("fails the frame barrier and restores state when frames never arrive", async () => {
		const injector = seededInjector();
		const harness = startHarness({
			injector,
			captureTimeoutMs: 500,
		});
		const style =
			document.querySelector<HTMLStyleElement>(OWNED_STYLE_SELECTOR);
		const visibility: boolean[] = [];
		harness.hooks.register((visible) => visibility.push(visible));

		const pending = harness.runtime.send(
			request("capture_prepare", { disableRedesign: true }, "prep-1"),
		);
		await settle();

		harness.timers.advance(500);
		const response = await pending;

		expect(response.ok).toBe(false);
		if (!response.ok) {
			expect(response.error.code).toBe("CAPTURE_TIMEOUT");
			expect(response.error.message).toContain("frames completed");
			expect(response.error.message).toContain("Page visibility:");
			expect(response.error.message).toContain(
				"The temporary capture state was restored and a retry is safe",
			);
		}
		expect(style?.disabled).toBe(false);
		expect(injector.captureSuppressed).toBe(false);
		expect(visibility).toEqual([false, true]);

		harness.dispose();
	});

	it("reports the frame count and visibility facts observed at the deadline", async () => {
		const harness = startHarness({
			injector: seededInjector(),
			document: {
				visibilityState: "hidden",
				hasFocus: () => false,
			} as unknown as Document,
			captureTimeoutMs: 500,
		});

		const pending = harness.runtime.send(
			request("capture_prepare", { disableRedesign: true }, "prep-1"),
		);
		await settle();
		// One frame completed, then the barrier stalls.
		expect(harness.frames.flush()).toBe(true);
		await settle();
		harness.timers.advance(500);
		const response = await pending;

		expect(response.ok).toBe(false);
		if (!response.ok) {
			const message = response.error.message;
			expect(response.error.code).toBe("CAPTURE_TIMEOUT");
			expect(message).toContain("1 of 2 frames completed");
			expect(message).toContain("Page visibility: hidden");
			expect(message).toContain("page focused: no");
			expect(message).toContain("a retry is safe");
			expect(message.length).toBeLessThanOrEqual(500);
		}

		harness.dispose();
	});

	it("reports no completed frames and a focused visible page at the deadline", async () => {
		const harness = startHarness({
			injector: seededInjector(),
			document: {
				visibilityState: "visible",
				hasFocus: () => true,
			} as unknown as Document,
			captureTimeoutMs: 500,
		});

		const pending = harness.runtime.send(
			request("capture_prepare", { disableRedesign: true }, "prep-1"),
		);
		await settle();
		harness.timers.advance(500);
		const response = await pending;

		expect(response.ok).toBe(false);
		if (!response.ok) {
			const message = response.error.message;
			expect(message).toContain("0 of 2 frames completed");
			expect(message).toContain("Page visibility: visible");
			expect(message).toContain("page focused: yes");
			expect(message.length).toBeLessThanOrEqual(500);
		}

		harness.dispose();
	});

	it("bounds every request with the ten-second deadline", async () => {
		const injector = seededInjector();
		const harness = startHarness({
			injector,
			requestTimeoutMs: 50,
			captureTimeoutMs: 1_000,
		});
		const style =
			document.querySelector<HTMLStyleElement>(OWNED_STYLE_SELECTOR);

		const pending = harness.runtime.send(
			request("capture_prepare", { disableRedesign: true }, "prep-1"),
		);
		await settle();

		harness.timers.advance(50);
		const response = await pending;

		expect(response.ok).toBe(false);
		if (!response.ok) {
			expect(response.error.code).toBe("REQUEST_TIMEOUT");
		}

		// The later barrier deadline still releases the temporary controls.
		expect(style?.disabled).toBe(true);
		harness.timers.advance(1_000);
		await settle();
		expect(style?.disabled).toBe(false);
		expect(injector.captureSuppressed).toBe(false);

		harness.dispose();
	});

	it("works without a registered widget hook", async () => {
		document.body.innerHTML = "<div id='page'>unchanged</div>";
		const harness = startHarness();
		expect(harness.hooks.size).toBe(0);

		const pending = harness.runtime.send(
			request("capture_prepare", { disableRedesign: true }, "prep-1"),
		);
		await settle();
		harness.frames.flush();
		await settle();
		harness.frames.flush();

		const response = await pending;
		expect(response.ok).toBe(true);
		// Capture controls never hide or rewrite arbitrary page elements.
		expect(document.body.innerHTML).toBe('<div id="page">unchanged</div>');

		harness.dispose();
	});
});
