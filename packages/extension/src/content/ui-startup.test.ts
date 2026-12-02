import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	CONTROL_STATE_EVENT,
	CONTROL_STATE_REQUEST_EVENT,
	type ControlState,
	ControlStatePublisher,
} from "./control-state";
import { CAPTURE_END_EVENT, CAPTURE_START_EVENT } from "./injector";
import {
	FakeFloatingView,
	recordingBridge,
	successResponse,
} from "./test/floating-control-fakes";
import { startUiEntry } from "./ui-startup";
import { FLOATING_TOGGLE_HOST_SELECTOR } from "./views/floating-toggle-contract";

const ORIGIN = "https://example.test";

function state(overrides: Partial<ControlState> = {}): ControlState {
	return { origin: ORIGIN, paused: false, eligible: true, ...overrides };
}

interface Harness {
	target: EventTarget;
	publisher: ControlStatePublisher;
	view: FakeFloatingView;
	entry: ReturnType<typeof startUiEntry>;
}

function createHarness(): Harness {
	const target = new EventTarget();
	const publisher = new ControlStatePublisher(target);
	const view = new FakeFloatingView();
	const bridge = recordingBridge(async (origin, paused) =>
		successResponse(origin, paused),
	);
	const entry = startUiEntry({
		document,
		eventTarget: target,
		loadView: view.loadView,
		createBridge: () => bridge.bridge,
	});

	return { target, publisher, view, entry };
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

describe("floating-control UI entry", () => {
	it("requests the current state once and mounts from it", async () => {
		const target = new EventTarget();
		const publisher = new ControlStatePublisher(target);
		publisher.update(state());

		const requests: Event[] = [];
		target.addEventListener(CONTROL_STATE_REQUEST_EVENT, (event) => {
			requests.push(event);
		});
		const view = new FakeFloatingView();
		const entry = startUiEntry({
			document,
			eventTarget: target,
			loadView: view.loadView,
			createBridge: () =>
				recordingBridge(async (origin, paused) =>
					successResponse(origin, paused),
				).bridge,
		});

		await vi.waitFor(() => {
			expect(entry.controls.mounted).toBe(true);
		});
		expect(requests).toHaveLength(1);
		expect(view.loadCount).toBe(1);
		expect(view.latest?.options.origin).toBe(ORIGIN);
		expect(host()).not.toBeNull();

		entry.dispose();
		publisher.dispose();
	});

	it("mounts nothing before the first published state", () => {
		const harness = createHarness();

		expect(harness.view.loadCount).toBe(0);
		expect(harness.entry.controls.mounted).toBe(false);
		expect(host()).toBeNull();

		harness.entry.dispose();
		harness.publisher.dispose();
	});

	it("drives mount, update, and unmount from published states", async () => {
		const harness = createHarness();

		harness.publisher.update(state());
		await vi.waitFor(() => {
			expect(harness.entry.controls.mounted).toBe(true);
		});

		harness.publisher.update(state({ paused: true }));
		expect(harness.view.latest?.states.at(-1)).toEqual({
			origin: ORIGIN,
			paused: true,
		});

		harness.publisher.update(state({ eligible: false }));
		expect(harness.entry.controls.mounted).toBe(false);
		expect(host()).toBeNull();

		harness.entry.dispose();
		harness.publisher.dispose();
	});

	it("ignores published payloads that are not complete state", () => {
		const harness = createHarness();

		harness.target.dispatchEvent(
			new CustomEvent(CONTROL_STATE_EVENT, {
				detail: { origin: ORIGIN, eligible: true },
			}),
		);
		harness.target.dispatchEvent(
			new CustomEvent(CONTROL_STATE_EVENT, { detail: null }),
		);

		expect(harness.view.loadCount).toBe(0);
		expect(harness.entry.controls.mounted).toBe(false);

		harness.entry.dispose();
		harness.publisher.dispose();
	});

	it("hides the control for a capture and restores it afterwards", async () => {
		const harness = createHarness();
		harness.publisher.update(state());
		await vi.waitFor(() => {
			expect(harness.entry.controls.mounted).toBe(true);
		});

		harness.target.dispatchEvent(new Event(CAPTURE_START_EVENT));
		expect(harness.view.latest?.visibility.at(-1)).toBe(false);
		expect(host()?.style.getPropertyValue("visibility")).toBe("hidden");

		harness.target.dispatchEvent(new Event(CAPTURE_END_EVENT));
		expect(harness.view.latest?.visibility.at(-1)).toBe(true);
		expect(host()?.style.getPropertyValue("visibility")).toBe("visible");

		harness.entry.dispose();
		harness.publisher.dispose();
	});

	it("does not resurrect an ineligible control when a capture ends", async () => {
		const harness = createHarness();
		harness.publisher.update(state());
		await vi.waitFor(() => {
			expect(harness.entry.controls.mounted).toBe(true);
		});

		harness.target.dispatchEvent(new Event(CAPTURE_START_EVENT));
		harness.publisher.update(state({ eligible: false }));
		expect(host()).toBeNull();

		harness.target.dispatchEvent(new Event(CAPTURE_END_EVENT));
		expect(harness.entry.controls.mounted).toBe(false);
		expect(host()).toBeNull();

		harness.entry.dispose();
		harness.publisher.dispose();
	});

	it("keeps a control that mounts during a capture hidden until it ends", async () => {
		const harness = createHarness();
		harness.publisher.update(state());
		await vi.waitFor(() => {
			expect(harness.entry.controls.mounted).toBe(true);
		});

		harness.target.dispatchEvent(new Event(CAPTURE_START_EVENT));
		harness.publisher.update(state({ eligible: false }));
		expect(host()).toBeNull();

		harness.publisher.update(state());
		await vi.waitFor(() => {
			expect(harness.entry.controls.mounted).toBe(true);
		});
		expect(harness.view.latest?.visibility.at(-1)).toBe(false);
		expect(host()?.style.getPropertyValue("visibility")).toBe("hidden");

		harness.target.dispatchEvent(new Event(CAPTURE_END_EVENT));
		expect(harness.view.latest?.visibility.at(-1)).toBe(true);
		expect(host()?.style.getPropertyValue("visibility")).toBe("visible");

		harness.entry.dispose();
		harness.publisher.dispose();
	});

	it("stops listening after disposal", async () => {
		const harness = createHarness();
		harness.publisher.update(state());
		await vi.waitFor(() => {
			expect(harness.entry.controls.mounted).toBe(true);
		});

		harness.entry.dispose();
		harness.publisher.update(state());

		expect(harness.entry.controls.mounted).toBe(false);
		expect(host()).toBeNull();
		expect(() => {
			harness.target.dispatchEvent(new Event(CAPTURE_START_EVENT));
		}).not.toThrow();

		harness.publisher.dispose();
	});
});
