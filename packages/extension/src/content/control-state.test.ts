import { beforeEach, describe, expect, it } from "vitest";
import {
	CONTROL_STATE_EVENT,
	CONTROL_STATE_REQUEST_EVENT,
	type ControlState,
	ControlStatePublisher,
	isControlState,
	requestControlState,
} from "./control-state";

interface Published {
	name: string;
	detail: unknown;
}

function recorder(target: EventTarget): Published[] {
	const events: Published[] = [];
	for (const name of [CONTROL_STATE_EVENT, CONTROL_STATE_REQUEST_EVENT]) {
		target.addEventListener(name, (event) => {
			events.push({ name, detail: (event as CustomEvent).detail });
		});
	}
	return events;
}

const STATE: ControlState = {
	origin: "https://example.test",
	paused: false,
	eligible: true,
};

describe("control state bridge", () => {
	let target: EventTarget;

	beforeEach(() => {
		target = new EventTarget();
	});

	it("publishes the state on every update", () => {
		const events = recorder(target);
		const publisher = new ControlStatePublisher(target);

		publisher.update(STATE);
		publisher.update({ ...STATE, paused: true });

		expect(events).toEqual([
			{ name: CONTROL_STATE_EVENT, detail: STATE },
			{ name: CONTROL_STATE_EVENT, detail: { ...STATE, paused: true } },
		]);
		expect(publisher.latest).toEqual({ ...STATE, paused: true });

		publisher.dispose();
	});

	it("answers a state request with the latest state", () => {
		const events = recorder(target);
		const publisher = new ControlStatePublisher(target);

		publisher.update({ ...STATE, paused: true });
		requestControlState(target);

		const published = events.filter(
			(event) => event.name === CONTROL_STATE_EVENT,
		);
		expect(published).toHaveLength(2);
		expect(published.at(-1)?.detail).toEqual({ ...STATE, paused: true });

		publisher.dispose();
	});

	it("publishes nothing when a request arrives before the first update", () => {
		const events = recorder(target);
		const publisher = new ControlStatePublisher(target);

		requestControlState(target);

		expect(
			events.filter((event) => event.name === CONTROL_STATE_EVENT),
		).toEqual([]);
		expect(publisher.latest).toBeNull();

		publisher.dispose();
	});

	it("limits the detail payload to origin, paused, and eligible", () => {
		const events = recorder(target);
		const publisher = new ControlStatePublisher(target);
		const extended = {
			...STATE,
			rules: [{ id: "rule-a" }],
			css: "body { color: red; }",
		} as ControlState;

		publisher.update(extended);
		requestControlState(target);

		for (const event of events) {
			if (event.name !== CONTROL_STATE_EVENT) {
				continue;
			}
			expect(Object.keys(event.detail as object).sort()).toEqual([
				"eligible",
				"origin",
				"paused",
			]);
			expect(event.detail).not.toHaveProperty("rules");
			expect(event.detail).not.toHaveProperty("css");
		}

		publisher.dispose();
	});

	it("stops answering requests after disposal", () => {
		const events = recorder(target);
		const publisher = new ControlStatePublisher(target);

		publisher.update(STATE);
		publisher.dispose();
		requestControlState(target);

		expect(
			events.filter((event) => event.name === CONTROL_STATE_EVENT),
		).toEqual([{ name: CONTROL_STATE_EVENT, detail: STATE }]);
	});

	it("accepts only complete bridge payloads", () => {
		expect(isControlState(STATE)).toBe(true);
		expect(isControlState({ ...STATE, origin: 42 })).toBe(false);
		expect(isControlState({ ...STATE, paused: "yes" })).toBe(false);
		expect(isControlState({ origin: STATE.origin })).toBe(false);
		expect(isControlState(null)).toBe(false);
		expect(isControlState("state")).toBe(false);
	});
});
