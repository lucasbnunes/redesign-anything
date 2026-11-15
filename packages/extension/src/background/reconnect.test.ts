import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	RECONNECT_BASE_DELAY_MS,
	RECONNECT_MAX_DELAY_MS,
	ReconnectScheduler,
} from "./reconnect";
import { systemClock } from "./types";

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

function makeScheduler(connect: () => void): ReconnectScheduler {
	return new ReconnectScheduler({ clock: systemClock, connect });
}

describe("ReconnectScheduler", () => {
	it("grows the delay after every scheduled retry", () => {
		const connect = vi.fn();
		const scheduler = makeScheduler(connect);

		scheduler.schedule();
		expect(scheduler.attempt).toBe(1);
		expect(scheduler.nextDelayMs).toBe(RECONNECT_BASE_DELAY_MS);

		vi.advanceTimersByTime(RECONNECT_BASE_DELAY_MS - 1);
		expect(connect).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(connect).toHaveBeenCalledTimes(1);

		scheduler.schedule();
		expect(scheduler.nextDelayMs).toBe(RECONNECT_BASE_DELAY_MS * 2);
		vi.advanceTimersByTime(RECONNECT_BASE_DELAY_MS * 2 - 1);
		expect(connect).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(1);
		expect(connect).toHaveBeenCalledTimes(2);

		scheduler.schedule();
		expect(scheduler.nextDelayMs).toBe(RECONNECT_BASE_DELAY_MS * 4);
		vi.advanceTimersByTime(RECONNECT_BASE_DELAY_MS * 4);
		expect(connect).toHaveBeenCalledTimes(3);
	});

	it("caps the delay at the maximum", () => {
		const connect = vi.fn();
		const scheduler = makeScheduler(connect);

		for (let index = 0; index < 10; index += 1) {
			scheduler.schedule();
			vi.advanceTimersByTime(scheduler.nextDelayMs ?? 0);
		}

		expect(connect).toHaveBeenCalledTimes(10);

		scheduler.schedule();
		expect(scheduler.nextDelayMs).toBe(RECONNECT_MAX_DELAY_MS);
		vi.advanceTimersByTime(RECONNECT_MAX_DELAY_MS - 1);
		expect(connect).toHaveBeenCalledTimes(10);
		vi.advanceTimersByTime(1);
		expect(connect).toHaveBeenCalledTimes(11);
	});

	it("keeps one pending timer when disconnects repeat", () => {
		const connect = vi.fn();
		const scheduler = makeScheduler(connect);

		scheduler.schedule();
		const delay = scheduler.nextDelayMs;
		scheduler.schedule();
		scheduler.schedule();

		expect(scheduler.attempt).toBe(1);
		expect(scheduler.nextDelayMs).toBe(delay);

		vi.advanceTimersByTime(delay ?? 0);
		expect(connect).toHaveBeenCalledTimes(1);
	});

	it("reset cancels the timer and restarts the sequence", () => {
		const connect = vi.fn();
		const scheduler = makeScheduler(connect);

		scheduler.schedule();
		scheduler.schedule();
		vi.advanceTimersByTime(RECONNECT_BASE_DELAY_MS);
		expect(connect).toHaveBeenCalledTimes(1);

		scheduler.schedule();
		scheduler.reset();
		expect(scheduler.attempt).toBe(0);
		expect(scheduler.pending).toBe(false);
		expect(scheduler.nextDelayMs).toBeNull();

		vi.advanceTimersByTime(RECONNECT_MAX_DELAY_MS);
		expect(connect).toHaveBeenCalledTimes(1);

		scheduler.schedule();
		expect(scheduler.nextDelayMs).toBe(RECONNECT_BASE_DELAY_MS);
	});

	it("wakeNow attempts immediately and keeps the attempt count", () => {
		const connect = vi.fn();
		const scheduler = makeScheduler(connect);

		scheduler.schedule();
		scheduler.schedule();
		vi.advanceTimersByTime(RECONNECT_BASE_DELAY_MS);
		expect(connect).toHaveBeenCalledTimes(1);

		scheduler.schedule();
		expect(scheduler.attempt).toBe(2);
		scheduler.wakeNow();
		expect(connect).toHaveBeenCalledTimes(2);
		expect(scheduler.pending).toBe(false);
		expect(scheduler.attempt).toBe(2);
	});
});
