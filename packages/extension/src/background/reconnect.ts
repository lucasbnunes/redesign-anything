/**
 * Exponential reconnect scheduling for the background socket.
 *
 * While the worker is awake, each failed connection waits longer than the
 * previous one. A successful handshake resets the sequence. The scheduler
 * owns no socket or Chrome API; the controller supplies the connect action.
 */
import type { Clock } from "./types";

/** The first retry delay after a disconnect. */
export const RECONNECT_BASE_DELAY_MS = 1_000;

/** The longest delay between retry attempts. */
export const RECONNECT_MAX_DELAY_MS = 30_000;

/** The multiplier applied after every failed attempt. */
export const RECONNECT_BACKOFF_FACTOR = 2;

/** Construction options for {@link ReconnectScheduler}. */
export interface ReconnectSchedulerOptions {
	clock: Clock;
	connect: () => void;
	baseDelayMs?: number;
	maxDelayMs?: number;
	factor?: number;
}

export class ReconnectScheduler {
	readonly #clock: Clock;
	readonly #connect: () => void;
	readonly #baseDelayMs: number;
	readonly #maxDelayMs: number;
	readonly #factor: number;

	#timer: unknown = null;
	#attempt = 0;

	constructor(options: ReconnectSchedulerOptions) {
		this.#clock = options.clock;
		this.#connect = options.connect;
		this.#baseDelayMs = options.baseDelayMs ?? RECONNECT_BASE_DELAY_MS;
		this.#maxDelayMs = options.maxDelayMs ?? RECONNECT_MAX_DELAY_MS;
		this.#factor = options.factor ?? RECONNECT_BACKOFF_FACTOR;
	}

	/** The number of retries already scheduled since the last reset. */
	get attempt(): number {
		return this.#attempt;
	}

	/** Whether a backoff timer is pending. */
	get pending(): boolean {
		return this.#timer !== null;
	}

	/** The delay the next scheduled attempt will use, or `null` when idle. */
	get nextDelayMs(): number | null {
		if (this.#timer === null) {
			return null;
		}
		return this.#delayFor(this.#attempt - 1);
	}

	/**
	 * Schedule the next attempt with growing backoff.
	 *
	 * Repeated calls while a timer is pending keep the existing timer, so
	 * duplicate disconnect signals cannot accelerate retries.
	 */
	schedule(): void {
		if (this.#timer !== null) {
			return;
		}

		const delay = this.#delayFor(this.#attempt);
		this.#attempt += 1;
		this.#timer = this.#clock.setTimeout(() => {
			this.#timer = null;
			this.#connect();
		}, delay);
	}

	/** Cancel a pending timer and clear the backoff sequence. */
	reset(): void {
		this.#cancelTimer();
		this.#attempt = 0;
	}

	/** Cancel a pending timer without changing the backoff sequence. */
	cancel(): void {
		this.#cancelTimer();
	}

	/**
	 * Try to connect immediately, replacing any pending backoff timer.
	 *
	 * The attempt counter is kept, so a wake trigger does not shorten the
	 * backoff after a later failure.
	 */
	wakeNow(): void {
		this.#cancelTimer();
		this.#connect();
	}

	#cancelTimer(): void {
		if (this.#timer === null) {
			return;
		}
		this.#clock.clearTimeout(this.#timer);
		this.#timer = null;
	}

	#delayFor(attempt: number): number {
		const delay = this.#baseDelayMs * this.#factor ** attempt;
		return Math.min(delay, this.#maxDelayMs);
	}
}
