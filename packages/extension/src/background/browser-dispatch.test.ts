import { PROTOCOL_VERSION, type StyleRule } from "@redesign-anything/shared";
import { describe, expect, it } from "vitest";
import { createBrowserDispatcher } from "./browser-dispatch";
import { ContentClient } from "./content-client";
import { ScreenshotService } from "./screenshot-service";
import { RulesStorageAdapter } from "./storage";
import { BrowserTargetResolver } from "./target-resolver";
import {
	contentErrorEnvelope,
	DeferredContentChannel,
	FakeBrowserTabs,
	type FakeTab,
	flushMicrotasks,
	ManualClock,
	scriptedContentChannel,
	TINY_PNG_BASE64,
} from "./test/browser-fakes";
import { FakeChrome } from "./test/fakes";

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
		url: "https://example.test/page",
		title: "Example",
		active: true,
		...overrides,
	};
}

function browserRequest(
	operation: string,
	params: unknown,
	requestId = "request-1",
): Record<string, unknown> {
	return {
		protocolVersion: PROTOCOL_VERSION,
		type: "browser-request",
		requestId,
		operation,
		params,
	};
}

interface HarnessOptions {
	tabs?: FakeBrowserTabs;
	rules?: StyleRule[];
	channel?: {
		handler(tabId: number, message: unknown): Promise<unknown>;
	};
}

function createHarness(options: HarnessOptions = {}) {
	const clock = new ManualClock();
	const tabs =
		options.tabs ??
		new FakeBrowserTabs(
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
	const chrome = new FakeChrome({ rules: options.rules ?? [] });
	const channel = options.channel ?? scriptedContentChannel();
	const content = new ContentClient({
		sendMessage: (tabId, message) => channel.handler(tabId, message),
		clock,
	});
	const resolver = new BrowserTargetResolver(tabs);
	const screenshots = new ScreenshotService({
		resolver,
		tabs,
		windows: tabs.windows,
		content,
		clock,
		now: clock.now,
	});
	const dispatcher = createBrowserDispatcher({
		tabs,
		storage: new RulesStorageAdapter(chrome),
		resolver,
		content,
		screenshots,
	});
	return { chrome, clock, content, dispatcher, screenshots, tabs };
}

describe("browser request dispatch", () => {
	it("routes inspect_dom to the explicit tab and validates the result", async () => {
		const channel = scriptedContentChannel();
		const { dispatcher } = createHarness({ channel });

		const response = await dispatcher.handle(
			browserRequest("inspect_dom", { tabId: 2 }),
		);

		expect(response).toMatchObject({
			protocolVersion: PROTOCOL_VERSION,
			type: "browser-response",
			requestId: "request-1",
			ok: true,
			result: { operation: "inspect_dom" },
		});
		expect(channel.requests).toHaveLength(1);
		expect(channel.requests[0]?.tabId).toBe(2);
		expect(channel.requests[0]?.operation).toBe("inspect_dom");
	});

	it("routes get_computed_styles to the active tab by default", async () => {
		const channel = scriptedContentChannel();
		const { dispatcher } = createHarness({ channel });

		const response = await dispatcher.handle(
			browserRequest("get_computed_styles", { selector: "body" }),
		);

		expect(response).toMatchObject({
			ok: true,
			result: { operation: "get_computed_styles", matches: [] },
		});
		expect(channel.requests[0]?.tabId).toBe(1);
		expect(channel.requests[0]?.operation).toBe("get_computed_styles");
	});

	it("answers list_tabs without contacting a page", async () => {
		const channel = scriptedContentChannel();
		const { dispatcher, tabs } = createHarness({
			channel,
			rules: [makeRule()],
		});

		const response = await dispatcher.handle(browserRequest("list_tabs", {}));

		expect(response).toMatchObject({
			ok: true,
			result: {
				operation: "list_tabs",
				tabs: [
					expect.objectContaining({
						tabId: 1,
						matchedRuleIds: ["rule-a"],
					}),
					expect.objectContaining({ tabId: 2, matchedRuleIds: [] }),
				],
			},
		});
		expect(tabs.messages).toEqual([]);
	});

	it("routes capture_screenshot through the screenshot service", async () => {
		const { dispatcher, tabs, clock } = createHarness();

		const pending = dispatcher.handle(
			browserRequest("capture_screenshot", { tabId: 2 }),
		);
		await flushMicrotasks();
		// Activate the background target and wait for the settle delay.
		await clock.advance(50);
		const response = await pending;

		expect(response).toMatchObject({
			ok: true,
			result: {
				operation: "capture_screenshot",
				data: TINY_PNG_BASE64,
				mimeType: "image/png",
			},
		});
		expect(tabs.captures).toHaveLength(1);
	});

	it("returns capture_target_hidden with the full message to the dispatch caller", async () => {
		const { dispatcher, tabs } = createHarness();
		tabs.windowStates.set(1, "minimized");

		const response = await dispatcher.handle(
			browserRequest("capture_screenshot", { tabId: 2 }),
		);

		expect(response).toMatchObject({
			ok: false,
			requestId: "request-1",
			error: { code: "capture_target_hidden" },
		});
		const message = (response as { error: { message: string } }).error.message;
		expect(message).toContain("minimized");
		expect(message).toContain("Show the window");
		expect(message).toContain("No page or tab state was changed");
		expect(tabs.updates).toEqual([]);
		expect(tabs.captures).toEqual([]);
	});

	it("rejects an unknown operation with a structured error", async () => {
		const { dispatcher, tabs } = createHarness();

		const response = await dispatcher.handle(
			browserRequest("delete_everything", {}),
		);

		expect(response).toMatchObject({
			ok: false,
			error: { code: "invalid_request" },
		});
		expect(tabs.messages).toEqual([]);
	});

	it("rejects a malformed payload before touching a tab", async () => {
		const { dispatcher, tabs } = createHarness();

		const response = await dispatcher.handle(
			browserRequest("inspect_dom", { tabId: "2" }),
		);

		expect(response).toMatchObject({
			ok: false,
			requestId: "request-1",
			error: { code: "invalid_request" },
		});
		expect(tabs.messages).toEqual([]);
	});

	it("returns null when no request ID can be recovered", async () => {
		const { dispatcher } = createHarness();

		await expect(
			dispatcher.handle({ type: "browser-request", operation: "list_tabs" }),
		).resolves.toBeNull();
	});

	it("reports a disconnected content listener", async () => {
		const { dispatcher } = createHarness({
			channel: {
				async handler() {
					throw new Error(
						"Could not establish connection. Receiving end does not exist.",
					);
				},
			},
		});

		const response = await dispatcher.handle(
			browserRequest("inspect_dom", { tabId: 1 }),
		);

		expect(response).toMatchObject({
			ok: false,
			error: { code: "listener_unavailable" },
		});
	});

	it("rejects a response that repeats a different request ID", async () => {
		const channel = {
			async handler() {
				return {
					type: "redesign-anything:content-response",
					requestId: "someone-else",
					ok: true,
					result: {
						operation: "inspect_dom",
						root: { tag: "body", classes: [], children: [] },
						truncated: false,
					},
				};
			},
		};
		const { dispatcher } = createHarness({ channel });

		const response = await dispatcher.handle(
			browserRequest("inspect_dom", { tabId: 1 }),
		);

		expect(response).toMatchObject({
			ok: false,
			error: { code: "invalid_response" },
		});
	});

	it("rejects an invalid content result", async () => {
		const channel = scriptedContentChannel({
			inspect_dom: {
				operation: "inspect_dom",
				root: { tag: "1invalid", classes: [], children: [] },
				truncated: false,
			},
		});
		const { dispatcher } = createHarness({ channel });

		const response = await dispatcher.handle(
			browserRequest("inspect_dom", { tabId: 1 }),
		);

		expect(response).toMatchObject({
			ok: false,
			error: { code: "invalid_response" },
		});
	});

	it("maps a content error code to a stable browser error", async () => {
		const channel = {
			async handler(_tabId: number, raw: unknown) {
				const message = raw as { requestId: string };
				return contentErrorEnvelope(
					message.requestId,
					"CAPTURE_TIMEOUT",
					"The page did not paint in time",
				);
			},
		};
		const { dispatcher } = createHarness({ channel });

		const response = await dispatcher.handle(
			browserRequest("inspect_dom", { tabId: 1 }),
		);

		expect(response).toMatchObject({
			ok: false,
			error: { code: "capture_timeout" },
		});
	});

	it("never lets a late response satisfy a later request", async () => {
		const channel = new DeferredContentChannel();
		const { dispatcher, clock } = createHarness({ channel });

		const first = dispatcher.handle(
			browserRequest("inspect_dom", { tabId: 1 }, "request-a"),
		);
		await flushMicrotasks();
		await clock.advance(10_000);
		const firstResponse = await first;
		expect(firstResponse).toMatchObject({
			ok: false,
			requestId: "request-a",
			error: { code: "request_timeout" },
		});

		const second = dispatcher.handle(
			browserRequest("inspect_dom", { tabId: 1 }, "request-b"),
		);
		await flushMicrotasks();
		expect(channel.pending).toHaveLength(2);

		// The first page answers after its own deadline.
		channel.at(0).settle({
			operation: "inspect_dom",
			root: { tag: "section", classes: [], children: [] },
			truncated: false,
		});
		await flushMicrotasks();

		channel.at(1).settle({
			operation: "inspect_dom",
			root: { tag: "main", classes: [], children: [] },
			truncated: false,
		});
		const secondResponse = await second;

		expect(secondResponse).toMatchObject({
			ok: true,
			requestId: "request-b",
			result: {
				root: { tag: "main" },
			},
		});
	});
});
