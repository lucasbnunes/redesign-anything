import type { StyleRule } from "@redesign-anything/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isFloatingControlEligible } from "./floating-controls";
import {
	type FloatingControlState,
	FloatingControls,
} from "./floating-controls-ui";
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

function state(
	overrides: Partial<FloatingControlState> = {},
): FloatingControlState {
	return { origin: ORIGIN, paused: false, eligible: true, ...overrides };
}

interface Harness {
	controls: FloatingControls;
	view: FakeFloatingView;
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
	const controls = new FloatingControls({
		document,
		loadView: view.loadView,
		createBridge: () => bridge.bridge,
	});

	return { controls, view, bridge };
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
});

describe("floating-control lifecycle", () => {
	it("mounts from an eligible published state", async () => {
		const harness = createHarness();

		harness.controls.update(state({ paused: true }));

		await vi.waitFor(() => {
			expect(harness.controls.mounted).toBe(true);
		});
		expect(harness.view.loadCount).toBe(1);
		expect(harness.view.latest?.options.paused).toBe(true);
		expect(harness.view.latest?.options.origin).toBe(ORIGIN);
		expect(host()).not.toBeNull();

		harness.controls.dispose();
	});

	it("loads nothing when the published state is ineligible", () => {
		const harness = createHarness();

		harness.controls.update(state({ eligible: false }));

		expect(harness.view.loadCount).toBe(0);
		expect(harness.controls.mounted).toBe(false);
		expect(host()).toBeNull();
	});

	it("waits for document.body before importing the view", async () => {
		const harness = createHarness();
		const body = document.body;
		body.remove();
		expect(document.body).toBeNull();

		harness.controls.update(state());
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

	it("updates the mounted control from later published states", async () => {
		const harness = createHarness();

		harness.controls.update(state());
		await vi.waitFor(() => {
			expect(harness.controls.mounted).toBe(true);
		});

		harness.controls.update(state({ paused: true }));

		expect(harness.view.mounts).toHaveLength(1);
		expect(harness.view.latest?.states.at(-1)).toEqual({
			origin: ORIGIN,
			paused: true,
		});
		expect(harness.view.loadCount).toBe(1);

		harness.controls.dispose();
	});

	it("imports the view once for the whole document", async () => {
		const harness = createHarness();

		harness.controls.update(state());
		await vi.waitFor(() => {
			expect(harness.controls.mounted).toBe(true);
		});

		harness.controls.update(state({ eligible: false }));
		expect(harness.controls.mounted).toBe(false);
		expect(host()).toBeNull();

		harness.controls.update(state());
		expect(harness.controls.mounted).toBe(true);
		expect(harness.view.loadCount).toBe(1);
		expect(harness.view.mounts).toHaveLength(2);

		harness.controls.dispose();
	});

	it("unmounts and remounts across published route eligibility", async () => {
		const harness = createHarness();

		harness.controls.update(state());
		await vi.waitFor(() => {
			expect(harness.controls.mounted).toBe(true);
		});

		harness.controls.update(state({ eligible: false }));
		expect(harness.controls.mounted).toBe(false);
		expect(host()).toBeNull();

		harness.controls.update(state());
		expect(harness.controls.mounted).toBe(true);
		expect(harness.view.loadCount).toBe(1);

		harness.controls.dispose();
	});

	it("mounts nothing when eligibility changes while the import is pending", async () => {
		const harness = createHarness({ deferred: true });

		harness.controls.update(state());
		expect(harness.view.loadCount).toBe(1);
		harness.controls.update(state({ eligible: false }));

		harness.view.resolve();
		await Promise.resolve();
		await Promise.resolve();

		expect(harness.controls.mounted).toBe(false);
		expect(harness.view.mounts).toHaveLength(0);

		// The loaded module is reused for a later eligible update.
		harness.controls.update(state());
		expect(harness.view.mounts).toHaveLength(1);
		expect(harness.view.loadCount).toBe(1);

		harness.controls.dispose();
	});

	it("mounts nothing after disposal resolves a pending import", async () => {
		const harness = createHarness({ deferred: true });

		harness.controls.update(state());
		harness.controls.dispose();
		harness.view.resolve();
		await Promise.resolve();
		await Promise.resolve();

		expect(harness.controls.mounted).toBe(false);
		expect(harness.view.mounts).toHaveLength(0);
	});

	it("unmounts the control on disposal", async () => {
		const harness = createHarness();

		harness.controls.update(state());
		await vi.waitFor(() => {
			expect(harness.controls.mounted).toBe(true);
		});

		harness.controls.dispose();

		expect(harness.controls.mounted).toBe(false);
		expect(harness.view.latest?.unmountCount).toBe(1);
		expect(host()).toBeNull();
	});

	it("hides and shows the mounted control on request", async () => {
		const harness = createHarness();

		harness.controls.update(state());
		await vi.waitFor(() => {
			expect(harness.controls.mounted).toBe(true);
		});

		const mountedHost = host();
		expect(mountedHost).not.toBeNull();

		harness.controls.setVisible(false);
		expect(harness.view.latest?.visibility).toEqual([true, false]);
		expect(mountedHost?.style.getPropertyValue("visibility")).toBe("hidden");

		harness.controls.setVisible(true);
		expect(harness.view.latest?.visibility).toEqual([true, false, true]);
		expect(mountedHost?.style.getPropertyValue("visibility")).toBe("visible");

		harness.controls.dispose();
	});

	it("remembers hidden visibility for a mount that is still loading", async () => {
		const harness = createHarness({ deferred: true });

		harness.controls.update(state());
		harness.controls.setVisible(false);
		harness.view.resolve();
		await vi.waitFor(() => {
			expect(harness.controls.mounted).toBe(true);
		});

		expect(harness.view.latest?.visibility).toEqual([false]);
		expect(host()?.style.getPropertyValue("visibility")).toBe("hidden");

		harness.controls.dispose();
	});
});
