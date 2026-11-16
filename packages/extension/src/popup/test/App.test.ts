/**
 * Popup component tests.
 *
 * The real App, the real Chrome adapter, and the real state controller run
 * against structural fakes. Native DOM events drive the controls, and every
 * mutation assertion checks the bridge call instead of an optimistic render.
 */

import type { StyleRule } from "@redesign-anything/shared";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import App from "../App";
import {
	createPopupChromeAdapter,
	PAUSED_ORIGINS_STORAGE_KEY,
	RULES_STORAGE_KEY,
} from "../lib/chrome-adapter";
import {
	connectionStatusResponse,
	deferred,
	FakePopupChrome,
	FakeUserControlBridge,
	failureResponse,
	makeRule,
	reconnectResponse,
	setOriginPausedResponse,
	setRuleEnabledResponse,
} from "./fakes";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const URL = "https://example.test/page";
const ORIGIN = "https://example.test";
const ORIGIN_LABEL = "Pause redesign on this site";
const SIDE_PANEL_LABEL = "Open in Side Panel";

interface Harness {
	chrome: FakePopupChrome;
	bridge: FakeUserControlBridge;
	container: HTMLElement;
	root: Root;
}

let harnesses: Harness[] = [];

function rule(name = "Fixture rule", overrides: Partial<StyleRule> = {}) {
	return makeRule({ name, ...overrides });
}

function chromeWith(
	rules: StyleRule[] = [rule()],
	pausedOrigins: string[] = [],
	tab: FakePopupChrome["tab"] = { id: 7, active: true, url: URL },
): FakePopupChrome {
	return new FakePopupChrome({
		tab,
		data: {
			[RULES_STORAGE_KEY]: rules,
			[PAUSED_ORIGINS_STORAGE_KEY]: pausedOrigins,
		},
	});
}

async function flush(): Promise<void> {
	await act(async () => {
		await new Promise<void>((resolve) => setTimeout(resolve, 0));
	});
}

async function mount(
	chrome: FakePopupChrome = chromeWith(),
	bridge: FakeUserControlBridge = new FakeUserControlBridge(),
	statusPollIntervalMs = 1_500,
): Promise<Harness> {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);

	await act(async () => {
		root.render(
			createElement(App, {
				bridge,
				adapter: createPopupChromeAdapter({ chrome }),
				statusPollIntervalMs,
			}),
		);
	});
	await flush();

	const harness: Harness = { chrome, bridge, container, root };
	harnesses.push(harness);
	return harness;
}

function badge(container: HTMLElement): Element | null {
	return container.querySelector('header [role="status"]');
}

function button(container: HTMLElement, name: string): HTMLButtonElement {
	const element = container.querySelector<HTMLButtonElement>(
		`button[aria-label="${name}"]`,
	);
	if (element === null) {
		throw new Error(`No button named ${name}`);
	}
	return element;
}

function toggle(container: HTMLElement, name: string): HTMLInputElement {
	const element = container.querySelector<HTMLInputElement>(
		`input[role="switch"][aria-label="${name}"]`,
	);
	if (element === null) {
		throw new Error(`No switch named ${name}`);
	}
	return element;
}

function queryToggle(
	container: HTMLElement,
	name: string,
): HTMLInputElement | null {
	return container.querySelector<HTMLInputElement>(
		`input[role="switch"][aria-label="${name}"]`,
	);
}

function alertText(container: HTMLElement): string {
	return container.querySelector('[role="alert"]')?.textContent ?? "";
}

function ruleIds(container: HTMLElement): string[] {
	return Array.from(container.querySelectorAll("ul li p:first-child")).map(
		(element) => element.textContent ?? "",
	);
}

beforeEach(() => {
	document.body.replaceChildren();
});

afterEach(async () => {
	for (const harness of harnesses) {
		await act(async () => {
			harness.root.unmount();
		});
		harness.container.remove();
	}
	harnesses = [];
});

describe("connection status", () => {
	it("shows Connected when the background reports an open socket", async () => {
		const bridge = new FakeUserControlBridge();
		bridge.statusHandler = async () => connectionStatusResponse(true);

		const { container } = await mount(chromeWith(), bridge);

		expect(badge(container)?.textContent).toBe("Connected");
	});

	it("shows Offline — Local Mode and keeps local controls usable", async () => {
		const bridge = new FakeUserControlBridge();
		bridge.statusHandler = async () => connectionStatusResponse(false);

		const { container } = await mount(chromeWith(), bridge);

		expect(badge(container)?.textContent).toBe("Offline — Local Mode");
		expect(toggle(container, ORIGIN_LABEL).disabled).toBe(false);
		expect(toggle(container, "Enable Fixture rule").disabled).toBe(false);
	});

	it("updates the badge from the status poll while open", async () => {
		const bridge = new FakeUserControlBridge();
		bridge.statusHandler = async () => connectionStatusResponse(false);

		const { container } = await mount(chromeWith(), bridge, 20);
		expect(badge(container)?.textContent).toBe("Offline — Local Mode");

		bridge.statusHandler = async () => connectionStatusResponse(true);
		await act(async () => {
			await new Promise<void>((resolve) => setTimeout(resolve, 100));
		});
		expect(badge(container)?.textContent).toBe("Connected");
	});

	it("keeps the last confirmed state and reports a status query failure", async () => {
		const bridge = new FakeUserControlBridge();
		bridge.statusHandler = async () => connectionStatusResponse(true);

		const { container } = await mount(chromeWith(), bridge, 20);
		bridge.statusHandler = async () =>
			failureResponse("bridge_unavailable", "The worker is asleep");

		await act(async () => {
			await new Promise<void>((resolve) => setTimeout(resolve, 100));
		});
		expect(alertText(container)).toContain("The worker is asleep");
		expect(badge(container)?.textContent).toBe("Connected");
	});
});

describe("matching rule list", () => {
	it("lists enabled, disabled, and paused matches with patterns", async () => {
		const chrome = chromeWith(
			[
				rule("Homepage accent"),
				rule("Draft rule", {
					id: "rule-b",
					enabled: false,
					urlPattern: "https://example.test/page*",
				}),
				rule("Deleted rule", {
					id: "rule-c",
					deletedAt: 1_700_000_000_500,
				}),
				rule("Other site", {
					id: "rule-d",
					urlPattern: "https://other.test/*",
				}),
			],
			[ORIGIN],
		);

		const { container } = await mount(chrome);

		expect(ruleIds(container)).toEqual(["Homepage accent", "Draft rule"]);
		expect(container.textContent).toContain("https://example.test/page*");
		expect(container.textContent).toContain("Matching rules (2)");
		expect(toggle(container, "Enable Homepage accent").checked).toBe(true);
		expect(toggle(container, "Enable Draft rule").checked).toBe(false);
		expect(toggle(container, ORIGIN_LABEL).checked).toBe(true);
		expect(container.textContent).toContain(ORIGIN);
	});

	it("refreshes the list after a storage change", async () => {
		const { container, chrome } = await mount();

		chrome.setExternal({
			[RULES_STORAGE_KEY]: [
				rule("Renamed rule", {
					enabled: false,
					version: 2,
					updatedAt: 1_700_000_000_100,
				}),
			],
		});
		await flush();

		expect(ruleIds(container)).toEqual(["Renamed rule"]);
		expect(toggle(container, "Enable Renamed rule").checked).toBe(false);
	});

	it("follows an active-tab activation and navigation", async () => {
		const { container, chrome } = await mount();
		expect(container.textContent).toContain(ORIGIN);

		chrome.data[RULES_STORAGE_KEY] = [
			rule("Other site rule", {
				id: "rule-other",
				urlPattern: "https://other.test/*",
			}),
		];
		chrome.activate({
			id: 8,
			active: true,
			url: "https://other.test/page",
		});
		await flush();

		expect(container.textContent).toContain("https://other.test");
		expect(ruleIds(container)).toEqual(["Other site rule"]);
	});
});

describe("manual reconnect", () => {
	it("reconnects immediately, re-queries status, and keeps local controls enabled", async () => {
		const bridge = new FakeUserControlBridge();
		const gate = deferred<Awaited<ReturnType<typeof bridge.reconnect>>>();
		bridge.reconnectHandler = async () => gate.promise;

		const { container } = await mount(chromeWith(), bridge);
		expect(bridge.calls.status).toBe(1);

		await act(async () => {
			button(container, "Reconnect").click();
		});

		expect(bridge.calls.reconnect).toBe(1);
		expect(button(container, "Reconnect").disabled).toBe(true);
		expect(toggle(container, ORIGIN_LABEL).disabled).toBe(false);
		expect(toggle(container, "Enable Fixture rule").disabled).toBe(false);

		bridge.statusHandler = async () => connectionStatusResponse(true);
		await act(async () => {
			gate.resolve(reconnectResponse(false));
		});
		await flush();

		expect(bridge.calls.status).toBeGreaterThan(1);
		expect(button(container, "Reconnect").disabled).toBe(false);
		expect(badge(container)?.textContent).toBe("Connected");
	});
});

describe("rule enablement", () => {
	it("waits for the committed response and never writes a stale snapshot", async () => {
		const seeded = [
			rule("Fixture rule"),
			rule("Second rule", { id: "rule-b" }),
		];
		const chrome = chromeWith(seeded);
		const bridge = new FakeUserControlBridge();
		const gate = deferred<Awaited<ReturnType<typeof bridge.setRuleEnabled>>>();
		bridge.ruleHandler = async () => gate.promise;

		const { container } = await mount(chrome, bridge);
		const seededRules = structuredClone(chrome.data[RULES_STORAGE_KEY]);

		await act(async () => {
			toggle(container, "Enable Fixture rule").click();
		});

		expect(bridge.calls.rules).toEqual([{ ruleId: "rule-a", enabled: false }]);
		// The row waits, the other row stays usable, and nothing was written.
		expect(toggle(container, "Enable Fixture rule").checked).toBe(true);
		expect(toggle(container, "Enable Fixture rule").disabled).toBe(true);
		expect(toggle(container, "Enable Second rule").disabled).toBe(false);
		expect(chrome.data[RULES_STORAGE_KEY]).toEqual(seededRules);

		// The background commits the change, then the response settles.
		const committed: StyleRule = {
			...rule("Fixture rule"),
			enabled: false,
			version: 2,
			updatedAt: 1_700_000_000_100,
		};
		chrome.data[RULES_STORAGE_KEY] = [committed, seeded[1]];
		chrome.emitStorageChange({
			[RULES_STORAGE_KEY]: { newValue: [committed, seeded[1]] },
		});
		await act(async () => {
			gate.resolve(setRuleEnabledResponse("rule-a", false));
		});
		await flush();

		const stored = (
			chrome.data[RULES_STORAGE_KEY] as StyleRule[]
		)[0] as StyleRule;
		expect(toggle(container, "Enable Fixture rule").checked).toBe(false);
		expect(toggle(container, "Enable Fixture rule").disabled).toBe(false);
		// Only enabled, version, and updatedAt changed; no revision was added.
		expect(stored.css).toBe(seeded[0]?.css);
		expect(stored.revisions).toEqual(seeded[0]?.revisions);
		expect(stored.version).toBe(2);
	});

	it("reports a failed toggle and leaves the stored value in place", async () => {
		const chrome = chromeWith();
		const bridge = new FakeUserControlBridge();
		bridge.ruleHandler = async () =>
			failureResponse("storage_failed", "The stored rules were not written");

		const { container } = await mount(chrome, bridge);
		const before = structuredClone(chrome.data[RULES_STORAGE_KEY]);

		await act(async () => {
			toggle(container, "Enable Fixture rule").click();
		});
		await flush();

		expect(toggle(container, "Enable Fixture rule").checked).toBe(true);
		expect(toggle(container, "Enable Fixture rule").disabled).toBe(false);
		expect(alertText(container)).toContain("The stored rules were not written");
		expect(chrome.data[RULES_STORAGE_KEY]).toEqual(before);
	});
});

describe("origin pause", () => {
	it("resumes a paused origin while offline without touching rules", async () => {
		const chrome = chromeWith([rule()], [ORIGIN]);
		const bridge = new FakeUserControlBridge();
		const gate = deferred<Awaited<ReturnType<typeof bridge.setOriginPaused>>>();
		bridge.originHandler = async () => gate.promise;

		const { container } = await mount(chrome, bridge);
		const seededRules = structuredClone(chrome.data[RULES_STORAGE_KEY]);

		expect(toggle(container, ORIGIN_LABEL).checked).toBe(true);
		await act(async () => {
			toggle(container, ORIGIN_LABEL).click();
		});

		expect(bridge.calls.origins).toEqual([{ origin: ORIGIN, paused: false }]);
		expect(bridge.calls.rules).toEqual([]);
		expect(toggle(container, ORIGIN_LABEL).checked).toBe(true);
		expect(toggle(container, ORIGIN_LABEL).disabled).toBe(true);

		chrome.data[PAUSED_ORIGINS_STORAGE_KEY] = [];
		chrome.emitStorageChange({
			[PAUSED_ORIGINS_STORAGE_KEY]: { newValue: [] },
		});
		await act(async () => {
			gate.resolve(setOriginPausedResponse(ORIGIN, false));
		});
		await flush();

		expect(toggle(container, ORIGIN_LABEL).checked).toBe(false);
		expect(toggle(container, ORIGIN_LABEL).disabled).toBe(false);
		expect(chrome.data[RULES_STORAGE_KEY]).toEqual(seededRules);
		expect(badge(container)?.textContent).toBe("Offline — Local Mode");
	});
});

describe("side panel action", () => {
	it("opens the panel for the resolved tab", async () => {
		const { container, chrome } = await mount();

		await act(async () => {
			button(container, SIDE_PANEL_LABEL).click();
		});
		await flush();

		expect(chrome.sidePanelCalls).toEqual([7]);
		expect(alertText(container)).toBe("");
	});

	it("surfaces a rejected browser call without changing state", async () => {
		const chrome = chromeWith();
		chrome.sidePanelError = "This action requires a user gesture";
		const bridge = new FakeUserControlBridge();

		const { container } = await mount(chrome, bridge);
		const before = structuredClone(chrome.data);

		await act(async () => {
			button(container, SIDE_PANEL_LABEL).click();
		});
		await flush();

		expect(alertText(container)).toContain(
			"This action requires a user gesture",
		);
		expect(chrome.data).toEqual(before);
		expect(bridge.calls.origins).toEqual([]);
		expect(bridge.calls.rules).toEqual([]);
	});
});

describe("unavailable and empty states", () => {
	it("explains a restricted page and never writes anything", async () => {
		const chrome = chromeWith([rule()], [], {
			id: 5,
			active: true,
			url: "chrome://settings",
		});
		const bridge = new FakeUserControlBridge();

		const { container } = await mount(chrome, bridge);
		const before = structuredClone(chrome.data);

		expect(container.textContent).toContain("This page cannot be controlled.");
		expect(queryToggle(container, ORIGIN_LABEL)).toBeNull();
		expect(button(container, SIDE_PANEL_LABEL).disabled).toBe(true);

		await act(async () => {
			button(container, SIDE_PANEL_LABEL).click();
		});
		await flush();

		expect(chrome.sidePanelCalls).toEqual([]);
		expect(chrome.data).toEqual(before);
		expect(bridge.calls.origins).toEqual([]);
		expect(bridge.calls.rules).toEqual([]);
	});

	it("explains a missing active tab", async () => {
		const { container } = await mount(chromeWith([rule()], [], null));

		expect(container.textContent).toContain("This page cannot be controlled.");
		expect(queryToggle(container, ORIGIN_LABEL)).toBeNull();
	});

	it("keeps origin and Side Panel controls usable with no matching rule", async () => {
		const chrome = chromeWith([
			rule("Other site", {
				id: "rule-other",
				urlPattern: "https://other.test/*",
			}),
		]);

		const { container } = await mount(chrome);

		expect(container.textContent).toContain(
			"No rules match this page. Use an MCP agent to create one.",
		);
		expect(toggle(container, ORIGIN_LABEL).disabled).toBe(false);
		expect(button(container, SIDE_PANEL_LABEL).disabled).toBe(false);
	});
});
