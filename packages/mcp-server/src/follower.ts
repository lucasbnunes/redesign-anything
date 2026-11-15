/**
 * A follower's persistent connection to the current leader.
 *
 * The socket exists even while the follower is idle so leader loss is detected
 * immediately. Application-level ping/pong keeps the connection healthy; a
 * closed socket (including one that never opened) reports back to the
 * coordinator, which runs the jittered election and reconnects losers.
 */
import {
	PROTOCOL_VERSION,
	WebSocketMessageSchema,
} from "@redesign-anything/shared";
import { type RawData, WebSocket } from "ws";
import {
	DEFAULT_KEEPALIVE_INTERVAL_MS,
	KeepAliveMonitor,
} from "./keep-alive.js";
import { systemTimers, type TimerApi } from "./timers.js";

/**
 * Creates the client socket. Tests can inject a scripted implementation.
 */
export type WebSocketFactory = (url: string) => WebSocket;

/**
 * Options for {@link FollowerConnection}.
 */
export interface FollowerConnectionOptions {
	/** `ws://127.0.0.1:<port>/follower` of the current leader. */
	url: string;
	/** Called whenever the socket ends without {@link FollowerConnection.stop}. */
	onClose: () => void;
	/** Called after a successful open and hello. */
	onOpen?: (() => void) | undefined;
	/** Records peer protocol errors and local decoding failures. */
	onProtocolError?: ((message: string) => void) | undefined;
	/** Keep-alive interval in milliseconds. */
	keepAliveIntervalMs?: number;
	/** Scheduler used for keep-alive, injectable for fake timers. */
	timers?: TimerApi;
	/** Socket constructor, injectable for tests. */
	createWebSocket?: WebSocketFactory;
}

function rawDataText(data: RawData): string {
	if (typeof data === "string") {
		return data;
	}
	if (Buffer.isBuffer(data)) {
		return data.toString("utf8");
	}
	if (data instanceof ArrayBuffer) {
		return Buffer.from(data).toString("utf8");
	}
	return Buffer.concat(data).toString("utf8");
}

/**
 * One persistent follower connection.
 */
export class FollowerConnection {
	readonly #url: string;
	readonly #onClose: () => void;
	readonly #onOpen: (() => void) | undefined;
	readonly #onProtocolError: ((message: string) => void) | undefined;
	readonly #keepAliveIntervalMs: number;
	readonly #timers: TimerApi;
	readonly #createWebSocket: WebSocketFactory;

	#socket: WebSocket | undefined;
	#keepAlive: KeepAliveMonitor | undefined;
	#stopped = true;

	constructor(options: FollowerConnectionOptions) {
		this.#url = options.url;
		this.#onClose = options.onClose;
		this.#onOpen = options.onOpen;
		this.#onProtocolError = options.onProtocolError;
		this.#keepAliveIntervalMs =
			options.keepAliveIntervalMs ?? DEFAULT_KEEPALIVE_INTERVAL_MS;
		this.#timers = options.timers ?? systemTimers;
		this.#createWebSocket =
			options.createWebSocket ?? ((url) => new WebSocket(url));
	}

	/** Whether a socket is connecting or open. */
	get active(): boolean {
		return this.#socket !== undefined;
	}

	/** Whether the current socket completed its open handshake. */
	get connected(): boolean {
		return this.#socket?.readyState === WebSocket.OPEN;
	}

	/**
	 * Open the follower socket when none is active.
	 *
	 * A failed connection attempt ends in a close event, which schedules the
	 * next election or reconnect; repeated calls during that cycle are no-ops.
	 */
	start(): void {
		this.#stopped = false;
		if (this.#socket !== undefined) {
			return;
		}

		let socket: WebSocket;
		try {
			socket = this.#createWebSocket(this.#url);
		} catch {
			// Report asynchronously so the caller can finish its own setup.
			this.#timers.setTimeout(() => {
				if (!this.#stopped) {
					this.#onClose();
				}
			}, 0);
			return;
		}

		this.#socket = socket;

		socket.on("open", () => {
			if (this.#socket !== socket) {
				return;
			}
			this.#send({
				protocolVersion: PROTOCOL_VERSION,
				type: "follower-hello",
			});
			this.#startKeepAlive(socket);
			this.#onOpen?.();
		});

		socket.on("message", (data) => {
			if (this.#socket !== socket) {
				return;
			}
			this.#handleMessage(data);
		});

		socket.on("close", () => {
			if (this.#socket !== socket) {
				return;
			}
			this.#keepAlive?.stop();
			this.#keepAlive = undefined;
			this.#socket = undefined;
			if (!this.#stopped) {
				this.#onClose();
			}
		});

		socket.on("error", () => {
			// A close event follows; terminating makes that deterministic.
			socket.terminate();
		});
	}

	/** Close intentionally; no close callback runs. */
	stop(): void {
		this.#stopped = true;
		this.#keepAlive?.stop();
		this.#keepAlive = undefined;
		const socket = this.#socket;
		this.#socket = undefined;
		socket?.terminate();
	}

	#send(message: unknown): boolean {
		const socket = this.#socket;
		if (socket === undefined || socket.readyState !== WebSocket.OPEN) {
			return false;
		}
		try {
			socket.send(JSON.stringify(message));
			return true;
		} catch {
			return false;
		}
	}

	#startKeepAlive(socket: WebSocket): void {
		this.#keepAlive?.stop();
		this.#keepAlive = new KeepAliveMonitor({
			intervalMs: this.#keepAliveIntervalMs,
			timers: this.#timers,
			isOpen: () => socket.readyState === WebSocket.OPEN,
			sendPing: () => {
				this.#send({ protocolVersion: PROTOCOL_VERSION, type: "ping" });
			},
			onStale: () => {
				socket.terminate();
			},
		});
		this.#keepAlive.start();
	}

	#handleMessage(data: RawData): void {
		let parsed: unknown;
		try {
			parsed = JSON.parse(rawDataText(data));
		} catch {
			this.#onProtocolError?.("Leader message was not valid JSON");
			return;
		}

		const result = WebSocketMessageSchema.safeParse(parsed);
		if (!result.success) {
			this.#onProtocolError?.(
				result.error.issues[0]?.message ?? "Leader message failed validation",
			);
			return;
		}

		switch (result.data.type) {
			case "ping":
				this.#send({ protocolVersion: PROTOCOL_VERSION, type: "pong" });
				return;
			case "pong":
				this.#keepAlive?.receivePong();
				return;
			case "protocol-error":
				this.#onProtocolError?.(`${result.data.code}: ${result.data.message}`);
				return;
			default:
				// Committed updates and summaries are informational for a
				// follower: its MCP calls always read through the leader.
				return;
		}
	}
}
