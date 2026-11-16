import type { StyleRule } from "@redesign-anything/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	FloatingControls,
	isFloatingControlEligible,
} from "./floating-controls";
import { WidgetCaptureHooks } from "./injector";
import {
	FakeFloatingView,
	failureResponse,
	recordingBridge,
	successResponse,
} from "./test/floating-control-fakes";
import { FLOATING_TOGGLE_HOST_SELECTOR } from "./views/floating-toggle-contract";

const ORIGIN = "https://example.test";
const ROUTE_A = `${ORIGIN}/app/a`;
const ROUTE_B = `${ORIGIN}/app/b`;
const ROUTE_C = `${ORIGIN}/elsewhere`;

function makeRule(overrides: Partial<StyleRule> = {}): StyleRule {
	return {
		id: "rule-a",
		name: "Fixture rule",
		urlPattern: ROUTE_A,
		patternType: "exact",
		css: "body { color: red; }",
		enabled: true,
		version: 1,
		updatedAt: 1_700_000_000_000,
		revisions: [{ version: 1, createdAt: 1_700_000_000_000 }],
		...overrides,
	};
}

function input(
	rules: readonly StyleRule[],
	href = ROUTE_A,
	pausedOrigins: readonly string[] = [],
) {
	return { rules, pausedOrigins, location: { href, origin: ORIGIN } };
}

interface Harness {
	controls: FloatingControls;
	view: FakeFloatingView;
	hooks: WidgetCaptureHooks;
	bridge: ReturnType<typeof recordingBridge>;
}

function createHarness(
	options: { failBridge?: boolean; deferred?: boolean } = {},
): Harness {
	const view = new FakeFloatingView();
	if (options.deferred === true) {
		view.deferred = true;
	}

	const bridge = recordingBridge(async (origin, paused) =>
		options.failBridge === true
			? failureResponse("STORAGE_WRITE_FAILED", "Could not write storage")
			: successResponse(origin, paused),
	);
	const hooks = new WidgetCaptureHooks(new EventTarget());
	const controls = new FloatingControls({
		document,
		widgetHooks: hooks,
		loadView: view.loadView,
		createBridge: () => bridge.bridge,
	});

	return { controls, view, hooks, bridge };
}

function host(): HTMLElement | null {
	return document.body.querySelector<HTMLElement>(
		FLOATING_TOGGLE_HOST_SELECTOR,
	);
}

beforeEach(() => {
	if (document.body === null) {
		document.documentElement.appendChild(document.createElement("body"));
	}
	document.body.replaceChildren();
});

describe("floating-control eligibility", () => {
	it("requires an enabled, non-deleted rule that matches the URL", () => {
		expect(isFloatingControlEligible([makeRule()], ROUTE_A)).toBe(true);
		expect(
			isFloatingControlEligible([makeRule({ enabled: false })], ROUTE_A),
		).toBe(false);
		expect(
			isFloatingControlEligible(
				[makeRule({ deletedAt: 1_700_000_000_100 })],
				ROUTE_A,
			),
		).toBe(false);
		expect(isFloatingControlEligible([makeRule()], ROUTE_B)).toBe(false);
		expect(isFloatingControlEligible([], ROUTE_A)).toBe(false);
	});

	it("keeps the control while the origin is paused", async () => {
		const harness = createHarness();

		harness.controls.update(input([makeRule()], ROUTE_A, [ORIGIN]));

		await vi.waitFor(() => {
			expect(harness.controls.mounted).toBe(true);
		});
		expect(harness.view.loadCount).toBe(1);
		expect(harness.view.latest?.options.paused).toBe(true);
		expect(harness.view.latest?.options.origin).toBe(ORIGIN);
		expect(harness.hooks.size).toBe(1);

		// Authoritative refresh while paused only re-renders.
		harness.controls.update(input([makeRule()], ROUTE_A, [ORIGIN]));
		expect(harness.view.mounts).toHaveLength(1);
		expect(harness.view.latest?.states.at(-1)).toEqual({
			origin: ORIGIN,
			paused: true,
		});

		harness.controls.dispose();
	});

	it("loads nothing when every rule is ineligible", () => {
		const harness = createHarness();

		harness.controls.update(input([makeRule({ enabled: false })]));
		harness.controls.update(input([makeRule()], ROUTE_C));
		harness.controls.update(input([]));

		expect(harness.view.loadCount).toBe(0);
		expect(harness.controls.mounted).toBe(false);
		expect(host()).toBeNull();
	});

	it("does not mutate the validated rule records it receives", async () => {
		const rules = Object.freeze([
			Object.freeze(makeRule()),
			Object.freeze(makeRule({ id: "rule-b", enabled: false })),
		]);
		const harness = createHarness();

		harness.controls.update(input(rules));
		await vi.waitFor(() => {
			expect(harness.controls.mounted).toBe(true);
		});
		harness.controls.update(input(rules, ROUTE_A, [ORIGIN]));

		expect(rules[0]).toEqual(makeRule());
		expect(rules[1]?.enabled).toBe(false);

		harness.controls.dispose();
	});
});

describe("floating-control lifecycle", () => {
	it("waits for document.body before importing the view", async () => {
		const harness = createHarness();
		const body = document.body;
		body.remove();
		expect(document.body).toBeNull();

		harness.controls.update(input([makeRule()]));
		expect(harness.view.loadCount).toBe(0);

		document.documentElement.appendChild(document.createElement("body"));
		document.dispatchEvent(new Event("DOMContentLoaded"));

		await vi.waitFor(() => {
			expect(harness.view.loadCount).toBe(1);
			expect(harness.controls.mounted).toBe(true);
		});
		expect(host()).not.toBeNull();

		harness.controls.dispose();
	});

	it("imports the view once for the whole document", async () => {
		const harness = createHarness();

		harness.controls.update(input([makeRule()]));
		await vi.waitFor(() => {
			expect(harness.controls.mounted).toBe(true);
		});

		harness.controls.update(input([]));
		expect(harness.controls.mounted).toBe(false);
		expect(host()).toBeNull();

		harness.controls.update(input([makeRule()]));
		expect(harness.controls.mounted).toBe(true);
		expect(harness.view.loadCount).toBe(1);
		expect(harness.view.mounts).toHaveLength(2);

		harness.controls.dispose();
	});

	it("removes and restores the control across route transitions", async () => {
		const harness = createHarness();
		const ruleB = makeRule({ id: "rule-b", urlPattern: ROUTE_B });

		harness.controls.update(input([makeRule(), ruleB], ROUTE_A));
		await vi.waitFor(() => {
			expect(harness.controls.mounted).toBe(true);
		});

		harness.controls.update(input([makeRule(), ruleB], ROUTE_C));
		expect(harness.controls.mounted).toBe(false);
		expect(host()).toBeNull();
		expect(harness.hooks.size).toBe(0);

		harness.controls.update(input([makeRule(), ruleB], ROUTE_B));
		expect(harness.controls.mounted).toBe(true);
		expect(harness.view.loadCount).toBe(1);
		expect(harness.hooks.size).toBe(1);

		harness.controls.dispose();
	});

	it("mounts nothing when eligibility changes while the import is pending", async () => {
		const harness = createHarness({ deferred: true });

		harness.controls.update(input([makeRule()]));
		expect(harness.view.loadCount).toBe(1);
		harness.controls.update(input([]));

		harness.view.resolve();
		await Promise.resolve();
		await Promise.resolve();

		expect(harness.controls.mounted).toBe(false);
		expect(harness.view.mounts).toHaveLength(0);
		expect(harness.hooks.size).toBe(0);

		// The loaded module is reused for a later eligible update.
		harness.controls.update(input([makeRule()]));
		expect(harness.view.mounts).toHaveLength(1);
		expect(harness.view.loadCount).toBe(1);

		harness.controls.dispose();
	});

	it("mounts nothing after disposal resolves a pending import", async () => {
		const harness = createHarness({ deferred: true });

		harness.controls.update(input([makeRule()]));
		harness.controls.dispose();
		harness.view.resolve();
		await Promise.resolve();
		await Promise.resolve();

		expect(harness.controls.mounted).toBe(false);
		expect(harness.view.mounts).toHaveLength(0);
	});

	it("unmounts the control and disposes its capture registration on disposal", async () => {
		const harness = createHarness();

		harness.controls.update(input([makeRule()]));
		await vi.waitFor(() => {
			expect(harness.controls.mounted).toBe(true);
		});
		expect(harness.hooks.size).toBe(1);

		harness.controls.dispose();

		expect(harness.controls.mounted).toBe(false);
		expect(harness.view.latest?.unmountCount).toBe(1);
		expect(harness.hooks.size).toBe(0);
		expect(host()).toBeNull();
	});

	it("registers with the real capture hooks and toggles host visibility", async () => {
		const harness = createHarness();

		harness.controls.update(input([makeRule()]));
		await vi.waitFor(() => {
			expect(harness.controls.mounted).toBe(true);
		});

		const mountedHost = host();
		expect(mountedHost).not.toBeNull();

		harness.hooks.setVisible(false);
		expect(harness.view.latest?.visibility).toEqual([false]);
		expect(mountedHost?.style.getPropertyValue("visibility")).toBe("hidden");

		harness.hooks.setVisible(true);
		expect(harness.view.latest?.visibility).toEqual([false, true]);
		expect(mountedHost?.style.getPropertyValue("visibility")).toBe("visible");

		harness.controls.dispose();
	});
});
