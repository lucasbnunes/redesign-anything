import { describe, expect, it } from "vitest";
import { BrowserOperationError } from "./browser-errors";
import { BrowserTargetResolver, isInspectableUrl } from "./target-resolver";
import { FakeBrowserTabs, type FakeTab } from "./test/browser-fakes";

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

function failure(promise: Promise<unknown>): Promise<BrowserOperationError> {
	return promise.then(
		() => {
			throw new Error("Expected the request to fail");
		},
		(error: unknown) => {
			expect(error).toBeInstanceOf(BrowserOperationError);
			return error as BrowserOperationError;
		},
	);
}

describe("isInspectableUrl", () => {
	it("accepts HTTP(S) pages and rejects every restricted scheme", () => {
		expect(isInspectableUrl("https://example.test/a")).toBe(true);
		expect(isInspectableUrl("http://example.test/a")).toBe(true);
		expect(isInspectableUrl("chrome://settings")).toBe(false);
		expect(isInspectableUrl("file:///C:/tmp/page.html")).toBe(false);
		expect(isInspectableUrl("about:blank")).toBe(false);
		expect(isInspectableUrl("not a url")).toBe(false);
		expect(isInspectableUrl("")).toBe(false);
	});
});

describe("BrowserTargetResolver", () => {
	it("loads the exact explicit tab instead of the active tab", async () => {
		const tabs = new FakeBrowserTabs([
			page({ id: 1, active: true }),
			page({ id: 2, title: "Second", active: false }),
		]);
		const resolver = new BrowserTargetResolver(tabs);

		await expect(resolver.resolve(2)).resolves.toEqual({
			tabId: 2,
			windowId: 1,
			url: "https://example.test/page",
			title: "Second",
			active: false,
			visible: true,
		});
		expect(tabs.queries).toEqual([]);
	});

	it("rejects a missing explicit tab without trying another one", async () => {
		const tabs = new FakeBrowserTabs([page({ id: 1 })]);
		const resolver = new BrowserTargetResolver(tabs);

		const error = await failure(resolver.resolve(99));
		expect(error.code).toBe("target_not_found");
		expect(tabs.queries).toEqual([]);
	});

	it("rejects a restricted explicit tab", async () => {
		const tabs = new FakeBrowserTabs([
			page({ id: 1 }),
			page({ id: 2, url: "chrome://settings", active: false }),
		]);
		const resolver = new BrowserTargetResolver(tabs);

		const error = await failure(resolver.resolve(2));
		expect(error.code).toBe("target_restricted");
	});

	it("selects the active tab of the last-focused normal window by default", async () => {
		const tabs = new FakeBrowserTabs([
			page({ id: 1, windowId: 1, active: true }),
			page({ id: 2, windowId: 2, active: true, title: "Other window" }),
		]);
		tabs.lastFocusedWindowId = 2;
		const resolver = new BrowserTargetResolver(tabs);

		const target = await resolver.resolve();
		expect(target.tabId).toBe(2);
		expect(tabs.queries).toEqual([
			{ lastFocusedWindow: true, windowType: "normal" },
		]);
	});

	it("rejects a restricted active tab instead of substituting another", async () => {
		const tabs = new FakeBrowserTabs([
			page({ id: 1, url: "chrome://extensions", active: true }),
			page({ id: 2, active: false }),
		]);
		const resolver = new BrowserTargetResolver(tabs);

		const error = await failure(resolver.resolve());
		expect(error.code).toBe("target_restricted");
	});

	it("fails when the last-focused window has no active tab", async () => {
		const tabs = new FakeBrowserTabs([
			page({ id: 1, active: false }),
			page({ id: 2, active: false }),
		]);
		const resolver = new BrowserTargetResolver(tabs);

		const error = await failure(resolver.resolve());
		expect(error.code).toBe("target_unavailable");
	});

	it("fails when Chrome cannot answer the window query", async () => {
		const tabs = new FakeBrowserTabs([page()]);
		tabs.query = async () => {
			throw new Error("window closed");
		};
		const resolver = new BrowserTargetResolver(tabs);

		const error = await failure(resolver.resolve());
		expect(error.code).toBe("target_unavailable");
	});
});
