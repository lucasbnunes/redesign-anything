/**
 * Side Panel component tests.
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
	CSS_PREVIEWS_STORAGE_KEY,
	createSidePanelChromeAdapter,
	PAUSED_ORIGINS_STORAGE_KEY,
	RULES_STORAGE_KEY,
} from "../lib/chrome-adapter";
import {
	connectionStatusResponse,
	deferred,
	FakeSidePanelChrome,
	FakeUserControlBridge,
	failureResponse,
	makeRule,
	setRuleEnabledResponse,
} from "./fakes";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const URL = "https://example.test/page";
const ORIGIN = "https://example.test";

interface Harness {
	chrome: FakeSidePanelChrome;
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
	tab: FakeSidePanelChrome["tab"] = { id: 7, active: true, url: URL },
): FakeSidePanelChrome {
	return new FakeSidePanelChrome({
		tab,
		data: {
			[RULES_STORAGE_KEY]: rules,
			[PAUSED_ORIGINS_STORAGE_KEY]: [],
			[CSS_PREVIEWS_STORAGE_KEY]: {},
		},
	});
}

async function flush(): Promise<void> {
	await act(async () => {
		await new Promise<void>((resolve) => setTimeout(resolve, 0));
	});
}

async function mount(
	chrome: FakeSidePanelChrome = chromeWith(),
	bridge: FakeUserControlBridge = new FakeUserControlBridge(),
	options: {
		statusPollIntervalMs?: number;
		onCreateRule?: () => void;
	} = {},
): Promise<Harness> {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);

	await act(async () => {
		root.render(
			createElement(App, {
				bridge,
				adapter: createSidePanelChromeAdapter({ chrome }),
				statusPollIntervalMs: options.statusPollIntervalMs ?? 1_500,
				...(options.onCreateRule === undefined
					? {}
					: { onCreateRule: options.onCreateRule }),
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

function queryButton(
	container: HTMLElement,
	name: string,
): HTMLButtonElement | null {
	return container.querySelector<HTMLButtonElement>(
		`button[aria-label="${name}"]`,
	);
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

function alertText(container: HTMLElement): string {
	return container.querySelector('[role="alert"]')?.textContent ?? "";
}

function groupLabels(container: HTMLElement): string[] {
	return Array.from(container.querySelectorAll("section h2")).map(
		(element) => element.textContent ?? "",
	);
}

function rowNames(container: HTMLElement): string[] {
	return Array.from(container.querySelectorAll("ul li p:first-child")).map(
		(element) => element.textContent ?? "",
	);
}

function matchingRows(container: HTMLElement): Element[] {
	return Array.from(container.querySelectorAll('[data-matching="true"]'));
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
});

describe("grouped rule list", () => {
	it("renders every non-deleted rule with its group, pattern, and enabled state", async () => {
		const regexPattern = "^https://example\\.test/";
		const chrome = chromeWith([
			rule("Homepage accent"),
			rule("Draft rule", {
				id: "rule-b",
				enabled: false,
				urlPattern: "https://example.test/page*",
			}),
			rule("Regex rule", {
				id: "rule-c",
				urlPattern: regexPattern,
				patternType: "regex",
			}),
			rule("Deleted rule", {
				id: "rule-d",
				deletedAt: 1_700_000_000_500,
			}),
			rule("Other site", {
				id: "rule-e",
				urlPattern: "https://other.test/*",
			}),
		]);

		const { container } = await mount(chrome);

		expect(groupLabels(container)).toEqual([
			regexPattern,
			"example.test",
			"other.test",
		]);
		expect(rowNames(container)).toEqual([
			"Regex rule",
			"Homepage accent",
			"Draft rule",
			"Other site",
		]);
		expect(container.textContent).toContain("https://example.test/page*");
		expect(container.textContent).toContain("Disabled");
		expect(container.textContent).toContain("Enabled");
		expect(toggle(container, "Enable Homepage accent").checked).toBe(true);
		expect(toggle(container, "Enable Draft rule").checked).toBe(false);
		expect(container.textContent).toContain("4 rules");
	});

	it("highlights only the rules matching the active tab", async () => {
		const chrome = chromeWith([
			rule("Homepage accent"),
			rule("Draft rule", {
				id: "rule-b",
				enabled: false,
				urlPattern: "https://example.test/page*",
			}),
			rule("Other site", {
				id: "rule-c",
				urlPattern: "https://other.test/*",
			}),
		]);

		const { container } = await mount(chrome);

		expect(
			matchingRows(container).map(
				(element) => element.querySelector("p")?.textContent,
			),
		).toEqual(["Homepage accent", "Draft rule"]);
		expect(container.textContent).toContain("Matches this page");
		expect(container.textContent).toContain(ORIGIN);
	});

	it("follows an active-tab change while the panel stays open", async () => {
		const chrome = chromeWith([
			rule("Homepage accent"),
			rule("Other site", {
				id: "rule-b",
				urlPattern: "https://other.test/*",
			}),
		]);

		const { container } = await mount(chrome);
		expect(rowNames(container)).toEqual(["Homepage accent", "Other site"]);
		expect(matchingRows(container)).toHaveLength(1);

		chrome.activate({ id: 8, active: true, url: "https://other.test/page" });
		await flush();

		expect(matchingRows(container)).toHaveLength(1);
		expect(matchingRows(container)[0]?.querySelector("p")?.textContent).toBe(
			"Other site",
		);
		expect(container.textContent).toContain("https://other.test");
	});

	it("refreshes the list after an external storage change", async () => {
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

		expect(rowNames(container)).toEqual(["Renamed rule"]);
		expect(toggle(container, "Enable Renamed rule").checked).toBe(false);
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

		expect(toggle(container, "Enable Fixture rule").checked).toBe(false);
		expect(toggle(container, "Enable Fixture rule").disabled).toBe(false);
		expect(container.textContent).toContain("Disabled");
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

describe("empty, unavailable, and failure states", () => {
	it("shows the empty state with the creation action available", async () => {
		const chrome = chromeWith([]);
		let created = 0;

		const { container } = await mount(chrome, new FakeUserControlBridge(), {
			onCreateRule: () => {
				created += 1;
			},
		});

		expect(container.textContent).toContain(
			"No rules yet. Create a rule to get started.",
		);
		expect(queryButton(container, "New rule")).not.toBeNull();

		await act(async () => {
			button(container, "New rule").click();
		});
		expect(created).toBe(1);
	});

	it("keeps the creation affordance visible but inert without a handler", async () => {
		const { container } = await mount(chromeWith([]));

		expect(button(container, "New rule").disabled).toBe(true);
	});

	it("explains an unavailable page context and keeps the list usable", async () => {
		const chrome = chromeWith([rule()], {
			id: 5,
			active: true,
			url: "chrome://settings",
		});
		const bridge = new FakeUserControlBridge();

		const { container } = await mount(chrome, bridge);

		expect(container.textContent).toContain("This page cannot be controlled");
		expect(matchingRows(container)).toHaveLength(0);
		expect(rowNames(container)).toEqual(["Fixture rule"]);
		expect(toggle(container, "Enable Fixture rule").disabled).toBe(false);
	});

	it("shows a bounded error and recovers when the retry succeeds", async () => {
		const chrome = chromeWith([rule()]);
		chrome.storageError = "Storage is unavailable for testing";

		const { container } = await mount(chrome);

		expect(alertText(container)).toContain(
			"Storage is unavailable for testing",
		);
		expect(button(container, "Retry loading rules").disabled).toBe(false);

		chrome.storageError = null;
		await act(async () => {
			button(container, "Retry loading rules").click();
		});
		await flush();

		expect(alertText(container)).toBe("");
		expect(rowNames(container)).toEqual(["Fixture rule"]);
		expect(queryButton(container, "Retry loading rules")).toBeNull();
	});
});
