/**
 * Popup state controller tests.
 *
 * Reads are settled by the test so activation and navigation races are
 * deterministic: a late prior-tab read must never replace a newer context, and
 * disposal must invalidate every pending read and remove every listener.
 */
import { describe, expect, it } from "vitest";
import type { PopupChromeSnapshot } from "../lib/chrome-adapter";
import {
	boundPopupMessage,
	isOriginPaused,
	MAX_POPUP_ERROR_LENGTH,
	PopupStateController,
	selectMatchingRules,
} from "../lib/popup-state";
import { makeRule, ScriptedPopupAdapter } from "./fakes";

const URL = "https://example.test/page";
const ORIGIN = "https://example.test";

function snapshot(
	overrides: Partial<PopupChromeSnapshot> = {},
): PopupChromeSnapshot {
	return {
		tab: {
			kind: "eligible",
			tab: { tabId: 7, url: URL, origin: ORIGIN },
		},
		rules: [makeRule()],
		pausedOrigins: [],
		...overrides,
	};
}

async function settle(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("matching-rule selection", () => {
	it("lists enabled, disabled, and paused matches but never tombstones", () => {
		const rules = [
			makeRule({ id: "rule-a", enabled: true }),
			makeRule({ id: "rule-b", enabled: false, name: "Disabled rule" }),
			makeRule({
				id: "rule-deleted",
				deletedAt: 1_700_000_000_500,
			}),
			makeRule({
				id: "rule-elsewhere",
				urlPattern: "https://other.test/*",
			}),
		];

		const matches = selectMatchingRules(rules, URL);

		expect(matches.map((rule) => rule.id)).toEqual(["rule-a", "rule-b"]);
		expect(matches.map((rule) => rule.enabled)).toEqual([true, false]);
	});

	it("orders matches with the shared cascade comparator", () => {
		const rules = [
			makeRule({
				id: "rule-exact",
				urlPattern: URL,
				patternType: "exact",
				priority: 0,
			}),
			makeRule({
				id: "rule-glob",
				urlPattern: "https://example.test/*",
				patternType: "glob",
				priority: 0,
			}),
			makeRule({
				id: "rule-high",
				urlPattern: "https://example.test/*",
				patternType: "glob",
				priority: 5,
			}),
			makeRule({
				id: "rule-low",
				urlPattern: "https://example.test/*",
				patternType: "glob",
				priority: -5,
			}),
		];

		expect(selectMatchingRules(rules, URL).map((rule) => rule.id)).toEqual([
			"rule-low",
			"rule-glob",
			"rule-exact",
			"rule-high",
		]);
	});

	it("detects a paused origin exactly", () => {
		expect(isOriginPaused([ORIGIN], ORIGIN)).toBe(true);
		expect(isOriginPaused(["https://other.test"], ORIGIN)).toBe(false);
		expect(isOriginPaused([], ORIGIN)).toBe(false);
	});
});

describe("popup state controller", () => {
	it("starts in loading and commits the first read", async () => {
		const adapter = new ScriptedPopupAdapter();
		const controller = new PopupStateController({ adapter });

		controller.start();
		expect(controller.getSnapshot()).toEqual({ status: "loading" });
		expect(adapter.listenerCount).toBe(1);

		adapter.reads[0]?.resolve(snapshot({ pausedOrigins: [ORIGIN] }));
		await settle();

		expect(controller.getSnapshot()).toEqual({
			status: "ready",
			tab: snapshot().tab,
			rules: [makeRule()],
			pausedOrigins: [ORIGIN],
		});
		controller.dispose();
	});

	it("discards a late read for a previous tab", async () => {
		const adapter = new ScriptedPopupAdapter();
		const controller = new PopupStateController({ adapter });

		controller.start();
		// A storage or activation event opens a newer generation.
		adapter.emit();
		expect(adapter.reads).toHaveLength(2);

		const newer = snapshot({
			tab: {
				kind: "eligible",
				tab: {
					tabId: 8,
					url: "https://other.test/page",
					origin: "https://other.test",
				},
			},
			rules: [makeRule({ id: "rule-new" })],
		});
		adapter.reads[1]?.resolve(newer);
		await settle();
		expect(controller.getSnapshot()).toMatchObject({
			status: "ready",
			tab: newer.tab,
		});

		adapter.reads[0]?.resolve(snapshot());
		await settle();

		expect(controller.getSnapshot()).toMatchObject({
			status: "ready",
			tab: newer.tab,
			rules: [makeRule({ id: "rule-new" })],
		});
		controller.dispose();
	});

	it("keeps the newest read when an older one resolves first", async () => {
		const adapter = new ScriptedPopupAdapter();
		const controller = new PopupStateController({ adapter });

		controller.start();
		adapter.emit();

		const newer = snapshot({
			tab: {
				kind: "unavailable",
				reason: "unsupported-url",
			},
		});
		adapter.reads[0]?.resolve(snapshot());
		await settle();
		adapter.reads[1]?.resolve(newer);
		await settle();

		expect(controller.getSnapshot()).toMatchObject({
			status: "ready",
			tab: { kind: "unavailable", reason: "unsupported-url" },
		});
		controller.dispose();
	});

	it("commits a bounded error when a read fails", async () => {
		const adapter = new ScriptedPopupAdapter();
		const controller = new PopupStateController({ adapter });

		controller.start();
		adapter.reads[0]?.reject(new Error("x".repeat(2_000)));
		await settle();

		const state = controller.getSnapshot();
		expect(state.status).toBe("error");
		if (state.status === "error") {
			expect(state.message.length).toBe(MAX_POPUP_ERROR_LENGTH);
			expect(state.message.endsWith("…")).toBe(true);
		}
		controller.dispose();
	});

	it("removes every subscription and invalidates pending reads on dispose", async () => {
		const adapter = new ScriptedPopupAdapter();
		const controller = new PopupStateController({ adapter });

		controller.start();
		controller.dispose();

		expect(adapter.listenerCount).toBe(0);
		expect(adapter.unsubscribeCount).toBe(1);

		adapter.reads[0]?.resolve(snapshot());
		await settle();
		expect(controller.getSnapshot()).toEqual({ status: "loading" });

		// A disposed controller ignores events and explicit refreshes.
		adapter.emit();
		await controller.refresh();
		expect(adapter.reads).toHaveLength(1);
	});

	it("can restart after a strict-mode unmount cycle", async () => {
		const adapter = new ScriptedPopupAdapter();
		const controller = new PopupStateController({ adapter });

		controller.start();
		controller.dispose();
		controller.start();

		expect(adapter.listenerCount).toBe(1);
		expect(adapter.reads).toHaveLength(2);

		adapter.reads[1]?.resolve(snapshot());
		await settle();
		expect(controller.getSnapshot()).toMatchObject({ status: "ready" });
		controller.dispose();
	});

	it("refreshes on a subscription event", async () => {
		const adapter = new ScriptedPopupAdapter();
		const controller = new PopupStateController({ adapter });

		controller.start();
		adapter.reads[0]?.resolve(snapshot());
		await settle();

		adapter.emit();
		adapter.reads[1]?.resolve(
			snapshot({ rules: [makeRule({ id: "rule-updated" })] }),
		);
		await settle();

		expect(controller.getSnapshot()).toMatchObject({
			rules: [makeRule({ id: "rule-updated" })],
		});
		controller.dispose();
	});

	it("bounds an arbitrary message exactly once", () => {
		expect(boundPopupMessage("  short  ")).toBe("short");
		expect(boundPopupMessage("y".repeat(MAX_POPUP_ERROR_LENGTH))).toHaveLength(
			MAX_POPUP_ERROR_LENGTH,
		);
	});
});

describe("popup state controller failure handling", () => {
	it("recovers from an error after a successful read", async () => {
		const adapter = new ScriptedPopupAdapter();
		const controller = new PopupStateController({ adapter });

		controller.start();
		adapter.reads[0]?.reject(new Error("unavailable"));
		await settle();
		expect(controller.getSnapshot().status).toBe("error");

		adapter.emit();
		adapter.reads[1]?.resolve(snapshot());
		await settle();
		expect(controller.getSnapshot()).toMatchObject({ status: "ready" });
		controller.dispose();
	});
});
