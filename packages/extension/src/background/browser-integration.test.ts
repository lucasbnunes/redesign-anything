import { PROTOCOL_VERSION, type StyleRule } from "@redesign-anything/shared";
import { beforeAll, describe, expect, it } from "vitest";
import {
	OWNED_STYLE_SELECTOR,
	StyleInjector,
	WidgetCaptureHooks,
} from "../content/injector";
import {
	type ContentResponseMessage,
	type ContentRuntimeListener,
	startContentMessageListener,
} from "../content/messages";
import { createBrowserRuntime } from "./browser-runtime";
import { createSyncController } from "./sync-controller";
import {
	FakeBrowserTabs,
	type FakeTab,
	flushMicrotasks,
	flushTasks,
	ManualClock,
	scriptedContentChannel,
	TINY_PNG_BASE64,
} from "./test/browser-fakes";
import {
	createSocketHarness,
	FakeChrome,
	type FakeWebSocket,
} from "./test/fakes";

const PAGE_URL = "https://example.test/page";
const BASE_TIME = 1_700_000_000_000;

function makeRule(overrides: Partial<StyleRule> = {}): StyleRule {
	return {
		id: "rule-a",
		name: "Fixture rule",
		urlPattern: "https://example.test/*",
		patternType: "glob",
		css: "body { color: red; }",
		enabled: true,
		version: 1,
		updatedAt: BASE_TIME,
		revisions: [{ version: 1, createdAt: BASE_TIME }],
		...overrides,
	};
}

function page(overrides: Partial<FakeTab> = {}): FakeTab {
	return {
		id: 1,
		windowId: 1,
		url: PAGE_URL,
		title: "Example",
		active: true,
		...overrides,
	};
}

function browserRequest(
	operation: string,
	params: unknown,
	requestId: string,
): Record<string, unknown> {
	return {
		protocolVersion: PROTOCOL_VERSION,
		type: "browser-request",
		requestId,
		operation,
		params,
	};
}

interface SocketHarness {
	socket: FakeWebSocket;
}

async function startBackground(
	chrome: FakeChrome,
	tabs: FakeBrowserTabs,
	clock: ManualClock,
	channel: { handler(tabId: number, message: unknown): Promise<unknown> },
): Promise<SocketHarness> {
	tabs.messageHandler = channel.handler;
	const harness = createSocketHarness();
	const browser = createBrowserRuntime(
		{ storage: chrome.storage, tabs, windows: tabs.windows },
		{ clock, now: clock.now },
	);
	const controller = createSyncController({
		chrome,
		createWebSocket: harness.createWebSocket,
		clock,
		browser,
	});
	await controller.start();
	harness.latest().open();
	await flushTasks();
	return { socket: harness.latest() };
}

describe("background browser integration", () => {
	it("routes all four browser requests to the resolved tab and answers each one", async () => {
		const chrome = new FakeChrome({ rules: [makeRule()], pausedOrigins: [] });
		const clock = new ManualClock();
		const tabs = new FakeBrowserTabs(
			[
				page(),
				page({
					id: 2,
					title: "Second",
					url: "https://other.test/page",
					active: false,
				}),
			],
			{ now: clock.now },
		);
		const channel = scriptedContentChannel();
		const { socket } = await startBackground(chrome, tabs, clock, channel);

		socket.receive(browserRequest("list_tabs", {}, "list-1"));
		await flushTasks();

		socket.receive(browserRequest("inspect_dom", { tabId: 2 }, "inspect-1"));
		await flushTasks();

		socket.receive(
			browserRequest("get_computed_styles", { selector: "body" }, "styles-1"),
		);
		await flushTasks();

		socket.receive(
			browserRequest("capture_screenshot", { tabId: 2 }, "capture-1"),
		);
		await flushMicrotasks();
		await clock.advance(50);
		await flushTasks();

		const responses = socket.messagesOfType("browser-response");
		expect(responses).toHaveLength(4);
		expect(responses[0]).toMatchObject({
			requestId: "list-1",
			ok: true,
			result: {
				operation: "list_tabs",
				tabs: [
					expect.objectContaining({ tabId: 1, matchedRuleIds: ["rule-a"] }),
					expect.objectContaining({ tabId: 2, matchedRuleIds: [] }),
				],
			},
		});
		expect(responses[1]).toMatchObject({
			requestId: "inspect-1",
			ok: true,
			result: { operation: "inspect_dom" },
		});
		expect(responses[2]).toMatchObject({
			requestId: "styles-1",
			ok: true,
			result: { operation: "get_computed_styles" },
		});
		expect(responses[3]).toMatchObject({
			requestId: "capture-1",
			ok: true,
			result: {
				operation: "capture_screenshot",
				data: TINY_PNG_BASE64,
				mimeType: "image/png",
			},
		});

		expect(channel.requests.map((request) => request.operation)).toEqual([
			"inspect_dom",
			"get_computed_styles",
			"capture_prepare",
			"capture_restore",
		]);
		expect(channel.requests.map((request) => request.tabId)).toEqual([
			2, 1, 2, 2,
		]);
		expect(tabs.updates).toEqual([
			{ tabId: 2, properties: { active: true } },
			{ tabId: 1, properties: { active: true } },
		]);
		// Browser operations never write rule or pause storage.
		expect(chrome.writes).toEqual([]);
	});
});

interface ContentRuntimeHarness {
	runtime: {
		onMessage: {
			addListener(listener: ContentRuntimeListener): void;
			removeListener(listener: ContentRuntimeListener): void;
		};
	};
	/** Deliver one message to every registered listener. */
	send(message: unknown): Promise<ContentResponseMessage>;
}

function contentRuntime(): ContentRuntimeHarness {
	const listeners: ContentRuntimeListener[] = [];
	return {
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
			return new Promise<ContentResponseMessage>((resolve, reject) => {
				const listener = listeners[0];
				if (listener === undefined) {
					reject(new Error("No content listener is registered"));
					return;
				}
				const handled = listener(message, {}, (response) => {
					resolve(response as ContentResponseMessage);
				});
				if (handled !== true) {
					reject(new Error("The content listener did not answer"));
				}
			});
		},
	};
}

describe("capture failure restoration with the real content controller", () => {
	beforeAll(() => {
		document.documentElement.replaceChildren();
	});

	it("leaves no redesign, widget, rule, or pause override behind", async () => {
		const chrome = new FakeChrome({
			rules: [makeRule()],
			pausedOrigins: ["https://other.test"],
		});
		const tabs = new FakeBrowserTabs([page(), page({ id: 2, active: false })]);
		const clock = new ManualClock();
		const runtime = contentRuntime();

		const injector = new StyleInjector(document, PAGE_URL);
		injector.applyStartup([makeRule()], false, PAGE_URL);
		const widgetHooks = new WidgetCaptureHooks(window);
		const visibility: boolean[] = [];
		widgetHooks.register((visible) => {
			visibility.push(visible);
		});

		const listener = startContentMessageListener({
			injector,
			widgetHooks,
			runtime: runtime.runtime,
			document,
			requestAnimationFrame: (callback) => {
				queueMicrotask(() => {
					callback(0);
				});
				return 1;
			},
		});

		tabs.messageHandler = (_tabId, message) => runtime.send(message);

		let suppressedDuringCapture: boolean | null = null;
		let widgetVisibleDuringCapture: boolean | null = null;
		let styleDisabledDuringCapture: boolean | null = null;
		tabs.captureVisibleTab = async () => {
			const owned =
				document.querySelector<HTMLStyleElement>(OWNED_STYLE_SELECTOR);
			suppressedDuringCapture = injector.captureSuppressed;
			widgetVisibleDuringCapture = visibility.at(-1) ?? null;
			styleDisabledDuringCapture = owned?.disabled ?? null;
			throw new Error("capture rejected by Chrome");
		};

		const browser = createBrowserRuntime(
			{ storage: chrome.storage, tabs, windows: tabs.windows },
			{ clock, now: clock.now },
		);
		const pending = browser.handle(
			browserRequest(
				"capture_screenshot",
				{ tabId: 2, disableRedesign: true },
				"capture-1",
			),
		);
		const guarded = pending.catch((error: unknown) => error);
		await flushMicrotasks();
		await clock.advance(50);
		await flushMicrotasks();
		const error = await guarded;

		expect(error).toMatchObject({
			ok: false,
			error: { code: "capture_failed" },
		});
		expect(suppressedDuringCapture).toBe(true);
		expect(widgetVisibleDuringCapture).toBe(false);
		expect(styleDisabledDuringCapture).toBe(true);

		// Every temporary override is gone after completion.
		expect(injector.captureSuppressed).toBe(false);
		expect(visibility.at(-1)).toBe(true);
		const owned =
			document.querySelector<HTMLStyleElement>(OWNED_STYLE_SELECTOR);
		expect(owned?.disabled).toBe(false);
		expect(owned?.textContent).toBe("body { color: red; }");

		// Persisted rule and pause state are untouched.
		expect(chrome.writes).toEqual([]);
		expect(chrome.data.rules).toEqual([makeRule()]);
		expect(chrome.data.pausedOrigins).toEqual(["https://other.test"]);

		listener.dispose();
	});
});
