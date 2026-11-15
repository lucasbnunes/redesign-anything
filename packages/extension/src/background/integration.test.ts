/**
 * End-to-end storage-to-injection test for the background sync controller.
 *
 * The controller writes the same `chrome.storage.local` area that the Slice 1
 * content startup listens to, proving server updates reach a matching page
 * without a reload or a second DOM protocol.
 */
import { PROTOCOL_VERSION, type StyleRule } from "@redesign-anything/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	OWNED_STYLE_SELECTOR,
	REDESIGN_ID_ATTRIBUTE,
} from "../content/injector";
import { type ChromeStorageLike, startContentScript } from "../content/startup";
import { createSyncController } from "./sync-controller";
import { createSocketHarness, FakeChrome } from "./test/fakes";

const PAGE_URL = "https://example.test/page";
const ORIGIN = "https://example.test";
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

function ownedIds(): string[] {
	return Array.from(
		document.documentElement.querySelectorAll<HTMLStyleElement>(
			OWNED_STYLE_SELECTOR,
		),
	).map((element) => element.getAttribute(REDESIGN_ID_ATTRIBUTE) ?? "");
}

function ownedCss(): string[] {
	return Array.from(
		document.documentElement.querySelectorAll<HTMLStyleElement>(
			OWNED_STYLE_SELECTOR,
		),
	).map((element) => element.textContent ?? "");
}

function storedRules(chrome: FakeChrome): StyleRule[] {
	return chrome.data.rules as StyleRule[];
}

beforeEach(() => {
	window.localStorage.clear();
	document.documentElement.replaceChildren();
});

describe("background synchronization through content startup", () => {
	it("converges create, patch, disable, and delete without duplicate revisions", async () => {
		const initial = makeRule();
		const chrome = new FakeChrome({
			rules: [initial],
			pausedOrigins: [],
		});
		const content = startContentScript({
			chrome: chrome.storage as unknown as ChromeStorageLike,
			localStorage: window.localStorage,
			getLocation: () => ({ href: PAGE_URL, origin: ORIGIN }),
			eventTarget: new EventTarget(),
		});

		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-a"]);
			expect(ownedCss()).toEqual(["body { color: red; }"]);
		});

		const harness = createSocketHarness();
		const controller = createSyncController({
			chrome,
			createWebSocket: harness.createWebSocket,
		});
		await controller.start();
		harness.latest().open();
		await vi.waitFor(() => {
			expect(harness.latest().messagesOfType("extension-hello")).toHaveLength(
				1,
			);
		});
		harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-summaries",
			summaries: [],
		});

		// Create: a new server rule that matches the open page.
		const created = makeRule({
			id: "rule-b",
			css: "body { color: blue; }",
			version: 1,
			updatedAt: BASE_TIME + 10,
			revisions: [{ version: 1, createdAt: BASE_TIME + 10 }],
		});
		harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-update",
			rule: created,
		});

		await vi.waitFor(() => {
			expect(new Set(ownedIds())).toEqual(new Set(["rule-a", "rule-b"]));
			expect(new Set(ownedCss())).toEqual(
				new Set(["body { color: red; }", "body { color: blue; }"]),
			);
		});

		// Patch: the same rule receives new CSS and a committed revision.
		const patched = makeRule({
			css: "body { color: green; }",
			version: 2,
			updatedAt: BASE_TIME + 20,
			revisions: [
				{ version: 1, createdAt: BASE_TIME },
				{ version: 2, createdAt: BASE_TIME + 20 },
			],
		});
		harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-update",
			rule: patched,
		});

		await vi.waitFor(() => {
			expect(ownedCss()).toContain("body { color: green; }");
			expect(ownedCss()).not.toContain("body { color: red; }");
		});

		// Disable: the rule stays stored but loses its page CSS.
		const disabled = makeRule({
			id: "rule-b",
			enabled: false,
			version: 2,
			updatedAt: BASE_TIME + 30,
			revisions: [
				{ version: 1, createdAt: BASE_TIME + 10 },
				{ version: 2, createdAt: BASE_TIME + 30 },
			],
		});
		harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-update",
			rule: disabled,
		});

		await vi.waitFor(() => {
			expect(ownedIds()).toEqual(["rule-a"]);
		});

		// Delete: a committed tombstone removes the remaining CSS.
		const tombstone = makeRule({
			css: "",
			enabled: false,
			version: 3,
			updatedAt: BASE_TIME + 40,
			deletedAt: BASE_TIME + 40,
			revisions: [
				{ version: 1, createdAt: BASE_TIME },
				{ version: 2, createdAt: BASE_TIME + 20 },
				{ version: 3, createdAt: BASE_TIME + 40 },
			],
		});
		harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-update",
			rule: tombstone,
		});

		await vi.waitFor(() => {
			expect(ownedIds()).toEqual([]);
		});

		// Every stored winner is the exact server record: no versions or
		// revisions were generated while propagating committed state.
		expect(storedRules(chrome)).toEqual([tombstone, disabled]);
		expect(harness.latest().messagesOfType("rule-update")).toHaveLength(0);

		content.dispose();
		controller.stop();
	});
});
