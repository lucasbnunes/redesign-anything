import { describe, expect, it } from "vitest";
import { ContentClient } from "./content-client";
import {
	CAPTURE_MIN_INTERVAL_MS,
	CAPTURE_SETTLE_MS,
	decodePngDataUrl,
	ScreenshotService,
} from "./screenshot-service";
import { BrowserTargetResolver } from "./target-resolver";
import {
	contentEnvelope,
	contentErrorEnvelope,
	defaultContentResults,
	FakeBrowserTabs,
	type FakeTab,
	flushMicrotasks,
	ManualClock,
	TINY_PNG_BASE64,
} from "./test/browser-fakes";

interface CapturedRequest {
	requestId: string;
	operation: string;
	params: unknown;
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

interface HarnessOptions {
	tabs?: FakeBrowserTabs;
	channel?: (tabId: number, request: CapturedRequest) => Promise<unknown>;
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
					url: "https://example.test/other",
					active: false,
				}),
			],
			{ now: clock.now },
		);
	const requests: CapturedRequest[] = [];
	const respond =
		options.channel ??
		(async (_tabId, request) => {
			const results = defaultContentResults();
			const result = results[request.operation];
			return result === undefined
				? contentErrorEnvelope(
						request.requestId,
						"UNSUPPORTED_OPERATION",
						"Unsupported operation",
					)
				: contentEnvelope(request.requestId, result);
		});
	const content = new ContentClient({
		sendMessage: (tabId, raw) => {
			const request = raw as CapturedRequest;
			requests.push(request);
			return respond(tabId, request);
		},
		clock,
	});
	const resolver = new BrowserTargetResolver(tabs);
	const service = new ScreenshotService({
		resolver,
		tabs,
		windows: tabs.windows,
		content,
		clock,
		now: clock.now,
	});
	return { clock, content, requests, service, tabs };
}

function restores(requests: CapturedRequest[]): CapturedRequest[] {
	return requests.filter((request) => request.operation === "capture_restore");
}

function prepares(requests: CapturedRequest[]): CapturedRequest[] {
	return requests.filter((request) => request.operation === "capture_prepare");
}

describe("decodePngDataUrl", () => {
	it("returns only the base64 payload and MIME type", () => {
		expect(
			decodePngDataUrl(`data:image/png;base64,${TINY_PNG_BASE64}`),
		).toEqual({ data: TINY_PNG_BASE64, mimeType: "image/png" });
	});

	it("rejects a JPEG or truncated payload", () => {
		expect(() => decodePngDataUrl("data:image/jpeg;base64,abcd")).toThrow(
			/png/i,
		);
		expect(() => decodePngDataUrl("data:image/png;base64,abcd")).toThrow(
			/png/i,
		);
		expect(() => decodePngDataUrl(undefined)).toThrow(/png/i);
	});
});

describe("ScreenshotService", () => {
	it("serializes concurrent targets and keeps 550 ms between capture starts", async () => {
		const harness = createHarness();
		const { clock, service, tabs, requests } = harness;

		const first = service.capture({ tabId: 2, disableRedesign: false });
		const second = service.capture({ tabId: 1, disableRedesign: false });

		await flushMicrotasks();
		// First job: activate tab 2 and settle for 50 ms.
		await clock.advance(CAPTURE_SETTLE_MS);
		await flushMicrotasks();
		// Second job: wait out the remaining quota interval.
		await clock.advance(CAPTURE_MIN_INTERVAL_MS);
		await flushMicrotasks();

		await expect(first).resolves.toMatchObject({
			operation: "capture_screenshot",
		});
		await expect(second).resolves.toMatchObject({
			operation: "capture_screenshot",
		});

		expect(tabs.updates).toEqual([
			{ tabId: 2, properties: { active: true } },
			{ tabId: 1, properties: { active: true } },
		]);
		expect(tabs.captures).toHaveLength(2);
		expect(tabs.captures[0]?.startedAt).toBe(CAPTURE_SETTLE_MS);
		expect(tabs.captures[1]?.startedAt).toBe(
			CAPTURE_SETTLE_MS + CAPTURE_MIN_INTERVAL_MS,
		);
		expect(prepares(requests)).toHaveLength(2);
		expect(restores(requests)).toHaveLength(2);
	});

	it("does not activate an already active target", async () => {
		const { service, tabs } = createHarness();

		const result = await service.capture({ tabId: 1, disableRedesign: false });

		expect(result).toEqual({
			operation: "capture_screenshot",
			data: TINY_PNG_BASE64,
			mimeType: "image/png",
		});
		expect(tabs.updates).toEqual([]);
		expect(tabs.captures).toHaveLength(1);
		expect(tabs.captures[0]?.startedAt).toBe(0);
	});

	it("rejects a minimized target window before touching any state", async () => {
		const { clock, service, tabs, requests } = createHarness();
		tabs.windowStates.set(1, "minimized");

		const pending = service.capture({ tabId: 2, disableRedesign: false });
		const error = await pending.then(
			() => {
				throw new Error("Expected the capture to be rejected");
			},
			(failure: unknown) => failure,
		);

		expect(error).toMatchObject({ code: "capture_target_hidden" });
		const message = (error as { message: string }).message;
		expect(message).toContain("minimized");
		expect(message).toContain("Show the window");
		expect(message).toContain("No page or tab state was changed");

		expect(tabs.updates).toEqual([]);
		expect(tabs.captures).toEqual([]);
		expect(requests).toEqual([]);
		expect(clock.pending).toBe(0);
	});

	it("rejects a tab Chrome reports as not visible", async () => {
		const { service, tabs, requests } = createHarness();
		const target = tabs.tabs.find((tab) => tab.id === 2);
		expect(target).toBeDefined();
		if (target !== undefined) {
			target.visible = false;
		}

		const error = await service
			.capture({ tabId: 2, disableRedesign: false })
			.then(
				() => {
					throw new Error("Expected the capture to be rejected");
				},
				(failure: unknown) => failure,
			);

		expect(error).toMatchObject({ code: "capture_target_hidden" });
		expect((error as { message: string }).message).toContain("not visible");
		expect(tabs.updates).toEqual([]);
		expect(tabs.captures).toEqual([]);
		expect(requests).toEqual([]);
	});

	it("captures a visible but unfocused target through the existing path", async () => {
		const { clock, service, tabs } = createHarness();
		tabs.windowStates.set(1, "normal");

		const pending = service.capture({ tabId: 2, disableRedesign: false });
		await flushMicrotasks();
		await clock.advance(CAPTURE_SETTLE_MS);
		await flushMicrotasks();
		const result = await pending;

		expect(result.operation).toBe("capture_screenshot");
		expect(tabs.updates).toEqual([
			{ tabId: 2, properties: { active: true } },
			{ tabId: 1, properties: { active: true } },
		]);
		expect(tabs.captures).toHaveLength(1);
	});

	it("does not consume a quota slot when preparation fails", async () => {
		const harness = createHarness({
			channel: async (tabId, request) => {
				if (tabId === 2 && request.operation === "capture_prepare") {
					return contentErrorEnvelope(
						request.requestId,
						"CAPTURE_TIMEOUT",
						"The page did not finish two animation frames in time",
					);
				}
				const results = defaultContentResults();
				return contentEnvelope(
					request.requestId,
					results[request.operation] ?? { restored: true },
				);
			},
		});
		const { clock, service, tabs, requests } = harness;

		const failed = service.capture({ tabId: 2, disableRedesign: false });
		const guarded = failed.catch((error: unknown) => error);
		await flushMicrotasks();
		await clock.advance(CAPTURE_SETTLE_MS);
		await flushMicrotasks();
		const failure = await guarded;

		expect(failure).toMatchObject({ code: "capture_timeout" });
		expect(tabs.captures).toEqual([]);
		expect(clock.pending).toBe(0);

		// The next capture is not delayed by a slot the failure never used.
		const result = await service.capture({ tabId: 1, disableRedesign: false });

		expect(result.operation).toBe("capture_screenshot");
		expect(tabs.captures).toHaveLength(1);
		expect(tabs.captures[0]?.startedAt).toBe(CAPTURE_SETTLE_MS);
		expect(restores(requests)).toHaveLength(2);
	});

	it("restores page state and the prior active tab after a capture failure", async () => {
		const { clock, service, tabs, requests } = createHarness();
		tabs.captureError = new Error("capture rejected");

		const pending = service.capture({ tabId: 2, disableRedesign: true });
		const guarded = pending.catch((error: unknown) => error);
		await flushMicrotasks();
		await clock.advance(CAPTURE_SETTLE_MS);
		await flushMicrotasks();
		const error = await guarded;

		expect(error).toMatchObject({ code: "capture_failed" });
		expect(typeof (error as { message?: string }).message).toBe("string");
		expect((error as { message: string }).message).toContain(
			"capture rejected",
		);
		const prepare = prepares(requests)[0];
		const restore = restores(requests)[0];
		expect(prepare?.params).toEqual({ disableRedesign: true });
		expect(restore?.params).toEqual({
			prepareRequestId: prepare?.requestId,
		});
		expect(tabs.updates).toEqual([
			{ tabId: 2, properties: { active: true } },
			{ tabId: 1, properties: { active: true } },
		]);
	});

	it("fails a stuck paint barrier and still restores state", async () => {
		const harness = createHarness({
			channel: async (_tabId, request) => {
				if (request.operation === "capture_prepare") {
					return new Promise<unknown>(() => undefined);
				}
				return contentEnvelope(request.requestId, { restored: true });
			},
		});
		const { clock, service, tabs, requests } = harness;

		const pending = service.capture({ tabId: 2, disableRedesign: false });
		const guarded = pending.catch((error: unknown) => error);
		await flushMicrotasks();
		await clock.advance(CAPTURE_SETTLE_MS);
		await flushMicrotasks();
		await clock.advance(10_000);
		await flushMicrotasks();
		const error = await guarded;

		expect(error).toMatchObject({ code: "request_timeout" });
		expect(tabs.captures).toEqual([]);
		expect(restores(requests)).toHaveLength(1);
		expect(tabs.updates.at(-1)).toEqual({
			tabId: 1,
			properties: { active: true },
		});
	});

	it("releases a capture whose acknowledgement arrives after the deadline", async () => {
		let latePrepare: (() => void) | null = null;
		const harness = createHarness({
			channel: async (_tabId, request) => {
				if (request.operation === "capture_prepare") {
					return new Promise<unknown>((resolve) => {
						latePrepare = () => {
							resolve(
								contentEnvelope(request.requestId, {
									prepared: true,
									suppressed: true,
								}),
							);
						};
					});
				}
				return contentEnvelope(request.requestId, { restored: true });
			},
		});
		const { clock, service, requests } = harness;

		const pending = service.capture({ tabId: 1, disableRedesign: true });
		const guarded = pending.catch((error: unknown) => error);
		await flushMicrotasks();
		await clock.advance(10_000);
		await flushMicrotasks();
		const error = await guarded;

		expect(error).toMatchObject({ code: "request_timeout" });
		expect(restores(requests)).toHaveLength(1);
		const prepareId = prepares(requests)[0]?.requestId;

		const settle = latePrepare as (() => void) | null;
		expect(settle).not.toBeNull();
		settle?.();
		await flushMicrotasks();

		const lateRestores = restores(requests).filter(
			(request) =>
				(request.params as { prepareRequestId?: string }).prepareRequestId ===
				prepareId,
		);
		expect(lateRestores).toHaveLength(2);
	});

	it("fails without capturing when the target disappears before activation", async () => {
		const { clock, service, tabs, requests } = createHarness();
		tabs.update = async () => {
			throw new Error("No tab with id: 2");
		};

		const pending = service.capture({ tabId: 2, disableRedesign: false });
		const guarded = pending.catch((error: unknown) => error);
		await flushMicrotasks();
		const error = await guarded;

		expect(error).toMatchObject({ code: "target_unavailable" });
		expect(tabs.captures).toEqual([]);
		expect(clock.pending).toBe(0);
		expect(prepares(requests)).toEqual([]);
	});

	it("restores page state without selecting another tab when the original tab is gone", async () => {
		const { clock, service, tabs, requests } = createHarness();
		const originalCapture = tabs.captureVisibleTab.bind(tabs);
		tabs.captureVisibleTab = async (windowId, options) => {
			const raw = await originalCapture(windowId, options);
			// The user closes the previously active tab during the capture.
			tabs.tabs = tabs.tabs.filter((tab) => tab.id !== 1);
			return raw;
		};

		const pending = service.capture({ tabId: 2, disableRedesign: false });
		await flushMicrotasks();
		await clock.advance(CAPTURE_SETTLE_MS);
		await flushMicrotasks();
		const result = await pending;

		expect(result.operation).toBe("capture_screenshot");
		expect(tabs.updates).toEqual([{ tabId: 2, properties: { active: true } }]);
		expect(restores(requests)).toHaveLength(1);
	});
});
