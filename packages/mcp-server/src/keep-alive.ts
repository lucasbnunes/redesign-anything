/**
 * Application-level keep-alive for bridge WebSocket peers.
 *
 * Browser JavaScript cannot answer WebSocket protocol ping frames, so both
 * sides exchange the JSON `ping`/`pong` messages defined in the shared RPC
 * schemas. A peer that fails to answer one ping is considered stale and its
 * socket is terminated.
 */
import { PROTOCOL_VERSION } from "@redesign-anything/shared";
import { systemTimers, type TimerApi } from "./timers.js";

/**
 * Production keep-alive interval, matching the extension client.
 */
export const DEFAULT_KEEPALIVE_INTERVAL_MS = 20_000;

/**
 * Options for {@link KeepAliveMonitor}.
 */
export interface KeepAliveMonitorOptions {
	/** Interval between pings in milliseconds. */
	intervalMs?: number;
	/** Scheduler used for the interval, injectable for fake timers. */
	timers?: TimerApi;
	/** Whether the socket can still send. */
	isOpen: () => boolean;
	/** Send one application-level ping. */
	sendPing: () => void;
	/** Terminate the stale socket. */
	onStale: () => void;
}

/**
 * Send periodic pings on one socket and terminate it after a missed pong.
 *
 * The monitor sends nothing until {@link start} runs. Every inbound pong must
 * call {@link receivePong}; a tick that finds an outstanding ping closes the
 * connection instead of sending a second one.
 */
export class KeepAliveMonitor {
	readonly #intervalMs: number;
	readonly #timers: TimerApi;
	readonly #isOpen: () => boolean;
	readonly #sendPing: () => void;
	readonly #onStale: () => void;

	#timer: unknown = null;
	#awaitingPong = false;
	#started = false;

	constructor(options: KeepAliveMonitorOptions) {
		this.#intervalMs = options.intervalMs ?? DEFAULT_KEEPALIVE_INTERVAL_MS;
		this.#timers = options.timers ?? systemTimers;
		this.#isOpen = options.isOpen;
		this.#sendPing = options.sendPing;
		this.#onStale = options.onStale;
	}

	/** Whether an interval is running. */
	get running(): boolean {
		return this.#started;
	}

	/** Whether a ping is still waiting for its pong. */
	get awaitingPong(): boolean {
		return this.#awaitingPong;
	}

	/** Begin periodic pings. Calling it twice keeps one interval. */
	start(): void {
		if (this.#started) {
			return;
		}
		this.#started = true;
		this.#awaitingPong = false;
		this.#timer = this.#timers.setInterval(() => {
			this.#tick();
		}, this.#intervalMs);
	}

	/** Stop pinging and forget the outstanding ping. */
	stop(): void {
		if (this.#timer !== null) {
			this.#timers.clearInterval(this.#timer);
			this.#timer = null;
		}
		this.#started = false;
		this.#awaitingPong = false;
	}

	/** Record a pong for the outstanding ping. */
	receivePong(): void {
		this.#awaitingPong = false;
	}

	#tick(): void {
		if (!this.#started) {
			return;
		}
		if (!this.#isOpen()) {
			this.stop();
			return;
		}
		if (this.#awaitingPong) {
			// The previous ping was not answered: the peer is stale.
			this.stop();
			this.#onStale();
			return;
		}

		try {
			this.#sendPing();
		} catch {
			this.stop();
			this.#onStale();
			return;
		}
		this.#awaitingPong = true;
	}
}

/**
 * Build the JSON ping message sent by the monitor.
 */
export function keepAlivePingMessage(): string {
	return JSON.stringify({ protocolVersion: PROTOCOL_VERSION, type: "ping" });
}

/**
 * Build the JSON pong response.
 */
export function keepAlivePongMessage(): string {
	return JSON.stringify({ protocolVersion: PROTOCOL_VERSION, type: "pong" });
}
