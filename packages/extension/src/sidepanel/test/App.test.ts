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

function textarea(container: HTMLElement, name: string): HTMLTextAreaElement {
	const element = container.querySelector<HTMLTextAreaElement>(
		`textarea[aria-label="${name}"]`,
	);
	if (element === null) {
		throw new Error(`No textarea named ${name}`);
	}
	return element;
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
function typeInto(
	element: HTMLInputElement | HTMLTextAreaElement,
	value: string,
): void {
	const prototype =
		element instanceof HTMLTextAreaElement
			? HTMLTextAreaElement.prototype
			: HTMLInputElement.prototype;
	const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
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
	it("shows the empty state and opens the create form", async () => {
		const chrome = chromeWith([]);

		const { container } = await mount(chrome);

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
			typeInto(textarea(container, "CSS"), "body { color: teal; }");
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
			typeInto(textarea(container, "CSS"), "body { color: red; }");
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
			typeInto(textarea(container, "CSS"), "body { color: blue; }");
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
			typeInto(textarea(container, "CSS"), "body { color: green; }");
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
		expect(textarea(container, "CSS").value).toBe("body { color: green; }");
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
			typeInto(textarea(container, "CSS"), "body { color: o");
		});
		await act(async () => {
			typeInto(textarea(container, "CSS"), "body { color: orange; }");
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
			typeInto(textarea(container, "CSS"), "body { color: brown; }");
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
			typeInto(textarea(container, "CSS"), "body { color: pink; }");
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
				typeInto(textarea(container, "CSS"), css);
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
