import type { StyleRule } from "@redesign-anything/shared";
import { selectActiveRules } from "@redesign-anything/shared";
import { beforeEach, describe, expect, it } from "vitest";
import {
	CAPTURE_END_EVENT,
	CAPTURE_START_EVENT,
	OWNED_STYLE_SELECTOR,
	REDESIGN_ID_ATTRIBUTE,
	StyleInjector,
	WidgetCaptureHooks,
} from "./injector";

const URL = "https://example.test/page";

/** A complete valid rule fixture; each test overrides only what it needs. */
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

function selected(rules: StyleRule[]): StyleRule[] {
	return selectActiveRules(rules, URL);
}

function ownedStyles(): HTMLStyleElement[] {
	return Array.from(
		document.documentElement.querySelectorAll<HTMLStyleElement>(
			OWNED_STYLE_SELECTOR,
		),
	);
}

function ownedIds(): string[] {
	return ownedStyles().map(
		(element) => element.getAttribute(REDESIGN_ID_ATTRIBUTE) ?? "",
	);
}

function ownedCss(): string[] {
	return ownedStyles().map((element) => element.textContent ?? "");
}

function newInjector(): StyleInjector {
	return new StyleInjector(document, URL);
}

beforeEach(() => {
	document.documentElement.replaceChildren();
});

describe("StyleInjector convergence", () => {
	it("attaches desired rules in cascade order with ids and CSS", () => {
		const injector = newInjector();
		const rules = selected([
			makeRule({ id: "rule-c", css: "p { color: blue; }" }),
			makeRule({ id: "rule-a", priority: -5 }),
			makeRule({ id: "rule-b", priority: 10 }),
		]);

		injector.applyStartup(rules, false, URL);

		expect(ownedIds()).toEqual(["rule-a", "rule-c", "rule-b"]);
		expect(ownedCss()).toEqual([
			"body { color: red; }",
			"p { color: blue; }",
			"body { color: red; }",
		]);
		expect(injector.currentRules.map((rule) => rule.id)).toEqual([
			"rule-a",
			"rule-c",
			"rule-b",
		]);
	});

	it("is idempotent and performs no DOM writes when already converged", () => {
		const injector = newInjector();
		injector.applyStartup(
			selected([makeRule({ id: "rule-a" }), makeRule({ id: "rule-b" })]),
			false,
			URL,
		);

		const observer = new MutationObserver(() => {});
		observer.observe(document.documentElement, {
			attributes: true,
			characterData: true,
			childList: true,
			subtree: true,
		});

		injector.converge();
		injector.converge();

		expect(observer.takeRecords()).toHaveLength(0);
		observer.disconnect();
	});

	it("updates CSS on the existing element instead of replacing it", () => {
		const injector = newInjector();
		injector.applyStartup(selected([makeRule({ id: "rule-a" })]), false, URL);

		const first = ownedStyles()[0];
		expect(first).toBeDefined();

		injector.applyStartup(
			selected([makeRule({ id: "rule-a", css: "body { color: green; }" })]),
			false,
			URL,
		);

		const second = ownedStyles()[0];
		expect(second).toBe(first);
		expect(second?.textContent).toBe("body { color: green; }");
		expect(ownedIds()).toEqual(["rule-a"]);
	});

	it("removes stale elements and deduplicates extension-owned styles", () => {
		const stale = document.createElement("style");
		stale.setAttribute(REDESIGN_ID_ATTRIBUTE, "rule-stale");
		stale.textContent = "body { color: black; }";

		const duplicate = document.createElement("style");
		duplicate.setAttribute(REDESIGN_ID_ATTRIBUTE, "rule-a");
		duplicate.textContent = "body { color: gray; }";

		document.documentElement.append(stale, duplicate);

		const injector = newInjector();
		injector.applyStartup(
			selected([
				makeRule({ id: "rule-a" }),
				makeRule({ id: "rule-c", priority: 5 }),
			]),
			false,
			URL,
		);

		expect(ownedIds()).toEqual(["rule-a", "rule-c"]);
		expect(ownedCss()[0]).toBe("body { color: red; }");
		// No duplicate survives for rule-a.
		expect(
			ownedStyles().filter(
				(element) => element.textContent === "body { color: gray; }",
			),
		).toHaveLength(0);
	});

	it("pins the cascade to the tail after a host stylesheet is appended", () => {
		const injector = newInjector();
		injector.applyStartup(
			selected([makeRule({ id: "rule-a" }), makeRule({ id: "rule-b" })]),
			false,
			URL,
		);

		const hostStyle = document.createElement("style");
		hostStyle.textContent = "body { margin: 0; }";
		document.documentElement.appendChild(hostStyle);

		injector.converge();

		const order = Array.from(document.documentElement.children);
		expect(
			order
				.slice(-2)
				.map((element) => element.getAttribute(REDESIGN_ID_ATTRIBUTE)),
		).toEqual(["rule-a", "rule-b"]);
		expect(order[order.length - 3]).toBe(hostStyle);
	});

	it("reorders the cascade to the exact desired tail order", () => {
		const injector = newInjector();
		injector.applyStartup(
			selected([makeRule({ id: "rule-a" }), makeRule({ id: "rule-b" })]),
			false,
			URL,
		);
		expect(ownedIds()).toEqual(["rule-a", "rule-b"]);

		injector.applyStartup(
			selected([
				makeRule({ id: "rule-b" }),
				makeRule({ id: "rule-a", priority: 5 }),
			]),
			false,
			URL,
		);

		expect(ownedIds()).toEqual(["rule-b", "rule-a"]);
		const order = Array.from(document.documentElement.children);
		expect(
			order.map((element) => element.getAttribute(REDESIGN_ID_ATTRIBUTE)),
		).toEqual(["rule-b", "rule-a"]);
	});

	it("keeps the computed state while paused but attaches no styles", () => {
		const injector = newInjector();
		injector.applyStartup(selected([makeRule({ id: "rule-a" })]), true, URL);

		expect(ownedStyles()).toHaveLength(0);
		expect(injector.paused).toBe(true);

		injector.applyStartup(injector.currentRules, false, URL);
		expect(ownedIds()).toEqual(["rule-a"]);
	});

	it("rejects a superseded reconciliation result", () => {
		const injector = newInjector();
		const first = injector.beginReconciliation(URL);
		const second = injector.beginReconciliation(URL);

		expect(
			injector.commit(first, selected([makeRule({ id: "rule-old" })]), false),
		).toBe(false);
		expect(
			injector.commit(second, selected([makeRule({ id: "rule-new" })]), false),
		).toBe(true);
		expect(ownedIds()).toEqual(["rule-new"]);
		expect(injector.generation).toBe(2);
		expect(injector.url).toBe(URL);
	});
});

describe("capture suppression", () => {
	it("disables presentation without removing style nodes or changing CSS", () => {
		const injector = newInjector();
		injector.applyStartup(selected([makeRule({ id: "rule-a" })]), false, URL);

		const element = ownedStyles()[0];
		expect(element?.disabled).toBe(false);

		const token = injector.beginCaptureSuppression();

		expect(injector.captureSuppressed).toBe(true);
		expect(ownedStyles()).toHaveLength(1);
		expect(ownedStyles()[0]).toBe(element);
		expect(ownedCss()).toEqual(["body { color: red; }"]);
		expect(element?.disabled).toBe(true);

		expect(injector.releaseCaptureSuppression(token)).toBe(true);

		expect(injector.captureSuppressed).toBe(false);
		expect(ownedStyles()[0]).toBe(element);
		expect(ownedCss()).toEqual(["body { color: red; }"]);
		expect(element?.disabled).toBe(false);
	});

	it("keeps suppression while any independent token is active", () => {
		const injector = newInjector();
		injector.applyStartup(selected([makeRule({ id: "rule-a" })]), false, URL);

		const first = injector.beginCaptureSuppression();
		const second = injector.beginCaptureSuppression();
		expect(ownedStyles()[0]?.disabled).toBe(true);

		expect(injector.releaseCaptureSuppression(first)).toBe(true);
		expect(injector.captureSuppressed).toBe(true);
		expect(ownedStyles()[0]?.disabled).toBe(true);

		expect(injector.releaseCaptureSuppression(second)).toBe(true);
		expect(injector.captureSuppressed).toBe(false);
		expect(ownedStyles()[0]?.disabled).toBe(false);

		// Releasing an already released token is a no-op.
		expect(injector.releaseCaptureSuppression(second)).toBe(false);
	});

	it("suppresses rules inserted during capture", () => {
		const injector = newInjector();
		injector.applyStartup(selected([makeRule({ id: "rule-a" })]), false, URL);
		const token = injector.beginCaptureSuppression();

		injector.applyStartup(
			selected([
				makeRule({ id: "rule-a" }),
				makeRule({ id: "rule-b", css: "p { color: blue; }", priority: 5 }),
			]),
			false,
			URL,
		);

		expect(ownedIds()).toEqual(["rule-a", "rule-b"]);
		expect(ownedStyles().map((element) => element.disabled)).toEqual([
			true,
			true,
		]);

		injector.releaseCaptureSuppression(token);
		expect(ownedStyles().map((element) => element.disabled)).toEqual([
			false,
			false,
		]);
	});

	it("suppresses reattached elements after a host removal", () => {
		const injector = newInjector();
		injector.applyStartup(selected([makeRule({ id: "rule-a" })]), false, URL);
		const token = injector.beginCaptureSuppression();

		ownedStyles()[0]?.remove();
		injector.converge();

		expect(ownedStyles()).toHaveLength(1);
		expect(ownedStyles()[0]?.disabled).toBe(true);

		injector.releaseCaptureSuppression(token);
		expect(ownedStyles()[0]?.disabled).toBe(false);
	});

	it("suppresses elements recreated with a replaced document root", () => {
		const injector = newInjector();
		injector.applyStartup(selected([makeRule({ id: "rule-a" })]), false, URL);
		const token = injector.beginCaptureSuppression();

		const replacement = document.createElement("html");
		document.removeChild(document.documentElement);
		document.appendChild(replacement);
		injector.converge();

		const styles = Array.from(
			replacement.querySelectorAll<HTMLStyleElement>(OWNED_STYLE_SELECTOR),
		);
		expect(styles).toHaveLength(1);
		expect(styles[0]?.disabled).toBe(true);

		injector.releaseCaptureSuppression(token);
		expect(styles[0]?.disabled).toBe(false);
	});

	it("preserves the latest rules, route, generation, and durable pause on release", () => {
		const injector = newInjector();
		injector.applyStartup(selected([makeRule({ id: "rule-a" })]), false, URL);
		const token = injector.beginCaptureSuppression();

		const reconciliation = injector.beginReconciliation(
			"https://example.test/next",
		);
		expect(
			injector.commit(
				reconciliation,
				selected([makeRule({ id: "rule-next", css: "a { color: teal; }" })]),
				true,
			),
		).toBe(true);

		expect(injector.captureSuppressed).toBe(true);
		expect(ownedStyles()).toHaveLength(0);

		injector.releaseCaptureSuppression(token);

		expect(injector.paused).toBe(true);
		expect(injector.url).toBe("https://example.test/next");
		expect(injector.generation).toBe(1);
		expect(injector.currentRules.map((rule) => rule.id)).toEqual(["rule-next"]);
		expect(ownedStyles()).toHaveLength(0);

		// Unpausing later attaches the latest rule, not the capture state.
		injector.applyStartup(injector.currentRules, false, injector.url);
		expect(ownedIds()).toEqual(["rule-next"]);
		expect(ownedCss()).toEqual(["a { color: teal; }"]);
		expect(ownedStyles()[0]?.disabled).toBe(false);
	});

	it("does not touch origin storage or cache", () => {
		const injector = newInjector();
		injector.applyStartup(selected([makeRule({ id: "rule-a" })]), false, URL);

		window.localStorage.clear();
		window.localStorage.setItem("sentinel", "unchanged");
		const before = JSON.stringify(window.localStorage);

		const token = injector.beginCaptureSuppression();
		injector.converge();
		injector.releaseCaptureSuppression(token);

		expect(JSON.stringify(window.localStorage)).toBe(before);
	});
});

describe("widget capture hooks", () => {
	it("dispatches capture events even when no widget is registered", () => {
		const target = new EventTarget();
		const hooks = new WidgetCaptureHooks(target);
		const seen: string[] = [];
		const onStart = () => seen.push("start");
		const onEnd = () => seen.push("end");
		target.addEventListener(CAPTURE_START_EVENT, onStart);
		target.addEventListener(CAPTURE_END_EVENT, onEnd);

		expect(hooks.size).toBe(0);
		expect(() => {
			hooks.setVisible(false);
			hooks.setVisible(true);
		}).not.toThrow();

		expect(seen).toEqual(["start", "end"]);
	});

	it("calls registered fixture hooks and stops after disposal", () => {
		const hooks = new WidgetCaptureHooks(new EventTarget());
		const visibility: boolean[] = [];
		const registration = hooks.register((visible) => {
			visibility.push(visible);
		});

		expect(hooks.size).toBe(1);
		hooks.setVisible(false);
		hooks.setVisible(true);
		expect(visibility).toEqual([false, true]);

		registration.dispose();
		registration.dispose();
		expect(hooks.size).toBe(0);
		hooks.setVisible(false);
		expect(visibility).toEqual([false, true]);
	});

	it("ignores a throwing hook and still notifies the remaining hooks", () => {
		const hooks = new WidgetCaptureHooks(new EventTarget());
		const visibility: boolean[] = [];
		hooks.register(() => {
			throw new Error("broken widget");
		});
		hooks.register((visible) => {
			visibility.push(visible);
		});

		expect(() => hooks.setVisible(false)).not.toThrow();
		expect(visibility).toEqual([false]);
	});

	it("keeps a single subscription for a duplicate hook", () => {
		const hooks = new WidgetCaptureHooks(new EventTarget());
		const calls: boolean[] = [];
		const hook = (visible: boolean) => {
			calls.push(visible);
		};

		hooks.register(hook);
		hooks.register(hook);
		hooks.setVisible(false);

		expect(calls).toEqual([false]);
	});
});
