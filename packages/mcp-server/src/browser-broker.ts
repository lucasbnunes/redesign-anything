/**
 * Leader-side broker for browser inspection and screenshot operations.
 *
 * Only the leader owns the extension WebSocket, so every browser call is
 * multiplexed over that one connection with a unique request ID per in-flight
 * call. The broker never selects a peer by iteration order: zero connected
 * extensions and more than one connected extension are both structured errors.
 *
 * Synchronization stays in `LeaderExtensionSync`; the broker only owns the
 * request/response correlation of browser operations.
 */
import { randomUUID } from "node:crypto";
import type {
	BrowserOperation,
	BrowserResponseMessage,
	BrowserResult,
	CaptureScreenshotParams,
	CaptureScreenshotResult,
	GetComputedStylesParams,
	GetComputedStylesResult,
	InspectDomParams,
	InspectDomResult,
	ListTabsParams,
	ListTabsResult,
} from "@redesign-anything/shared";
import {
	BrowserRequestIdSchema,
	BrowserRequestMessageSchema,
	CaptureScreenshotResultSchema,
	GetComputedStylesResultSchema,
	InspectDomResultSchema,
	ListTabsResultSchema,
	PROTOCOL_VERSION,
} from "@redesign-anything/shared";
import type { ZodType } from "zod";
import { systemTimers, type TimerApi } from "./timers.js";

/**
 * Transport budget for extension WebSocket payloads.
 *
 * Browser responses (base64 PNG data) and synchronization need far more room
 * than a follower `/rpc` request body, so the extension socket gets its own
 * 32 MiB budget while `/rpc` keeps the 1 MiB HTTP limit.
 */
export const BROWSER_WS_MAX_PAYLOAD_BYTES = 33_554_432;

/**
 * Upper bound for one in-flight browser call.
 *
 * Covers the content script's 10-second request bound, a screenshot queue wait,
 * and one capture; a peer that misses it is reported as `request_timeout`.
 */
export const DEFAULT_BROWSER_REQUEST_TIMEOUT_MS = 30_000;

/**
 * Failure codes the leader raises itself while brokering browser calls.
 *
 * Codes returned by the extension (`target_restricted`, `capture_timeout`, ...)
 * are part of the shared wire namespace and are forwarded unchanged.
 */
export const BROWSER_BROKER_ERROR_CODES = {
	ambiguousExtension: "ambiguous_extension",
	extensionUnavailable: "extension_unavailable",
	requestTimeout: "request_timeout",
	resultTooLarge: "result_too_large",
	protocolError: "protocol_error",
} as const;

/**
 * A browser operation failure with its stable wire code.
 *
 * `code` stays a string because the extension defines the code namespace and
 * the leader must forward extension codes without translating them.
 */
export class BrowserServiceError extends Error {
	readonly code: string;
	readonly details: unknown;

	constructor(code: string, message: string, details?: unknown) {
		super(message);
		this.name = "BrowserServiceError";
		this.code = code;
		this.details = details;
	}
}

/**
 * The browser operations every application implementation must serve.
 *
 * The leader delegates to {@link BrowserBroker}; a follower forwards to the
 * leader's `/rpc` endpoint and validates the returned result.
 */
export interface BrowserApplication {
	listTabs(params: ListTabsParams): Promise<ListTabsResult>;
	inspectDom(params: InspectDomParams): Promise<InspectDomResult>;
	getComputedStyles(
		params: GetComputedStylesParams,
	): Promise<GetComputedStylesResult>;
	captureScreenshot(
		params: CaptureScreenshotParams,
	): Promise<CaptureScreenshotResult>;
}

/**
 * A connected peer the broker can send one JSON message to.
 */
export interface BrowserPeer {
	/** Whether the underlying socket can still send. */
	isOpen(): boolean;
	/** Send one serialized message; a closed socket drops it. */
	send(data: string): void;
}

/**
 * What happened to one inbound browser response.
 *
 * Anything other than `accepted` is a peer protocol violation the bridge
 * reports back to that peer without touching other pending calls.
 */
export type BrowserResponseStatus =
	| "accepted"
	| "unknown-request"
	| "invalid-response"
	| "result-too-large";

/**
 * The result of validating one operation-specific browser result.
 */
export type BrowserResultParse =
	| { ok: true; result: BrowserResult }
	| { ok: false; message: string };

interface BrowserParams {
	list_tabs: ListTabsParams;
	inspect_dom: InspectDomParams;
	get_computed_styles: GetComputedStylesParams;
	capture_screenshot: CaptureScreenshotParams;
}

const RESULT_SCHEMAS: Readonly<Record<BrowserOperation, ZodType>> = {
	list_tabs: ListTabsResultSchema,
	inspect_dom: InspectDomResultSchema,
	get_computed_styles: GetComputedStylesResultSchema,
	capture_screenshot: CaptureScreenshotResultSchema,
};

/**
 * Validate one result against the schema of the operation that requested it.
 *
 * A response tagged with a different operation than its request fails here, so
 * a confused or hostile peer cannot deliver a screenshot for an inspection.
 */
export function parseBrowserResult(
	operation: BrowserOperation,
	value: unknown,
): BrowserResultParse {
	const parsed = RESULT_SCHEMAS[operation].safeParse(value);
	if (!parsed.success) {
		return {
			ok: false,
			message: parsed.error.issues[0]?.message ?? "Result failed validation",
		};
	}
	return { ok: true, result: parsed.data as BrowserResult };
}

/**
 * Recover a request ID from a response that failed schema validation.
 *
 * The ID itself is validated with the shared schema, so a malformed envelope
 * cannot smuggle an unreadable correlation value into the broker.
 */
export function recoverBrowserResponseId(raw: unknown): string | null {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		return null;
	}
	const record = raw as Record<string, unknown>;
	if (record.type !== "browser-response") {
		return null;
	}
	const parsed = BrowserRequestIdSchema.safeParse(record.requestId);
	return parsed.success ? parsed.data : null;
}

interface PendingCall {
	readonly requestId: string;
	readonly operation: BrowserOperation;
	readonly peer: BrowserPeer;
	readonly timer: unknown;
	readonly resolve: (result: BrowserResult) => void;
	readonly reject: (error: BrowserServiceError) => void;
}

/**
 * Options for {@link BrowserBroker}.
 */
export interface BrowserBrokerOptions {
	/** Scheduler used for pending-call timeouts. */
	timers?: TimerApi;
	/** Bound for one in-flight call in milliseconds. */
	requestTimeoutMs?: number;
	/** Bounded serialized browser response size in bytes. */
	maxResponseBytes?: number;
}

/**
 * An application that fails every browser call because no bridge exists.
 *
 * Used before leader resources are opened and by callers that only exercise
 * rule tools.
 */
export function createUnavailableBrowserApplication(): BrowserApplication {
	const unavailable = async (): Promise<never> => {
		throw new BrowserServiceError(
			BROWSER_BROKER_ERROR_CODES.extensionUnavailable,
			"No browser extension is connected",
		);
	};
	return {
		listTabs: unavailable,
		inspectDom: unavailable,
		getComputedStyles: unavailable,
		captureScreenshot: unavailable,
	};
}

/**
 * Route browser calls to exactly one connected extension and correlate replies.
 */
export class BrowserBroker implements BrowserApplication {
	readonly #timers: TimerApi;
	readonly #requestTimeoutMs: number;
	readonly #maxResponseBytes: number;

	readonly #peers = new Set<BrowserPeer>();
	readonly #pending = new Map<string, PendingCall>();

	constructor(options: BrowserBrokerOptions = {}) {
		this.#timers = options.timers ?? systemTimers;
		this.#requestTimeoutMs =
			options.requestTimeoutMs ?? DEFAULT_BROWSER_REQUEST_TIMEOUT_MS;
		this.#maxResponseBytes =
			options.maxResponseBytes ?? BROWSER_WS_MAX_PAYLOAD_BYTES;
	}

	/** Number of connected extension peers. */
	get peerCount(): number {
		return this.#peers.size;
	}

	/** Number of browser calls still waiting for a response. */
	get pendingCount(): number {
		return this.#pending.size;
	}

	/** Register a newly connected extension peer. */
	add(peer: BrowserPeer): void {
		this.#peers.add(peer);
	}

	/**
	 * Forget a peer and reject every call pending on it.
	 *
	 * A disconnecting extension must not leave its callers waiting for the
	 * broker's timeout.
	 */
	remove(peer: BrowserPeer): void {
		this.#peers.delete(peer);
		for (const pending of [...this.#pending.values()]) {
			if (pending.peer !== peer) {
				continue;
			}
			this.#reject(
				pending.requestId,
				new BrowserServiceError(
					BROWSER_BROKER_ERROR_CODES.extensionUnavailable,
					"The browser extension connection closed",
				),
			);
		}
	}

	/**
	 * Forget every peer and reject every pending call.
	 */
	close(): void {
		for (const requestId of [...this.#pending.keys()]) {
			this.#reject(
				requestId,
				new BrowserServiceError(
					BROWSER_BROKER_ERROR_CODES.extensionUnavailable,
					"The browser bridge closed",
				),
			);
		}
		this.#peers.clear();
	}

	/**
	 * Correlate one validated browser response with its pending call.
	 *
	 * `payloadBytes` is the serialized size the bridge actually received; an
	 * oversized response fails only its own call so the shared connection
	 * stays usable.
	 */
	handleResponse(
		peer: BrowserPeer,
		message: BrowserResponseMessage,
		payloadBytes: number,
	): BrowserResponseStatus {
		const pending = this.#pending.get(message.requestId);
		if (pending === undefined || pending.peer !== peer) {
			return "unknown-request";
		}
		const call = this.#take(message.requestId);
		if (call === undefined) {
			return "unknown-request";
		}

		if (payloadBytes > this.#maxResponseBytes) {
			call.reject(
				new BrowserServiceError(
					BROWSER_BROKER_ERROR_CODES.resultTooLarge,
					`The ${call.operation} response is ${payloadBytes} bytes, above the ${this.#maxResponseBytes}-byte browser response budget`,
				),
			);
			return "result-too-large";
		}

		if (!message.ok) {
			call.reject(
				new BrowserServiceError(
					message.error.code,
					message.error.message,
					message.error.details,
				),
			);
			return "accepted";
		}

		const parsed = parseBrowserResult(call.operation, message.result);
		if (!parsed.ok) {
			call.reject(
				new BrowserServiceError(
					BROWSER_BROKER_ERROR_CODES.protocolError,
					`The extension returned an invalid ${call.operation} result: ${parsed.message}`,
				),
			);
			return "invalid-response";
		}

		call.resolve(parsed.result);
		return "accepted";
	}

	/**
	 * Fail one pending call whose response failed transport validation.
	 *
	 * Without this, a malformed payload would leave the caller waiting for the
	 * request timeout instead of reporting a protocol error immediately.
	 */
	rejectMalformedResponse(
		peer: BrowserPeer,
		requestId: string,
		reason: string,
	): boolean {
		const pending = this.#pending.get(requestId);
		if (pending === undefined || pending.peer !== peer) {
			return false;
		}
		this.#reject(
			requestId,
			new BrowserServiceError(
				BROWSER_BROKER_ERROR_CODES.protocolError,
				`The extension returned an invalid browser response: ${reason}`,
			),
		);
		return true;
	}

	async listTabs(params: ListTabsParams): Promise<ListTabsResult> {
		return (await this.#request("list_tabs", params)) as ListTabsResult;
	}

	async inspectDom(params: InspectDomParams): Promise<InspectDomResult> {
		return (await this.#request("inspect_dom", params)) as InspectDomResult;
	}

	async getComputedStyles(
		params: GetComputedStylesParams,
	): Promise<GetComputedStylesResult> {
		return (await this.#request(
			"get_computed_styles",
			params,
		)) as GetComputedStylesResult;
	}

	async captureScreenshot(
		params: CaptureScreenshotParams,
	): Promise<CaptureScreenshotResult> {
		return (await this.#request(
			"capture_screenshot",
			params,
		)) as CaptureScreenshotResult;
	}

	/**
	 * Pick the only connected extension, or fail without guessing.
	 */
	#selectPeer(): BrowserPeer {
		if (this.#peers.size === 0) {
			throw new BrowserServiceError(
				BROWSER_BROKER_ERROR_CODES.extensionUnavailable,
				"No browser extension is connected",
			);
		}
		if (this.#peers.size > 1) {
			throw new BrowserServiceError(
				BROWSER_BROKER_ERROR_CODES.ambiguousExtension,
				`${this.#peers.size} browser extensions are connected; disconnect all but one to serve browser operations`,
			);
		}
		const [peer] = this.#peers;
		if (peer === undefined) {
			throw new BrowserServiceError(
				BROWSER_BROKER_ERROR_CODES.extensionUnavailable,
				"No browser extension is connected",
			);
		}
		return peer;
	}

	#reserveRequestId(): string {
		let requestId = randomUUID();
		while (this.#pending.has(requestId)) {
			requestId = randomUUID();
		}
		return requestId;
	}

	#request<K extends BrowserOperation>(
		operation: K,
		params: BrowserParams[K],
	): Promise<BrowserResult> {
		let peer: BrowserPeer;
		try {
			peer = this.#selectPeer();
		} catch (error) {
			return Promise.reject(error);
		}

		const requestId = this.#reserveRequestId();
		const request = BrowserRequestMessageSchema.safeParse({
			protocolVersion: PROTOCOL_VERSION,
			type: "browser-request",
			requestId,
			operation,
			params,
		});
		if (!request.success) {
			return Promise.reject(
				new BrowserServiceError(
					"invalid_request",
					`Invalid ${operation} parameters: ${request.error.message}`,
				),
			);
		}

		const response = new Promise<BrowserResult>((resolve, reject) => {
			const timer = this.#timers.setTimeout(() => {
				this.#reject(
					requestId,
					new BrowserServiceError(
						BROWSER_BROKER_ERROR_CODES.requestTimeout,
						`The browser extension did not answer ${operation} within ${this.#requestTimeoutMs} ms`,
					),
				);
			}, this.#requestTimeoutMs);
			this.#pending.set(requestId, {
				requestId,
				operation,
				peer,
				timer,
				resolve,
				reject,
			});
		});

		if (!peer.isOpen()) {
			this.#reject(
				requestId,
				new BrowserServiceError(
					BROWSER_BROKER_ERROR_CODES.extensionUnavailable,
					"The browser extension connection is closed",
				),
			);
			return response;
		}

		try {
			peer.send(JSON.stringify(request.data));
		} catch {
			this.#reject(
				requestId,
				new BrowserServiceError(
					BROWSER_BROKER_ERROR_CODES.extensionUnavailable,
					"Could not send the browser request to the extension",
				),
			);
		}
		return response;
	}

	#take(requestId: string): PendingCall | undefined {
		const pending = this.#pending.get(requestId);
		if (pending === undefined) {
			return undefined;
		}
		this.#pending.delete(requestId);
		this.#timers.clearTimeout(pending.timer);
		return pending;
	}

	#reject(requestId: string, error: BrowserServiceError): void {
		const pending = this.#take(requestId);
		pending?.reject(error);
	}
}
