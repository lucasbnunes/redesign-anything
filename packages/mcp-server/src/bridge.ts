/**
 * The loopback HTTP/WebSocket bridge.
 *
 * Only one MCP process owns `127.0.0.1:43120`; the winner serves `/rpc` for
 * follower forwarding, `/ws` for extension synchronization, and `/follower`
 * for follower liveness. Binding is restricted to the loopback interface and
 * every request is Origin-checked before any endpoint work or upgrade.
 */
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { Duplex } from "node:stream";
import type {
	ExtensionMessage,
	RpcErrorResponse,
	RpcResponse,
	StyleRule,
} from "@redesign-anything/shared";
import {
	ExtensionMessageSchema,
	FollowerMessageSchema,
	PROTOCOL_VERSION,
} from "@redesign-anything/shared";
import { type RawData, WebSocket, WebSocketServer } from "ws";
import { handleRpcRequest, type RuleApplication } from "./application.js";
import {
	BROWSER_WS_MAX_PAYLOAD_BYTES,
	BrowserBroker,
	type BrowserPeer,
	recoverBrowserResponseId,
} from "./browser-broker.js";
import type { ExtensionSyncHandler } from "./extension-sync.js";
import {
	DEFAULT_KEEPALIVE_INTERVAL_MS,
	KeepAliveMonitor,
	keepAlivePingMessage,
	keepAlivePongMessage,
} from "./keep-alive.js";
import { systemTimers, type TimerApi } from "./timers.js";

/** The only network interface the bridge binds. */
export const BRIDGE_HOST = "127.0.0.1";

/** The production loopback port. */
export const DEFAULT_BRIDGE_PORT = 43120;

/** The default maximum accepted RPC/WebSocket payload size. */
export const DEFAULT_MAX_BODY_BYTES = 1_048_576;

/** HTTP path used by followers for MCP rule operations. */
export const RPC_PATH = "/rpc";

/**
 * WebSocket path used by the browser extension.
 *
 * This socket carries synchronization and browser responses, so it uses the
 * {@link BROWSER_WS_MAX_PAYLOAD_BYTES} budget instead of the HTTP body limit.
 */
export const EXTENSION_PATH = "/ws";

/** WebSocket path used by follower processes. */
export const FOLLOWER_PATH = "/follower";

/**
 * Whether an `Origin` header is acceptable.
 *
 * Absent Origin means a local Node client (followers and tests). Browser
 * requests must use a `chrome-extension:` origin; `http:`, `https:`, `null`,
 * unknown schemes, and malformed values are rejected.
 */
export function isAllowedOrigin(origin: string | undefined): boolean {
	if (origin === undefined) {
		return true;
	}
	const trimmed = origin.trim();
	if (trimmed.length === 0) {
		return false;
	}
	try {
		const parsed = new URL(trimmed);
		return parsed.protocol === "chrome-extension:" && parsed.hostname !== "";
	} catch {
		return false;
	}
}

/**
 * Whether a bind failure means the port is already owned by a leader.
 */
export function isAddressInUseError(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		(error as { code?: unknown }).code === "EADDRINUSE"
	);
}

/**
 * The handlers the bridge serves once a leader has loaded its store.
 */
export interface BridgeContext {
	application: RuleApplication;
	sync: ExtensionSyncHandler;
}

/**
 * Options for {@link LoopbackBridge}.
 */
export interface LoopbackBridgeOptions {
	/** Port to bind. `0` selects an ephemeral port for tests. */
	port?: number;
	/** Bounded request and WebSocket payload size. */
	maxBodyBytes?: number;
	/**
	 * Bounded browser response size enforced by the broker.
	 *
	 * The extension socket still accepts up to the larger of this value and
	 * {@link BROWSER_WS_MAX_PAYLOAD_BYTES}, so an oversized response fails its
	 * own call instead of terminating the shared connection.
	 */
	maxBrowserResponseBytes?: number;
	/** Bound for one in-flight browser call. */
	browserRequestTimeoutMs?: number;
	/** Application-level keep-alive interval. */
	keepAliveIntervalMs?: number;
	/** Scheduler used for keep-alive, injectable for fake timers. */
	timers?: TimerApi;
}

const STATUS_TEXT: Readonly<Record<number, string>> = {
	400: "Bad Request",
	403: "Forbidden",
	404: "Not Found",
	405: "Method Not Allowed",
	413: "Payload Too Large",
	426: "Upgrade Required",
	503: "Service Unavailable",
};

function errorBody(code: string, message: string): RpcErrorResponse {
	return {
		protocolVersion: PROTOCOL_VERSION,
		ok: false,
		error: { code, message },
	};
}

function sendJson(
	response: ServerResponse,
	status: number,
	body: RpcResponse,
): void {
	if (response.headersSent) {
		return;
	}
	const text = JSON.stringify(body);
	response.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"content-length": Buffer.byteLength(text),
	});
	response.end(text);
}

function rejectUpgrade(
	socket: Duplex,
	status: number,
	body: RpcResponse,
): void {
	const text = JSON.stringify(body);
	const statusText = STATUS_TEXT[status] ?? "Error";
	socket.end(
		`HTTP/1.1 ${status} ${statusText}\r\n` +
			"connection: close\r\n" +
			"content-type: application/json; charset=utf-8\r\n" +
			`content-length: ${Buffer.byteLength(text)}\r\n` +
			"\r\n" +
			text,
	);
	socket.destroy();
}

function requestPath(url: string | undefined): string | undefined {
	if (url === undefined) {
		return undefined;
	}
	try {
		return new URL(url, "http://127.0.0.1").pathname;
	} catch {
		return undefined;
	}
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

function socketSend(socket: WebSocket, text: string): void {
	if (socket.readyState !== WebSocket.OPEN) {
		return;
	}
	try {
		socket.send(text);
	} catch {
		socket.terminate();
	}
}

interface BodyResult {
	ok: boolean;
	text?: string;
	tooLarge?: boolean;
}

function readBoundedBody(
	request: IncomingMessage,
	limit: number,
): Promise<BodyResult> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		let settled = false;

		request.on("data", (chunk: Buffer) => {
			if (settled) {
				return;
			}
			size += chunk.length;
			if (size > limit) {
				settled = true;
				resolve({ ok: false, tooLarge: true });
				return;
			}
			chunks.push(chunk);
		});
		request.on("end", () => {
			if (settled) {
				return;
			}
			settled = true;
			resolve({ ok: true, text: Buffer.concat(chunks).toString("utf8") });
		});
		request.on("error", (error) => {
			if (settled) {
				return;
			}
			settled = true;
			reject(error);
		});
	});
}

/**
 * A bound loopback bridge that can later be attached to leader state.
 *
 * The server starts accepting immediately so that binding decides the role.
 * Until {@link attach} runs, `/rpc` answers 503 and WebSocket upgrades fail,
 * which keeps the pre-leader window from serving half-initialized state.
 */
export class LoopbackBridge {
	readonly #requestedPort: number;
	readonly #maxBodyBytes: number;
	readonly #extensionMaxPayloadBytes: number;
	readonly #keepAliveIntervalMs: number;
	readonly #timers: TimerApi;
	readonly #browser: BrowserBroker;

	#http: Server | undefined;
	#extensionServer: WebSocketServer | undefined;
	#followerServer: WebSocketServer | undefined;
	#context: BridgeContext | undefined;
	#actualPort = 0;
	#closed = false;

	readonly #extensionSockets = new Set<WebSocket>();
	readonly #followerSockets = new Set<WebSocket>();
	readonly #browserPeers = new Map<WebSocket, BrowserPeer>();
	readonly #keepAlives = new Map<WebSocket, KeepAliveMonitor>();

	constructor(options: LoopbackBridgeOptions = {}) {
		this.#requestedPort = options.port ?? DEFAULT_BRIDGE_PORT;
		this.#maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
		const maxBrowserResponseBytes =
			options.maxBrowserResponseBytes ?? BROWSER_WS_MAX_PAYLOAD_BYTES;
		this.#extensionMaxPayloadBytes = Math.max(
			BROWSER_WS_MAX_PAYLOAD_BYTES,
			maxBrowserResponseBytes,
		);
		this.#keepAliveIntervalMs =
			options.keepAliveIntervalMs ?? DEFAULT_KEEPALIVE_INTERVAL_MS;
		this.#timers = options.timers ?? systemTimers;
		this.#browser = new BrowserBroker({
			timers: this.#timers,
			maxResponseBytes: maxBrowserResponseBytes,
			...(options.browserRequestTimeoutMs === undefined
				? {}
				: { requestTimeoutMs: options.browserRequestTimeoutMs }),
		});
	}

	/** The bound port. Valid after {@link listen} succeeds. */
	get port(): number {
		return this.#actualPort === 0 ? this.#requestedPort : this.#actualPort;
	}

	/** The loopback host the bridge binds. */
	get host(): string {
		return BRIDGE_HOST;
	}

	/** The HTTP RPC endpoint of this bridge. */
	get rpcUrl(): string {
		return `http://${BRIDGE_HOST}:${this.port}${RPC_PATH}`;
	}

	/** The extension WebSocket endpoint of this bridge. */
	get extensionUrl(): string {
		return `ws://${BRIDGE_HOST}:${this.port}${EXTENSION_PATH}`;
	}

	/** The follower WebSocket endpoint of this bridge. */
	get followerUrl(): string {
		return `ws://${BRIDGE_HOST}:${this.port}${FOLLOWER_PATH}`;
	}

	/** Number of connected extension peers. */
	get extensionClients(): number {
		return this.#extensionSockets.size;
	}

	/**
	 * The browser broker that ships operations to the single extension peer.
	 *
	 * The leader application delegates its browser methods to this object, and
	 * it is only useful while the bridge is listening and attached.
	 */
	get browser(): BrowserBroker {
		return this.#browser;
	}

	/** Number of connected follower peers. */
	get followerClients(): number {
		return this.#followerSockets.size;
	}

	/**
	 * Bind the loopback port.
	 *
	 * Rejects with the original error, so `EADDRINUSE` selects follower mode
	 * and every other failure stays fatal for the caller.
	 */
	async listen(): Promise<void> {
		const http = createServer((request, response) => {
			void this.#handleRequest(request, response).catch(() => {
				if (!response.headersSent) {
					sendJson(
						response,
						400,
						errorBody("invalid_request", "Request could not be processed"),
					);
				}
			});
		});
		http.on("upgrade", (request, socket, head) => {
			this.#handleUpgrade(request, socket, head);
		});

		await new Promise<void>((resolve, reject) => {
			const onError = (error: Error): void => {
				http.off("listening", onListening);
				reject(error);
			};
			const onListening = (): void => {
				http.off("error", onError);
				resolve();
			};
			http.once("error", onError);
			http.once("listening", onListening);
			http.listen(this.#requestedPort, BRIDGE_HOST);
		});

		const address = http.address();
		this.#actualPort =
			typeof address === "object" && address !== null
				? address.port
				: this.#requestedPort;

		this.#extensionServer = new WebSocketServer({
			noServer: true,
			maxPayload: this.#extensionMaxPayloadBytes,
		});
		this.#followerServer = new WebSocketServer({
			noServer: true,
			maxPayload: this.#maxBodyBytes,
		});
		// Keep a permanent listener so a late server error cannot crash the
		// process; connection errors are handled per socket instead.
		http.on("error", () => undefined);
		this.#http = http;
	}

	/**
	 * Attach the leader application and extension synchronization handlers.
	 */
	attach(context: BridgeContext): void {
		this.#context = context;
	}

	/**
	 * Broadcast a committed rule to extension and follower peers.
	 */
	broadcastRule(rule: StyleRule): void {
		const context = this.#context;
		if (context === undefined) {
			return;
		}
		context.sync.broadcast(rule);
		const payload = JSON.stringify({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-update",
			rule,
		});
		for (const socket of this.#followerSockets) {
			socketSend(socket, payload);
		}
	}

	/**
	 * Stop accepting, terminate peers, and release the port.
	 */
	async close(): Promise<void> {
		if (this.#closed) {
			return;
		}
		this.#closed = true;
		this.#context = undefined;
		this.#browser.close();

		for (const monitor of this.#keepAlives.values()) {
			monitor.stop();
		}
		this.#keepAlives.clear();

		for (const socket of [
			...this.#extensionSockets,
			...this.#followerSockets,
		]) {
			socket.terminate();
		}
		this.#extensionSockets.clear();
		this.#followerSockets.clear();
		this.#browserPeers.clear();

		this.#extensionServer?.close();
		this.#followerServer?.close();
		this.#extensionServer = undefined;
		this.#followerServer = undefined;

		const http = this.#http;
		this.#http = undefined;
		if (http !== undefined) {
			await new Promise<void>((resolve) => {
				http.close(() => {
					resolve();
				});
				http.closeAllConnections();
			});
		}
	}

	async #handleRequest(
		request: IncomingMessage,
		response: ServerResponse,
	): Promise<void> {
		if (!isAllowedOrigin(request.headers.origin)) {
			sendJson(
				response,
				403,
				errorBody("forbidden_origin", "Origin is not allowed"),
			);
			request.resume();
			return;
		}

		const path = requestPath(request.url);
		if (path === RPC_PATH) {
			await this.#handleRpc(request, response);
			return;
		}
		if (path === EXTENSION_PATH || path === FOLLOWER_PATH) {
			sendJson(
				response,
				426,
				errorBody("upgrade_required", "WebSocket upgrade required"),
			);
			return;
		}

		sendJson(response, 404, errorBody("not_found", "Unknown endpoint"));
	}

	async #handleRpc(
		request: IncomingMessage,
		response: ServerResponse,
	): Promise<void> {
		if (request.method !== "POST") {
			sendJson(
				response,
				405,
				errorBody("method_not_allowed", "Use POST for /rpc"),
			);
			request.resume();
			return;
		}

		const context = this.#context;
		if (context === undefined) {
			sendJson(
				response,
				503,
				errorBody("bridge_unavailable", "Bridge is not ready"),
			);
			request.resume();
			return;
		}

		let body: BodyResult;
		try {
			body = await readBoundedBody(request, this.#maxBodyBytes);
		} catch {
			sendJson(response, 400, errorBody("invalid_request", "Unreadable body"));
			return;
		}

		if (body.tooLarge === true) {
			sendJson(
				response,
				413,
				errorBody("payload_too_large", "RPC body exceeds the size limit"),
			);
			request.resume();
			return;
		}

		let parsed: unknown;
		try {
			parsed = JSON.parse(body.text ?? "");
		} catch {
			sendJson(
				response,
				400,
				errorBody("invalid_request", "Body is not valid JSON"),
			);
			return;
		}

		const rpcResponse = await handleRpcRequest(context.application, parsed);
		sendJson(response, 200, rpcResponse);
	}

	#handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
		if (!isAllowedOrigin(request.headers.origin)) {
			rejectUpgrade(
				socket,
				403,
				errorBody("forbidden_origin", "Origin is not allowed"),
			);
			return;
		}

		const path = requestPath(request.url);
		if (path === EXTENSION_PATH) {
			const server = this.#extensionServer;
			if (server === undefined || this.#context === undefined) {
				rejectUpgrade(
					socket,
					503,
					errorBody("bridge_unavailable", "Bridge is not ready"),
				);
				return;
			}
			server.handleUpgrade(request, socket, head, (websocket) => {
				this.#registerExtensionSocket(websocket);
			});
			return;
		}

		if (path === FOLLOWER_PATH) {
			const server = this.#followerServer;
			if (server === undefined || this.#context === undefined) {
				rejectUpgrade(
					socket,
					503,
					errorBody("bridge_unavailable", "Bridge is not ready"),
				);
				return;
			}
			server.handleUpgrade(request, socket, head, (websocket) => {
				this.#registerFollowerSocket(websocket);
			});
			return;
		}

		rejectUpgrade(socket, 404, errorBody("not_found", "Unknown endpoint"));
	}

	#registerExtensionSocket(socket: WebSocket): void {
		const context = this.#context;
		if (context === undefined) {
			socket.terminate();
			return;
		}
		this.#extensionSockets.add(socket);
		context.sync.add(socket);
		const peer: BrowserPeer = {
			isOpen: () => socket.readyState === WebSocket.OPEN,
			send: (data) => {
				socketSend(socket, data);
			},
		};
		this.#browserPeers.set(socket, peer);
		this.#browser.add(peer);
		this.#startKeepAlive(socket);
		socket.on("message", (data) => {
			void this.#handleSocketMessage(socket, data, "extension");
		});
		socket.on("close", () => {
			this.#removeSocket(socket);
		});
		socket.on("error", () => {
			socket.terminate();
		});
	}

	#registerFollowerSocket(socket: WebSocket): void {
		this.#followerSockets.add(socket);
		this.#startKeepAlive(socket);
		socket.on("message", (data) => {
			void this.#handleSocketMessage(socket, data, "follower");
		});
		socket.on("close", () => {
			this.#removeSocket(socket);
		});
		socket.on("error", () => {
			socket.terminate();
		});
	}

	#removeSocket(socket: WebSocket): void {
		this.#extensionSockets.delete(socket);
		this.#followerSockets.delete(socket);
		const peer = this.#browserPeers.get(socket);
		if (peer !== undefined) {
			this.#browserPeers.delete(socket);
			this.#browser.remove(peer);
		}
		this.#context?.sync.remove(socket);
		const monitor = this.#keepAlives.get(socket);
		if (monitor !== undefined) {
			monitor.stop();
			this.#keepAlives.delete(socket);
		}
	}

	#startKeepAlive(socket: WebSocket): void {
		const monitor = new KeepAliveMonitor({
			intervalMs: this.#keepAliveIntervalMs,
			timers: this.#timers,
			isOpen: () => socket.readyState === WebSocket.OPEN,
			sendPing: () => {
				socketSend(socket, keepAlivePingMessage());
			},
			onStale: () => {
				socket.terminate();
			},
		});
		this.#keepAlives.set(socket, monitor);
		monitor.start();
	}

	async #handleSocketMessage(
		socket: WebSocket,
		data: RawData,
		kind: "extension" | "follower",
	): Promise<void> {
		const context = this.#context;
		if (context === undefined) {
			return;
		}

		let parsed: unknown;
		const text = rawDataText(data);
		try {
			parsed = JSON.parse(text);
		} catch {
			this.#sendProtocolError(socket, "invalid-message", "Not valid JSON");
			return;
		}

		const schema =
			kind === "extension" ? ExtensionMessageSchema : FollowerMessageSchema;
		const result = schema.safeParse(parsed);
		if (!result.success) {
			const reason =
				result.error.issues[0]?.message ?? "Message failed validation";
			if (kind === "extension") {
				// A malformed browser response still correlates with its call, so
				// fail that call instead of leaving it to time out.
				const requestId = recoverBrowserResponseId(parsed);
				const peer = this.#browserPeers.get(socket);
				if (requestId !== null && peer !== undefined) {
					this.#browser.rejectMalformedResponse(peer, requestId, reason);
				}
			}
			this.#sendProtocolError(socket, "invalid-message", reason);
			return;
		}

		const message = result.data;
		switch (message.type) {
			case "ping":
				socketSend(socket, keepAlivePongMessage());
				return;
			case "pong":
				this.#keepAlives.get(socket)?.receivePong();
				return;
			case "protocol-error":
				return;
			case "follower-hello":
				return;
			case "browser-response": {
				const peer = this.#browserPeers.get(socket);
				if (kind !== "extension" || peer === undefined) {
					this.#sendProtocolError(
						socket,
						"invalid-message",
						"Browser responses are only accepted from extension peers",
					);
					return;
				}
				const status = this.#browser.handleResponse(
					peer,
					message,
					Buffer.byteLength(text, "utf8"),
				);
				if (status !== "accepted") {
					this.#sendProtocolError(socket, status, "Browser response rejected");
				}
				return;
			}
			default:
				await context.sync.handleMessage(socket, message as ExtensionMessage);
		}
	}

	#sendProtocolError(socket: WebSocket, code: string, message: string): void {
		socketSend(
			socket,
			JSON.stringify({
				protocolVersion: PROTOCOL_VERSION,
				type: "protocol-error",
				code,
				message,
			}),
		);
	}
}
