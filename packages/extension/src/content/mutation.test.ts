import type { StyleRule } from "@redesign-anything/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { writeStyleCache } from "./cache";
import { OWNED_STYLE_SELECTOR, REDESIGN_ID_ATTRIBUTE } from "./injector";
import {
	type ChromeStorageLike,
	PAUSED_ORIGINS_STORAGE_KEY,
	RULES_STORAGE_KEY,
	startContentScript,
} from "./startup";

const URL = "https://example.test/page";
const ORIGIN = "https://example.test";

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

function ownedStyles(root: ParentNode = document): HTMLStyleElement[] {
	return Array.from(
		root.querySelectorAll<HTMLStyleElement>(OWNED_STYLE_SELECTOR),
	);
}

function ownedIds(root: ParentNode = document): string[] {
	return ownedStyles(root).map(
		(element) => element.getAttribute(REDESIGN_ID_ATTRIBUTE) ?? "",
	);
}

function ownedCss(root: ParentNode = document): string[] {
	return ownedStyles(root).map((element) => element.textContent ?? "");
}

function staticChrome(rules: StyleRule[]): ChromeStorageLike {
	return {
		local: {
			async get() {
				return {
					[RULES_STORAGE_KEY]: rules,
					[PAUSED_ORIGINS_STORAGE_KEY]: [],
				};
			},
		},
		onChanged: {
			addListener() {},
			removeListener() {},
		},
	};
}

function start(rules: StyleRule[]): ReturnType<typeof startContentScript> {
	writeStyleCache(rules, false, {
		storage: window.localStorage,
		origin: ORIGIN,
		url: URL,
	});
	return startContentScript({
		getLocation: () => ({ href: URL, origin: ORIGIN }),
		localStorage: window.localStorage,
		chrome: staticChrome(rules),
		eventTarget: new EventTarget(),
	});
}

const TWO_RULES = [
	makeRule({ id: "rule-a", css: "body { color: red; }" }),
	makeRule({ id: "rule-b", css: "body { color: blue; }" }),
];

beforeEach(() => {
	window.localStorage.clear();
	document.documentElement.replaceChildren();
	document.documentElement.appendChild(document.createElement("body"));
});

describe("document mutation observation", () => {
	it("reattaches a rule removed by host hydration in cascade order", async () => {
		const handle = start(TWO_RULES);

		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-a", "rule-b"]);
		});

		const removed = ownedStyles()[0];
		expect(removed?.getAttribute(REDESIGN_ID_ATTRIBUTE)).toBe("rule-a");
		removed?.remove();

		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-a", "rule-b"]);
		});

		expect(ownedCss()).toEqual([
			"body { color: red; }",
			"body { color: blue; }",
		]);
		expect(ownedStyles()).toHaveLength(2);
		expect(new Set(ownedIds()).size).toBe(2);

		const children = Array.from(document.documentElement.children);
		expect(
			children
				.slice(-2)
				.map((element) => element.getAttribute(REDESIGN_ID_ATTRIBUTE)),
		).toEqual(["rule-a", "rule-b"]);

		handle.dispose();
	});

	it("restores the tail order after host style and link additions without duplicates", async () => {
		const handle = start(TWO_RULES);

		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-a", "rule-b"]);
		});

		const hostStyle = document.createElement("style");
		hostStyle.textContent = "body { margin: 0; }";
		document.documentElement.appendChild(hostStyle);

		await vi.waitFor(() => {
			const children = Array.from(document.documentElement.children);
			expect(
				children
					.slice(-2)
					.map((element) => element.getAttribute(REDESIGN_ID_ATTRIBUTE)),
			).toEqual(["rule-a", "rule-b"]);
			expect(children.at(-3)).toBe(hostStyle);
		});

		const hostLink = document.createElement("link");
		hostLink.setAttribute("rel", "stylesheet");
		document.documentElement.appendChild(hostLink);

		await vi.waitFor(() => {
			const children = Array.from(document.documentElement.children);
			expect(
				children
					.slice(-2)
					.map((element) => element.getAttribute(REDESIGN_ID_ATTRIBUTE)),
			).toEqual(["rule-a", "rule-b"]);
			expect(children.at(-3)).toBe(hostLink);
			expect(children.at(-4)).toBe(hostStyle);
		});

		expect(ownedStyles()).toHaveLength(2);
		expect(ownedCss()).toEqual([
			"body { color: red; }",
			"body { color: blue; }",
		]);

		handle.dispose();
	});

	it("performs no writes when a host mutation leaves the cascade already correct", async () => {
		const handle = start(TWO_RULES);

		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-a", "rule-b"]);
		});

		const before = ownedStyles();
		const hostChild = document.createElement("div");
		document.body.appendChild(hostChild);
		hostChild.remove();

		// Let the observation callback and any consequential writes finish.
		await new Promise((resolve) => setTimeout(resolve, 0));

		const after = ownedStyles();
		expect(after).toHaveLength(2);
		expect(after[0]).toBe(before[0]);
		expect(after[1]).toBe(before[1]);
		expect(ownedIds()).toEqual(["rule-a", "rule-b"]);

		handle.dispose();
	});

	it("restores the full cascade after the host replaces the document root", async () => {
		const handle = start(TWO_RULES);

		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-a", "rule-b"]);
		});

		const oldRoot = document.documentElement;
		const newRoot = document.createElement("html");
		const head = document.createElement("head");
		const body = document.createElement("body");
		newRoot.append(head, body);
		document.removeChild(oldRoot);
		document.appendChild(newRoot);

		expect(document.documentElement).toBe(newRoot);

		await vi.waitFor(() => {
			expect(ownedIds(newRoot)).toEqual(["rule-a", "rule-b"]);
		});

		expect(ownedCss(newRoot)).toEqual([
			"body { color: red; }",
			"body { color: blue; }",
		]);
		expect(ownedStyles(newRoot)).toHaveLength(2);

		const staleStyles = ownedStyles(oldRoot);
		expect(staleStyles).toHaveLength(2);

		// The old root is no longer observed: appending a stylesheet there must
		// not cause new convergence work on the live document.
		oldRoot.appendChild(document.createElement("style"));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(ownedStyles(oldRoot)).toHaveLength(2);
		expect(ownedStyles(newRoot)).toHaveLength(2);
		expect(ownedIds(newRoot)).toEqual(["rule-a", "rule-b"]);

		handle.dispose();
	});

	it("settles after recovering from a host mutation", async () => {
		const handle = start(TWO_RULES);

		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-a", "rule-b"]);
		});

		ownedStyles()[0]?.remove();
		const hostStyle = document.createElement("style");
		hostStyle.textContent = "body { padding: 0; }";
		document.documentElement.appendChild(hostStyle);

		await vi.waitFor(() => {
			const children = Array.from(document.documentElement.children);
			expect(
				children
					.slice(-2)
					.map((element) => element.getAttribute(REDESIGN_ID_ATTRIBUTE)),
			).toEqual(["rule-a", "rule-b"]);
			expect(children.at(-3)).toBe(hostStyle);
		});

		// Drain every pending mutation delivery, then prove that the injector
		// makes no further writes once converged.
		await new Promise((resolve) => setTimeout(resolve, 0));

		const writes = new MutationObserver(() => {});
		writes.observe(document.documentElement, {
			attributes: true,
			characterData: true,
			childList: true,
			subtree: true,
		});
		await new Promise((resolve) => setTimeout(resolve, 10));

		expect(writes.takeRecords()).toHaveLength(0);
		writes.disconnect();

		expect(ownedIds()).toEqual(["rule-a", "rule-b"]);
		expect(ownedStyles()).toHaveLength(2);

		handle.dispose();
	});
});
