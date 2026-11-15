/**
 * A single-socket wrapper around the native browser `WebSocket`.
 *
 * Events from a replaced or intentionally closed socket are ignored, so each
 * connection reports at most one close to its owner.
 */
import type { WebSocketFactory, WebSocketLike } from "./types";

/** Callbacks the sync controller supplies to one connection. */
export interface SocketClientHandlers {
	onOpen(): void;
	onMessage(data: string): void;
	onClose(): void;
}

/** Construction options for {@link SocketClient}. */
export interface SocketClientOptions {
	url: string;
	createWebSocket: WebSocketFactory;
	handlers: SocketClientHandlers;
}

export class SocketClient {
	readonly #url: string;
	readonly #createWebSocket: WebSocketFactory;
	readonly #handlers: SocketClientHandlers;

	#socket: WebSocketLike | null = null;
	#opened = false;

	constructor(options: SocketClientOptions) {
		this.#url = options.url;
		this.#createWebSocket = options.createWebSocket;
		this.#handlers = options.handlers;
	}

	/** Whether a socket is connecting, open, or waiting to be closed. */
	get isActive(): boolean {
		return this.#socket !== null;
	}

	/** Whether the current socket has fired `open`. */
	get isOpen(): boolean {
		return this.#socket !== null && this.#opened;
	}

	/**
	 * Start a connection when none is active.
	 *
	 * @returns `false` when a socket already exists or the factory threw.
	 */
	connect(): boolean {
		if (this.#socket !== null) {
			return false;
		}

		let socket: WebSocketLike;
		try {
			socket = this.#createWebSocket(this.#url);
		} catch {
			return false;
		}

		this.#socket = socket;
		this.#opened = false;

		socket.onopen = () => {
			if (this.#socket !== socket) {
				return;
			}
			this.#opened = true;
			this.#handlers.onOpen();
		};

		socket.onmessage = (event) => {
			if (this.#socket !== socket || !this.#opened) {
				return;
			}
			if (typeof event.data === "string") {
				this.#handlers.onMessage(event.data);
			}
		};

		socket.onclose = () => {
			if (this.#socket !== socket) {
				return;
			}
			this.#detach();
			this.#handlers.onClose();
		};

		socket.onerror = () => {
			if (this.#socket !== socket) {
				return;
			}
			this.#detach();
			try {
				socket.close();
			} catch {
				// The error already ended this connection.
			}
			this.#handlers.onClose();
		};

		return true;
	}

	/**
	 * Send one JSON message.
	 *
	 * @returns `false` when no open socket accepted the message.
	 */
	send(message: unknown): boolean {
		const socket = this.#socket;
		if (socket === null || !this.#opened) {
			return false;
		}

		try {
			socket.send(JSON.stringify(message));
			return true;
		} catch {
			return false;
		}
	}

	/** Close the current socket without reporting a close. */
	close(): void {
		const socket = this.#socket;
		if (socket === null) {
			return;
		}
		this.#detach();
		try {
			socket.close();
		} catch {
			// Closing an already broken socket has no further effect.
		}
	}

	#detach(): void {
		this.#socket = null;
		this.#opened = false;
	}
}
