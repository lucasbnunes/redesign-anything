/**
 * Side Panel component tests.
 *
 * The real App, the real Chrome adapter, and the real state controller run
 * against structural fakes. Native DOM events drive the controls, and every
 * mutation assertion checks the bridge call instead of an optimistic render.
 */

import { StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { StyleRule } from "@redesign-anything/shared";
import { act, createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { UpsertRuleParams } from "../../user-control";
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
	deleteRuleResponse,
	FakeSidePanelChrome,
	FakeUserControlBridge,
	failureResponse,
	makeRule,
	revertRuleResponse,
	setRuleEnabledResponse,
	upsertRuleResponse,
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

async function wait(ms: number): Promise<void> {
	await act(async () => {
		await new Promise<void>((resolve) => setTimeout(resolve, ms));
	});
}

async function mount(
	chrome: FakeSidePanelChrome = chromeWith(),
	bridge: FakeUserControlBridge = new FakeUserControlBridge(),
	options: {
		statusPollIntervalMs?: number;
		previewDebounceMs?: number;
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
				previewDebounceMs: options.previewDebounceMs ?? 20,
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

function tab(container: HTMLElement, name: string): HTMLButtonElement {
	const element = container.querySelector<HTMLButtonElement>(
		`[role="tab"][aria-label="${name}"]`,
	);
	if (element === null) {
		throw new Error(`No tab named ${name}`);
	}
	return element;
}

async function chooseView(container: HTMLElement, name: string): Promise<void> {
	await act(async () => {
		tab(container, name).click();
	});
	await flush();
}

function tabPanel(container: HTMLElement): HTMLElement | null {
	return container.querySelector<HTMLElement>('[role="tabpanel"]');
}

function leaveConfirmation(container: HTMLElement): Element | null {
	return container.querySelector('fieldset[aria-label="Unsaved changes"]');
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
	return Array.from(container.querySelectorAll("ul li p[data-rule-name]")).map(
		(element) => element.textContent ?? "",
	);
}

function matchingRows(container: HTMLElement): Element[] {
	return Array.from(container.querySelectorAll('[data-matching="true"]'));
}

function input(container: HTMLElement, name: string): HTMLInputElement {
	const element = container.querySelector<HTMLInputElement>(
		`input[aria-label="${name}"]`,
	);
	if (element === null) {
		throw new Error(`No input named ${name}`);
	}
	return element;
}

/** The CodeMirror view behind the CSS editing surface. */
function cssEditor(container: HTMLElement): EditorView {
	const content = container.querySelector<HTMLElement>('[aria-label="CSS"]');
	if (content === null) {
		throw new Error("No CSS editing surface");
	}
	const view = EditorView.findFromDOM(content);
	if (view === null) {
		throw new Error("No EditorView behind the CSS editing surface");
	}
	return view;
}

/** Read the draft CSS from the editing surface. */
function cssValue(container: HTMLElement): string {
	return cssEditor(container).state.doc.toString();
}

/**
 * Replace the draft CSS through the editor state, the way a user edit lands.
 *
 * The DOM suite does not emulate keystrokes: user typing is covered in the
 * Playwright check, while this driver keeps the form-flow assertions exact.
 */
function typeCss(container: HTMLElement, value: string): void {
	const view = cssEditor(container);
	// A user edit reaches React during the dispatch. Flush it before the next
	// field in the same test step reads the draft, as a real input event does.
	flushSync(() => {
		view.dispatch({
			changes: { from: 0, to: view.state.doc.length, insert: value },
		});
	});
}

/** Count later document replacements on the current editor view. */
function countDocChanges(view: EditorView): () => number {
	let count = 0;
	view.dispatch({
		effects: StateEffect.appendConfig.of(
			EditorView.updateListener.of((update) => {
				if (update.docChanged) {
					count += 1;
				}
			}),
		),
	});
	return () => count;
}

function selectField(container: HTMLElement, name: string): HTMLSelectElement {
	const element = container.querySelector<HTMLSelectElement>(
		`select[aria-label="${name}"]`,
	);
	if (element === null) {
		throw new Error(`No select named ${name}`);
	}
	return element;
}

/**
 * Type into a controlled field the way a browser does.
 *
 * React tracks the DOM value through its own descriptor, so the test must call
 * the native setter before it dispatches the input event.
 */
function typeInto(element: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(
		HTMLInputElement.prototype,
		"value",
	)?.set;
	setter?.call(element, value);
	element.dispatchEvent(new Event("input", { bubbles: true }));
}

function chooseOption(element: HTMLSelectElement, value: string): void {
	element.value = value;
	element.dispatchEvent(new Event("change", { bubbles: true }));
}

function editorErrors(container: HTMLElement): string[] {
	return Array.from(
		container.querySelectorAll('ul[aria-label="Rule form errors"] li'),
	).map((element) => element.textContent ?? "");
}

function previewEntry(chrome: FakeSidePanelChrome): unknown {
	return chrome.data[CSS_PREVIEWS_STORAGE_KEY];
}

function previewWrites(chrome: FakeSidePanelChrome): unknown[] {
	return chrome.writes
		.filter((write) => CSS_PREVIEWS_STORAGE_KEY in write)
		.map((write) => write[CSS_PREVIEWS_STORAGE_KEY]);
}

function historyRegion(container: HTMLElement): HTMLElement | null {
	return container.querySelector<HTMLElement>(
		'[aria-label="Revision history"]',
	);
}

function revisionOptions(container: HTMLElement): string[] {
	return Array.from(
		container.querySelectorAll(
			'select[aria-label="Revision to restore"] option',
		),
	).map((element) => element.textContent ?? "");
}

/** A rule with three stored revisions, the newest carrying a summary. */
function historyRule(): StyleRule {
	return rule("Fixture rule", {
		version: 3,
		updatedAt: Date.UTC(2023, 10, 14, 12, 30),
		revisions: [
			{ version: 1, createdAt: Date.UTC(2023, 10, 14, 10, 0) },
			{
				version: 2,
				createdAt: Date.UTC(2023, 10, 14, 11, 0),
				summary: "Updated CSS",
			},
			{
				version: 3,
				createdAt: Date.UTC(2023, 10, 14, 12, 30),
				summary: "Renamed pattern",
			},
		],
	});
}

/** A bridge that reports an open leader socket and accepts reverts. */
function connectedBridge(): FakeUserControlBridge {
	const bridge = new FakeUserControlBridge();
	bridge.statusHandler = async () => connectionStatusResponse(true);
	bridge.revertHandler = async (params) =>
		revertRuleResponse((params as { ruleId: string }).ruleId);
	return bridge;
}

/** Commit one upsert into the fake storage, as the background would. */
function commitUpsert(
	chrome: FakeSidePanelChrome,
	params: UpsertRuleParams,
	version: number,
): StyleRule {
	const stored = (chrome.data[RULES_STORAGE_KEY] ?? []) as StyleRule[];
	const previous = stored.find((rule) => rule.id === params.id);
	const committed = makeRule({
		id: params.id ?? "rule-created",
		name: params.name,
		urlPattern: params.urlPattern,
		patternType: params.patternType ?? previous?.patternType ?? "urlpattern",
		css: params.css,
		enabled: params.enabled ?? previous?.enabled ?? true,
		...(params.priority === undefined ? {} : { priority: params.priority }),
		version,
		updatedAt: 1_700_000_000_000 + version,
		revisions: [{ version, createdAt: 1_700_000_000_000 + version }],
	});
	const next =
		previous === undefined
			? [...stored, committed]
			: stored.map((rule) => (rule.id === committed.id ? committed : rule));
	chrome.setExternal({ [RULES_STORAGE_KEY]: next });
	return committed;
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
		await chooseView(container, "All rules");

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
		await chooseView(container, "All rules");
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

describe("rule list navigation", () => {
	function navigationRules(): StyleRule[] {
		return [
			rule("Page match", {
				id: "rule-page",
				urlPattern: "https://example.test/page",
				patternType: "exact",
			}),
			rule("Disabled match", {
				id: "rule-disabled",
				enabled: false,
			}),
			rule("Other site", {
				id: "rule-other",
				urlPattern: "https://other.test/*",
			}),
		];
	}

	it("defaults to This page with the selected tab marked", async () => {
		const { container } = await mount(chromeWith(navigationRules()));

		const pageTab = tab(container, "This page");
		const allTab = tab(container, "All rules");

		expect(pageTab.getAttribute("aria-selected")).toBe("true");
		expect(allTab.getAttribute("aria-selected")).toBe("false");
		expect(pageTab.tabIndex).toBe(0);
		expect(allTab.tabIndex).toBe(-1);
		expect(tabPanel(container)?.getAttribute("aria-labelledby")).toBe(
			pageTab.id,
		);
		// Disabled rules are listed and cascade order is preserved.
		expect(rowNames(container)).toEqual(["Disabled match", "Page match"]);
		expect(container.textContent).toContain(ORIGIN);
		expect(container.textContent).toContain("2 rules match this page.");
		expect(button(container, "New rule").disabled).toBe(false);
	});

	it("switches between This page and All rules", async () => {
		const { container } = await mount(chromeWith(navigationRules()));

		await chooseView(container, "All rules");

		expect(tab(container, "All rules").getAttribute("aria-selected")).toBe(
			"true",
		);
		expect(tab(container, "This page").getAttribute("aria-selected")).toBe(
			"false",
		);
		expect(tab(container, "All rules").tabIndex).toBe(0);
		expect(tab(container, "This page").tabIndex).toBe(-1);
		expect(tabPanel(container)?.getAttribute("aria-labelledby")).toBe(
			tab(container, "All rules").id,
		);
		expect(rowNames(container)).toEqual([
			"Disabled match",
			"Page match",
			"Other site",
		]);
		expect(container.textContent).toContain("3 rules");

		await chooseView(container, "This page");

		expect(rowNames(container)).toEqual(["Disabled match", "Page match"]);
	});

	it("moves the tab selection with the arrow, Home, and End keys", async () => {
		const { container } = await mount(chromeWith(navigationRules()));
		const pageTab = tab(container, "This page");
		const allTab = tab(container, "All rules");

		await act(async () => {
			pageTab.dispatchEvent(
				new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
			);
		});
		expect(allTab.getAttribute("aria-selected")).toBe("true");
		expect(document.activeElement).toBe(allTab);

		await act(async () => {
			allTab.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
			);
		});
		expect(pageTab.getAttribute("aria-selected")).toBe("true");
		expect(document.activeElement).toBe(pageTab);

		await act(async () => {
			pageTab.dispatchEvent(
				new KeyboardEvent("keydown", { key: "End", bubbles: true }),
			);
		});
		expect(allTab.getAttribute("aria-selected")).toBe("true");

		await act(async () => {
			allTab.dispatchEvent(
				new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
			);
		});
		expect(pageTab.getAttribute("aria-selected")).toBe("true");
	});

	it("shows an explicit empty state when no rule matches the page", async () => {
		const chrome = chromeWith([
			rule("Other site", {
				id: "rule-other",
				urlPattern: "https://other.test/*",
			}),
		]);

		const { container } = await mount(chrome);

		expect(container.textContent).toContain("No rules match this page.");
		expect(container.textContent).toContain("0 rules match this page.");
		expect(button(container, "New rule").disabled).toBe(false);
		expect(rowNames(container)).toEqual([]);
	});

	it("keeps the selected view across storage and active-tab changes", async () => {
		const chrome = chromeWith(navigationRules());
		const { container } = await mount(chrome);

		await chooseView(container, "All rules");

		chrome.setExternal({
			[RULES_STORAGE_KEY]: [
				...navigationRules(),
				rule("Added elsewhere", {
					id: "rule-added",
					urlPattern: "https://added.test/*",
				}),
			],
		});
		await flush();

		expect(tab(container, "All rules").getAttribute("aria-selected")).toBe(
			"true",
		);
		expect(rowNames(container)).toContain("Added elsewhere");

		chrome.activate({ id: 8, active: true, url: "https://other.test/page" });
		await flush();

		expect(tab(container, "All rules").getAttribute("aria-selected")).toBe(
			"true",
		);
		expect(container.textContent).toContain("https://other.test");
		expect(rowNames(container)).toContain("Other site");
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
	it("shows the empty state and opens the create form", async () => {
		const chrome = chromeWith([]);

		const { container } = await mount(chrome);
		await chooseView(container, "All rules");

		expect(container.textContent).toContain(
			"No rules yet. Create a rule to get started.",
		);
		expect(button(container, "New rule").disabled).toBe(false);

		await act(async () => {
			button(container, "New rule").click();
		});

		expect(queryButton(container, "Save rule")).not.toBeNull();
		expect(input(container, "Rule name").value).toBe("");
		expect(selectField(container, "Pattern type").value).toBe("urlpattern");
		expect(input(container, "Rule enabled").checked).toBe(true);
		expect(container.textContent).not.toContain("No rules yet");
	});

	it("explains an unavailable page context and keeps the list usable", async () => {
		const chrome = chromeWith([rule()], {
			id: 5,
			active: true,
			url: "chrome://settings",
		});
		const bridge = new FakeUserControlBridge();

		const { container } = await mount(chrome, bridge);

		expect(container.textContent).toContain("Page context is unavailable");
		expect(container.textContent).toContain("no rules are listed here");
		expect(rowNames(container)).toEqual([]);

		await chooseView(container, "All rules");

		expect(rowNames(container)).toEqual(["Fixture rule"]);
		expect(matchingRows(container)).toHaveLength(0);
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

describe("rule create and edit form", () => {
	it("creates a rule from the form and adopts the committed record", async () => {
		const chrome = chromeWith([]);
		const bridge = new FakeUserControlBridge();
		bridge.upsertHandler = async (params) => {
			const committed = commitUpsert(chrome, params, 1);
			return upsertRuleResponse(committed);
		};

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "New rule").click();
		});
		await act(async () => {
			typeInto(input(container, "Rule name"), "Homepage accent");
			typeInto(input(container, "URL pattern"), "https://example.test/page");
			chooseOption(selectField(container, "Pattern type"), "exact");
			typeCss(container, "body { color: teal; }");
			typeInto(input(container, "Priority"), "7");
		});
		await act(async () => {
			button(container, "Save rule").click();
		});
		await flush();

		expect(bridge.calls.upserts).toEqual([
			{
				name: "Homepage accent",
				urlPattern: "https://example.test/page",
				patternType: "exact",
				css: "body { color: teal; }",
				enabled: true,
				priority: 7,
			},
		]);
		expect(bridge.calls.deletes).toEqual([]);
		expect(bridge.calls.rules).toEqual([]);
		// The committed record is read back from storage, not assumed.
		expect(rowNames(container)).toEqual(["Homepage accent"]);
		expect(queryButton(container, "Save rule")).toBeNull();
		expect(editorErrors(container)).toEqual([]);
	});

	it("rejects missing fields and an invalid pattern without calling the bridge", async () => {
		const chrome = chromeWith([]);
		const bridge = new FakeUserControlBridge();

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "New rule").click();
		});
		await act(async () => {
			button(container, "Save rule").click();
		});

		expect(editorErrors(container)).toEqual([
			"Enter a rule name.",
			"Enter a URL pattern.",
			"Enter the rule CSS.",
		]);
		expect(bridge.calls.upserts).toEqual([]);

		await act(async () => {
			typeInto(input(container, "Rule name"), "Broken pattern");
			typeInto(input(container, "URL pattern"), "(");
			chooseOption(selectField(container, "Pattern type"), "regex");
			typeCss(container, "body { color: red; }");
		});
		await act(async () => {
			button(container, "Save rule").click();
		});
		await flush();

		expect(editorErrors(container)).toEqual([
			"The regex URL pattern is not valid.",
		]);
		expect(bridge.calls.upserts).toEqual([]);
		// A create draft has no baseline version, so no preview exists either.
		expect(chrome.writes).toEqual([]);
	});

	it("saves metadata without rewriting CSS, then commits changed CSS", async () => {
		const chrome = chromeWith([rule()]);
		const bridge = new FakeUserControlBridge();
		bridge.upsertHandler = async (params) => {
			const previous = (chrome.data[RULES_STORAGE_KEY] as StyleRule[]).find(
				(stored) => stored.id === params.id,
			);
			const committed = commitUpsert(
				chrome,
				params,
				(previous?.version ?? 0) + 1,
			);
			return upsertRuleResponse(committed);
		};

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});
		await act(async () => {
			typeInto(input(container, "Rule name"), "Renamed rule");
		});
		await act(async () => {
			button(container, "Save rule").click();
		});
		await flush();

		expect(bridge.calls.upserts).toHaveLength(1);
		expect(bridge.calls.upserts[0]).toEqual({
			id: "rule-a",
			name: "Renamed rule",
			urlPattern: "https://example.test/*",
			patternType: "glob",
			css: "body { color: red; }",
			enabled: true,
		});
		// The editor stays open on the new baseline version.
		expect(container.textContent).toContain("Version 2");

		await act(async () => {
			typeCss(container, "body { color: blue; }");
		});
		await act(async () => {
			button(container, "Save rule").click();
		});
		await flush();

		expect(bridge.calls.upserts).toHaveLength(2);
		expect(bridge.calls.upserts[1]).toMatchObject({
			id: "rule-a",
			css: "body { color: blue; }",
		});
		expect(input(container, "Rule name").value).toBe("Renamed rule");
	});

	it("notices a storage change to the edited rule and refreshes the baseline", async () => {
		const chrome = chromeWith([rule()]);
		const bridge = new FakeUserControlBridge();

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});
		await act(async () => {
			typeCss(container, "body { color: green; }");
		});
		await wait(80);

		expect(previewEntry(chrome)).toEqual({
			"rule-a": { css: "body { color: green; }", baseVersion: 1 },
		});

		const external = makeRule({
			version: 2,
			updatedAt: 1_700_000_000_500,
			css: "body { color: purple; }",
		});
		await act(async () => {
			chrome.setExternal({ [RULES_STORAGE_KEY]: [external] });
		});
		await wait(80);

		const notice = container.querySelector('[data-external-change="true"]');
		expect(notice?.textContent).toContain("changed outside the editor");
		expect(container.textContent).toContain("Version 2");
		// The draft is kept and the preview follows the new baseline.
		expect(cssValue(container)).toBe("body { color: green; }");
		expect(previewEntry(chrome)).toEqual({
			"rule-a": { css: "body { color: green; }", baseVersion: 2 },
		});

		// The commit applies the draft to the latest stored record.
		bridge.upsertHandler = async (params) => {
			const committed = commitUpsert(chrome, params, 3);
			return upsertRuleResponse(committed);
		};
		await act(async () => {
			button(container, "Save rule").click();
		});
		await flush();

		expect(bridge.calls.upserts[0]).toMatchObject({
			id: "rule-a",
			css: "body { color: green; }",
		});
		expect(container.querySelector('[data-external-change="true"]')).toBeNull();
	});
});

describe("editor navigation guard", () => {
	it("closes a clean editor immediately from Back to rules", async () => {
		const chrome = chromeWith([rule()]);
		const bridge = new FakeUserControlBridge();

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});
		await act(async () => {
			button(container, "Back to rules").click();
		});
		await flush();

		expect(leaveConfirmation(container)).toBeNull();
		expect(queryButton(container, "Save rule")).toBeNull();
		expect(rowNames(container)).toEqual(["Fixture rule"]);
		expect(bridge.calls.upserts).toEqual([]);
	});

	it("asks before leaving a dirty editor from Back to rules", async () => {
		const chrome = chromeWith([rule()]);
		const bridge = new FakeUserControlBridge();

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});
		await act(async () => {
			typeCss(container, "body { color: green; }");
		});
		await wait(80);
		await act(async () => {
			button(container, "Back to rules").click();
		});

		expect(leaveConfirmation(container)).not.toBeNull();
		expect(container.textContent).toContain("discard your unsaved changes");
		expect(queryButton(container, "Save rule")).not.toBeNull();
		expect(cssValue(container)).toBe("body { color: green; }");
		expect(previewEntry(chrome)).toEqual({
			"rule-a": { css: "body { color: green; }", baseVersion: 1 },
		});
		expect(bridge.calls.upserts).toEqual([]);
	});

	it("keeps the editor, draft, and preview when leaving is cancelled", async () => {
		const chrome = chromeWith([rule()]);
		const bridge = new FakeUserControlBridge();

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});
		await act(async () => {
			typeCss(container, "body { color: teal; }");
		});
		await wait(80);
		await act(async () => {
			button(container, "Back to rules").click();
		});
		await act(async () => {
			button(container, "Keep editing").click();
		});
		await flush();

		expect(leaveConfirmation(container)).toBeNull();
		expect(queryButton(container, "Save rule")).not.toBeNull();
		expect(cssValue(container)).toBe("body { color: teal; }");
		expect(previewEntry(chrome)).toEqual({
			"rule-a": { css: "body { color: teal; }", baseVersion: 1 },
		});
		expect(bridge.calls.upserts).toEqual([]);
	});

	it("discards the draft and preview when leaving is confirmed", async () => {
		const chrome = chromeWith([rule()]);
		const bridge = new FakeUserControlBridge();

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});
		await act(async () => {
			typeCss(container, "body { color: pink; }");
		});
		await wait(80);
		await act(async () => {
			button(container, "Back to rules").click();
		});
		await act(async () => {
			button(container, "Leave without saving").click();
		});
		await flush();

		expect(leaveConfirmation(container)).toBeNull();
		expect(queryButton(container, "Save rule")).toBeNull();
		expect(rowNames(container)).toEqual(["Fixture rule"]);
		expect(previewEntry(chrome)).toEqual({});
		expect(bridge.calls.upserts).toEqual([]);
		expect(chrome.data[RULES_STORAGE_KEY]).toMatchObject([
			{ id: "rule-a", css: "body { color: red; }" },
		]);
	});

	it("routes the view tabs through the same guard", async () => {
		const chrome = chromeWith([
			rule("Fixture rule"),
			rule("Other site", {
				id: "rule-other",
				urlPattern: "https://other.test/*",
			}),
		]);
		const bridge = new FakeUserControlBridge();

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});
		await act(async () => {
			typeCss(container, "body { color: olive; }");
		});
		await wait(80);
		await chooseView(container, "All rules");

		expect(leaveConfirmation(container)).not.toBeNull();
		expect(queryButton(container, "Save rule")).not.toBeNull();
		expect(tab(container, "All rules").getAttribute("aria-selected")).toBe(
			"false",
		);
		expect(previewEntry(chrome)).toEqual({
			"rule-a": { css: "body { color: olive; }", baseVersion: 1 },
		});

		await act(async () => {
			button(container, "Keep editing").click();
		});
		await flush();

		expect(tab(container, "All rules").getAttribute("aria-selected")).toBe(
			"false",
		);
		expect(cssValue(container)).toBe("body { color: olive; }");

		await chooseView(container, "All rules");
		await act(async () => {
			button(container, "Leave without saving").click();
		});
		await flush();

		expect(tab(container, "All rules").getAttribute("aria-selected")).toBe(
			"true",
		);
		expect(leaveConfirmation(container)).toBeNull();
		expect(queryButton(container, "Save rule")).toBeNull();
		expect(rowNames(container)).toEqual(["Fixture rule", "Other site"]);
		expect(previewEntry(chrome)).toEqual({});
	});

	it("protects a create form once it has input", async () => {
		const chrome = chromeWith([]);
		const bridge = new FakeUserControlBridge();

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "New rule").click();
		});
		await act(async () => {
			button(container, "Back to rules").click();
		});
		await flush();

		// An untouched create form leaves without a confirmation.
		expect(leaveConfirmation(container)).toBeNull();
		expect(queryButton(container, "Save rule")).toBeNull();

		await act(async () => {
			button(container, "New rule").click();
		});
		await act(async () => {
			typeInto(input(container, "Rule name"), "Unsaved draft");
		});
		await act(async () => {
			button(container, "Back to rules").click();
		});

		expect(leaveConfirmation(container)).not.toBeNull();
		expect(input(container, "Rule name").value).toBe("Unsaved draft");
		expect(bridge.calls.upserts).toEqual([]);
	});
});

describe("CSS preview lifecycle", () => {
	it("writes a debounced preview with the edited rule base version", async () => {
		const chrome = chromeWith([rule()]);
		const bridge = new FakeUserControlBridge();

		const { container } = await mount(chrome, bridge, {
			previewDebounceMs: 200,
		});

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});
		await act(async () => {
			typeCss(container, "body { color: o");
		});
		await act(async () => {
			typeCss(container, "body { color: orange; }");
		});
		await wait(300);

		expect(previewEntry(chrome)).toEqual({
			"rule-a": { css: "body { color: orange; }", baseVersion: 1 },
		});
		// The burst produced one write, not one per keystroke.
		expect(previewWrites(chrome)).toHaveLength(1);
	});

	it("commits before it removes the preview on save", async () => {
		const chrome = chromeWith([rule()]);
		const bridge = new FakeUserControlBridge();
		const order: string[] = [];
		bridge.upsertHandler = async (params) => {
			order.push("upsert");
			const committed = commitUpsert(chrome, params, 2);
			return upsertRuleResponse(committed);
		};
		chrome.storageChangeEvent.addListener((changes) => {
			if (CSS_PREVIEWS_STORAGE_KEY in changes) {
				order.push("preview");
			}
		});

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});
		await act(async () => {
			typeCss(container, "body { color: brown; }");
		});
		await wait(100);
		expect(order).toEqual(["preview"]);

		order.length = 0;
		await act(async () => {
			button(container, "Save rule").click();
		});
		await flush();
		await wait(80);

		// The commit lands first; only then does the overlay go away.
		expect(order).toEqual(["upsert", "preview"]);
		expect(previewEntry(chrome)).toEqual({});
		expect(bridge.calls.upserts).toHaveLength(1);
		expect(chrome.data[RULES_STORAGE_KEY]).toMatchObject([
			{ id: "rule-a", css: "body { color: brown; }", version: 2 },
		]);
	});

	it("removes the preview and commits nothing on discard", async () => {
		const chrome = chromeWith([rule()]);
		const bridge = new FakeUserControlBridge();

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});
		await act(async () => {
			typeCss(container, "body { color: pink; }");
		});
		await wait(100);
		expect(previewEntry(chrome)).toEqual({
			"rule-a": { css: "body { color: pink; }", baseVersion: 1 },
		});

		await act(async () => {
			button(container, "Discard changes").click();
		});
		await flush();

		expect(previewEntry(chrome)).toEqual({});
		expect(bridge.calls.upserts).toEqual([]);
		expect(queryButton(container, "Save rule")).toBeNull();
		expect(rowNames(container)).toEqual(["Fixture rule"]);
	});

	it("never calls a rule mutation while the user types", async () => {
		const chrome = chromeWith([rule()]);
		const bridge = new FakeUserControlBridge();

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});
		for (const css of ["body {", "body { color:", "body { color: navy; }"]) {
			await act(async () => {
				typeCss(container, css);
			});
			await wait(60);
		}

		expect(bridge.calls.upserts).toEqual([]);
		expect(bridge.calls.deletes).toEqual([]);
		expect(bridge.calls.rules).toEqual([]);
		expect(bridge.calls.reverts).toEqual([]);
		expect(previewEntry(chrome)).toEqual({
			"rule-a": { css: "body { color: navy; }", baseVersion: 1 },
		});
	});
});

describe("delete confirmation", () => {
	const seeded = () => [
		rule("Keep rule"),
		rule("Remove rule", { id: "rule-b" }),
	];

	it("deletes only after confirmation and removes the row", async () => {
		const chrome = chromeWith(seeded());
		const bridge = new FakeUserControlBridge();
		bridge.deleteHandler = async (ruleId) => {
			const stored = chrome.data[RULES_STORAGE_KEY] as StyleRule[];
			const target = stored.find((storedRule) => storedRule.id === ruleId);
			if (target === undefined) {
				throw new Error(`No stored rule ${ruleId}`);
			}
			const tombstone: StyleRule = {
				...target,
				version: 2,
				updatedAt: 1_700_000_000_900,
				deletedAt: 1_700_000_000_900,
			};
			chrome.setExternal({
				[RULES_STORAGE_KEY]: stored.map((storedRule) =>
					storedRule.id === ruleId ? tombstone : storedRule,
				),
			});
			return deleteRuleResponse(tombstone);
		};

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "Delete Remove rule").click();
		});
		await flush();

		// The first press only asks for confirmation.
		expect(bridge.calls.deletes).toEqual([]);
		expect(container.textContent).toContain("cannot be undone here");

		await act(async () => {
			button(container, "Confirm delete Remove rule").click();
		});
		await flush();

		expect(bridge.calls.deletes).toEqual(["rule-b"]);
		expect(rowNames(container)).toEqual(["Keep rule"]);
		expect(queryButton(container, "Confirm delete Remove rule")).toBeNull();
		expect(
			(chrome.data[RULES_STORAGE_KEY] as StyleRule[]).map(
				(stored) => stored.deletedAt !== undefined,
			),
		).toEqual([false, true]);
	});

	it("cancels without a bridge call", async () => {
		const chrome = chromeWith(seeded());
		const bridge = new FakeUserControlBridge();

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "Delete Remove rule").click();
		});
		await act(async () => {
			button(container, "Cancel delete Remove rule").click();
		});
		await flush();

		expect(bridge.calls.deletes).toEqual([]);
		expect(rowNames(container)).toEqual(["Keep rule", "Remove rule"]);
		expect(container.textContent).not.toContain("cannot be undone here");
	});

	it("reports a failed delete and leaves the rule listed", async () => {
		const chrome = chromeWith(seeded());
		const bridge = new FakeUserControlBridge();
		bridge.deleteHandler = async () =>
			failureResponse("storage_failed", "The tombstone was not written");

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "Delete Remove rule").click();
		});
		await act(async () => {
			button(container, "Confirm delete Remove rule").click();
		});
		await flush();

		expect(alertText(container)).toContain("The tombstone was not written");
		expect(rowNames(container)).toEqual(["Keep rule", "Remove rule"]);
		// The confirmation stays open so the user can retry or cancel.
		expect(queryButton(container, "Confirm delete Remove rule")).not.toBeNull();
		expect(
			(chrome.data[RULES_STORAGE_KEY] as StyleRule[]).some(
				(stored) => stored.deletedAt !== undefined,
			),
		).toBe(false);
	});
});

describe("revision history and rollback", () => {
	it("renders stored revision metadata newest first with its summaries", async () => {
		const chrome = chromeWith([historyRule()]);

		const { container } = await mount(chrome, connectedBridge());

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});

		expect(revisionOptions(container)).toEqual([
			"Select a revision",
			"Version 3 · 14 Nov 2023, 12:30 UTC · Renamed pattern",
			"Version 2 · 14 Nov 2023, 11:00 UTC · Updated CSS",
			"Version 1 · 14 Nov 2023, 10:00 UTC",
		]);
		// The metadata is read from storage, not from the bridge.
		expect(chrome.writes).toEqual([]);
	});

	it("shows an empty state for a rule without revisions", async () => {
		const chrome = chromeWith([rule("Fixture rule", { revisions: [] })]);

		const { container } = await mount(chrome, connectedBridge());

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});

		expect(historyRegion(container)?.textContent).toContain(
			"This rule has no stored revisions yet.",
		);
		expect(
			container.querySelector('select[aria-label="Revision to restore"]'),
		).toBeNull();
		expect(queryButton(container, "Undo last CSS change")).not.toBeNull();
	});

	it("keeps history visible but disables rollback while offline", async () => {
		const chrome = chromeWith([historyRule()]);
		const bridge = new FakeUserControlBridge();

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});
		await act(async () => {
			chooseOption(selectField(container, "Revision to restore"), "2");
		});

		expect(revisionOptions(container)).toHaveLength(4);
		expect(button(container, "Restore selected revision").disabled).toBe(true);
		expect(button(container, "Undo last CSS change").disabled).toBe(true);
		expect(historyRegion(container)?.textContent).toContain(
			"Rollback requires the server",
		);

		// A disabled control cannot reach the bridge.
		await act(async () => {
			button(container, "Undo last CSS change").click();
		});
		await flush();

		expect(bridge.calls.reverts).toEqual([]);
		expect(alertText(container)).toBe("");
	});

	it("enables rollback when the polled connection turns connected", async () => {
		const chrome = chromeWith([historyRule()]);
		const bridge = new FakeUserControlBridge();

		const { container } = await mount(chrome, bridge, {
			statusPollIntervalMs: 20,
		});

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});
		expect(button(container, "Undo last CSS change").disabled).toBe(true);

		bridge.statusHandler = async () => connectionStatusResponse(true);
		await wait(80);

		expect(button(container, "Undo last CSS change").disabled).toBe(false);
		expect(button(container, "Restore selected revision").disabled).toBe(true);
		expect(
			container.querySelector('[data-rollback-unavailable="true"]'),
		).toBeNull();

		await act(async () => {
			chooseOption(selectField(container, "Revision to restore"), "2");
		});

		expect(button(container, "Restore selected revision").disabled).toBe(false);
		expect(bridge.calls.reverts).toEqual([]);
	});

	it("sends a selected version for a revert and no version for Undo", async () => {
		const chrome = chromeWith([historyRule()]);
		const bridge = connectedBridge();

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});
		await act(async () => {
			chooseOption(selectField(container, "Revision to restore"), "2");
		});
		await act(async () => {
			button(container, "Restore selected revision").click();
		});
		await flush();

		expect(bridge.calls.reverts).toEqual([{ ruleId: "rule-a", version: 2 }]);
		// The selection is spent, so a second press cannot target it again.
		expect(selectField(container, "Revision to restore").value).toBe("");

		await act(async () => {
			button(container, "Undo last CSS change").click();
		});
		await flush();

		expect(bridge.calls.reverts).toEqual([
			{ ruleId: "rule-a", version: 2 },
			{ ruleId: "rule-a" },
		]);
		expect(bridge.calls.upserts).toEqual([]);
		expect(bridge.calls.deletes).toEqual([]);
	});

	it("surfaces a leader error without changing local state", async () => {
		const chrome = chromeWith([historyRule()]);
		const bridge = connectedBridge();
		bridge.revertHandler = async () =>
			failureResponse(
				"revision_not_found",
				"The rule has no CSS revision with that version",
			);

		const { container } = await mount(chrome, bridge);
		const before = structuredClone(chrome.data[RULES_STORAGE_KEY]);

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});
		await act(async () => {
			button(container, "Undo last CSS change").click();
		});
		await flush();

		expect(bridge.calls.reverts).toEqual([{ ruleId: "rule-a" }]);
		expect(alertText(container)).toContain(
			"The rule has no CSS revision with that version",
		);
		expect(chrome.data[RULES_STORAGE_KEY]).toEqual(before);
		expect(chrome.writes).toEqual([]);
		expect(container.textContent).toContain("Version 3");
		expect(revisionOptions(container)).toHaveLength(4);
		expect(button(container, "Undo last CSS change").disabled).toBe(false);
	});

	it("picks up a restored rule from storage after a successful revert", async () => {
		const chrome = chromeWith([historyRule()]);
		const bridge = connectedBridge();
		bridge.revertHandler = async (params) => {
			const ruleId = (params as { ruleId: string }).ruleId;
			const restored = makeRule({
				id: ruleId,
				version: 4,
				updatedAt: Date.UTC(2023, 10, 14, 13, 0),
				css: "body { color: navy; }",
				revisions: [
					...(historyRule().revisions ?? []),
					{
						version: 4,
						createdAt: Date.UTC(2023, 10, 14, 13, 0),
						summary: "Reverted CSS",
					},
				],
			});
			chrome.setExternal({ [RULES_STORAGE_KEY]: [restored] });
			return revertRuleResponse(ruleId);
		};

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});
		await act(async () => {
			button(container, "Undo last CSS change").click();
		});
		await flush();

		// The restored rule arrives through storage, so the editor adopts it.
		expect(container.textContent).toContain("Version 4");
		expect(revisionOptions(container)[1]).toContain("Reverted CSS");
		expect(
			container.querySelector('[data-external-change="true"]'),
		).not.toBeNull();
	});
});

describe("editor session replacement", () => {
	it("opens the next rule with its own document", async () => {
		const chrome = chromeWith([
			rule("Fixture rule"),
			rule("Second rule", {
				id: "rule-b",
				css: "a { color: blue; }",
			}),
		]);
		const bridge = new FakeUserControlBridge();

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});
		expect(cssValue(container)).toBe("body { color: red; }");

		await act(async () => {
			button(container, "Back to rules").click();
		});
		await flush();
		await act(async () => {
			button(container, "Edit Second rule").click();
		});

		// One surface, seeded from the newly opened rule, with no leak from the
		// previous session.
		expect(container.querySelectorAll('[aria-label="CSS"]')).toHaveLength(1);
		expect(cssValue(container)).toBe("a { color: blue; }");
		expect(bridge.calls.upserts).toEqual([]);
		expect(previewEntry(chrome)).toEqual({});
	});

	it("keeps the committed document after save without rewriting it", async () => {
		const chrome = chromeWith([rule()]);
		const bridge = new FakeUserControlBridge();
		bridge.upsertHandler = async (params) => {
			const committed = commitUpsert(chrome, params, 2);
			return upsertRuleResponse(committed);
		};

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});
		await act(async () => {
			typeCss(container, "body { color: silver; }");
		});
		await wait(100);

		const docChanges = countDocChanges(cssEditor(container));

		await act(async () => {
			button(container, "Save rule").click();
		});
		await flush();
		await wait(80);

		// The post-save session carries the same CSS, so the value comparison
		// makes the replacement a no-op instead of an update loop.
		expect(docChanges()).toBe(0);
		expect(cssValue(container)).toBe("body { color: silver; }");
		expect(previewEntry(chrome)).toEqual({});
		expect(bridge.calls.upserts).toHaveLength(1);
	});

	it("keeps the draft document when Undo restores another version", async () => {
		const chrome = chromeWith([historyRule()]);
		const bridge = connectedBridge();
		bridge.revertHandler = async (params) => {
			const ruleId = (params as { ruleId: string }).ruleId;
			const restored = makeRule({
				id: ruleId,
				version: 4,
				updatedAt: Date.UTC(2023, 10, 14, 13, 0),
				css: "body { color: navy; }",
				revisions: [
					...(historyRule().revisions ?? []),
					{
						version: 4,
						createdAt: Date.UTC(2023, 10, 14, 13, 0),
						summary: "Reverted CSS",
					},
				],
			});
			chrome.setExternal({ [RULES_STORAGE_KEY]: [restored] });
			return revertRuleResponse(ruleId);
		};

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});
		await act(async () => {
			typeCss(container, "body { color: gold; }");
		});
		await wait(80);

		const docChanges = countDocChanges(cssEditor(container));

		await act(async () => {
			button(container, "Undo last CSS change").click();
		});
		await flush();
		await wait(80);

		// The restored version moves the baseline, not the open draft.
		expect(docChanges()).toBe(0);
		expect(cssValue(container)).toBe("body { color: gold; }");
		expect(container.textContent).toContain("Version 4");
		expect(
			container.querySelector('[data-external-change="true"]'),
		).not.toBeNull();
		expect(previewEntry(chrome)).toEqual({
			"rule-a": { css: "body { color: gold; }", baseVersion: 4 },
		});
		expect(bridge.calls.upserts).toEqual([]);
	});

	it("closes on discard and reopens the committed document", async () => {
		const chrome = chromeWith([rule()]);
		const bridge = new FakeUserControlBridge();

		const { container } = await mount(chrome, bridge);

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});
		await act(async () => {
			typeCss(container, "body { color: pink; }");
		});
		await wait(100);
		await act(async () => {
			button(container, "Discard changes").click();
		});
		await flush();

		expect(container.querySelector('[aria-label="CSS"]')).toBeNull();
		expect(previewEntry(chrome)).toEqual({});

		await act(async () => {
			button(container, "Edit Fixture rule").click();
		});

		expect(cssValue(container)).toBe("body { color: red; }");
		expect(bridge.calls.upserts).toEqual([]);
	});
});
