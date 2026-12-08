/**
 * Bounded, correlated messaging to a tab's content listener.
 *
 * Every request carries its own `requestId` and bounded deadline. A response
 * is accepted only when it repeats that ID, so a late reply from an earlier
 * request can never satisfy or release a later one.
 */
import {
	CONTENT_MESSAGE_TYPE,
	CONTENT_REQUEST_TIMEOUT_MS,
	CONTENT_RESPONSE_TYPE,
	type ContentOperation,
} from "../content/messages";
import { BROWSER_ERROR_CODES, BrowserOperationError } from "./browser-errors";
import type { Clock } from "./types";

/**
 * Content-side error codes mapped to stable browser error codes.
 *
 * Unknown codes pass through unchanged so a newer content script keeps its
 * specific failure visible instead of being flattened.
 */
const CONTENT_ERROR_CODE_MAP: Readonly<Record<string, string>> = {
	INVALID_SELECTOR: "invalid_selector",
	RESTRICTED_PAGE: "target_restricted",
	REQUEST_TIMEOUT: "request_timeout",
	CAPTURE_TIMEOUT: "capture_timeout",
	CAPTURE_TARGET_HIDDEN: "capture_target_hidden",
	CAPTURE_IN_PROGRESS: "capture_in_progress",
	INVALID_MESSAGE: "invalid_response",
	UNSUPPORTED_OPERATION: "unsupported_operation",
	INTERNAL_ERROR: "internal_error",
};

/** Injectable content messaging dependencies. */
export interface ContentClientOptions {
	/** `chrome.tabs.sendMessage` behind an adapter. */
	sendMessage(tabId: number, message: unknown): Promise<unknown>;
	clock: Clock;
	requestTimeoutMs?: number;
}

/** Per-request options. */
export interface ContentRequestOptions {
	/** Reuse a caller-generated ID, required for `capture_restore` pairing. */
	requestId?: string;
	timeoutMs?: number;
	/**
	 * Called when a valid response arrives after the deadline.
	 *
	 * The screenshot service uses it to release a capture whose acknowledgement
	 * was slower than its bounded wait.
	 */
	onLateResult?(result: unknown): void;
}

interface ContentResponseShape {
	requestId: string;
	ok: boolean;
	result?: unknown;
	error?: { code: string; message: string };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate the minimum shared content-response envelope.
 *
 * The result body is validated by the caller with the operation-specific
 * shared schema, so this function only checks routing and error structure.
 */
function parseResponse(raw: unknown): ContentResponseShape | null {
	if (!isRecord(raw)) {
		return null;
	}
	if (raw.type !== CONTENT_RESPONSE_TYPE) {
		return null;
	}
	if (typeof raw.requestId !== "string" || raw.requestId.length === 0) {
		return null;
	}
	if (raw.ok === true) {
		return { requestId: raw.requestId, ok: true, result: raw.result };
	}
	if (raw.ok !== false || !isRecord(raw.error)) {
		return null;
	}
	const code = raw.error.code;
	const message = raw.error.message;
	if (typeof code !== "string" || typeof message !== "string") {
		return null;
	}
	return {
		requestId: raw.requestId,
		ok: false,
		error: { code, message },
	};
}

/** Map a content error code to a stable browser error code. */
export function browserCodeForContentError(code: string): string {
	return CONTENT_ERROR_CODE_MAP[code] ?? code;
}

/**
 * A small client that owns content-request correlation and deadlines.
 */
export class ContentClient {
	readonly #sendMessage: ContentClientOptions["sendMessage"];
	readonly #clock: Clock;
	readonly #requestTimeoutMs: number;
	#sequence = 0;

	constructor(options: ContentClientOptions) {
		this.#sendMessage = options.sendMessage;
		this.#clock = options.clock;
		this.#requestTimeoutMs =
			options.requestTimeoutMs ?? CONTENT_REQUEST_TIMEOUT_MS;
	}

	/**
	 * Create a request ID that can be reused for a correlated restore.
	 *
	 * The value is bounded, unique per client instance, and stays readable in
	 * logs; it never needs to satisfy the browser-request ID contract because
	 * it only travels between the worker and one content script.
	 */
	createRequestId(prefix: string): string {
		this.#sequence += 1;
		return `${prefix}:${this.#sequence}:${Math.random().toString(36).slice(2, 10)}`;
	}

	/**
	 * Send one content operation and await its validated response.
	 *
	 * @throws {BrowserOperationError} `listener_unavailable` when the tab has
	 *   no receiver, `request_timeout` when the deadline expires, and the
	 *   mapped content error for a structured failure.
	 */
	request(
		tabId: number,
		operation: ContentOperation,
		params: unknown,
		options: ContentRequestOptions = {},
	): Promise<unknown> {
		const requestId =
			options.requestId ?? this.createRequestId(`content-${operation}`);
		const timeoutMs = options.timeoutMs ?? this.#requestTimeoutMs;
		const message = {
			type: CONTENT_MESSAGE_TYPE,
			requestId,
			operation,
			params,
		};

		return new Promise<unknown>((resolve, reject) => {
			let settled = false;
			let timer: unknown = null;

			const clear = (): void => {
				if (timer !== null) {
					this.#clock.clearTimeout(timer);
					timer = null;
				}
			};

			timer = this.#clock.setTimeout(() => {
				timer = null;
				if (settled) {
					return;
				}
				settled = true;
				reject(
					new BrowserOperationError(
						BROWSER_ERROR_CODES.requestTimeout,
						`Tab ${tabId} did not answer ${operation} in time`,
					),
				);
			}, timeoutMs);

			let pending: Promise<unknown>;
			try {
				pending = this.#sendMessage(tabId, message);
			} catch {
				settled = true;
				clear();
				reject(
					new BrowserOperationError(
						BROWSER_ERROR_CODES.listenerUnavailable,
						`Tab ${tabId} has no reachable content listener`,
					),
				);
				return;
			}

			pending.then(
				(raw) => {
					const response = parseResponse(raw);
					const correlated =
						response !== null && response.requestId === requestId;

					if (settled) {
						// The deadline already rejected this request. A valid late
						// success is still reported so a caller can clean up state
						// that landed after the wait.
						if (correlated && response.ok === true) {
							options.onLateResult?.(response.result);
						}
						return;
					}

					settled = true;
					clear();

					if (!correlated) {
						reject(
							new BrowserOperationError(
								BROWSER_ERROR_CODES.invalidResponse,
								`Tab ${tabId} returned an uncorrelated response`,
							),
						);
						return;
					}
					if (!response.ok) {
						const error = response.error;
						const contentCode = error?.code ?? "";
						reject(
							new BrowserOperationError(
								contentCode === ""
									? BROWSER_ERROR_CODES.internalError
									: browserCodeForContentError(contentCode),
								error?.message ?? "The page rejected the request",
							),
						);
						return;
					}
					resolve(response.result);
				},
				() => {
					if (settled) {
						return;
					}
					settled = true;
					clear();
					reject(
						new BrowserOperationError(
							BROWSER_ERROR_CODES.listenerUnavailable,
							`Tab ${tabId} has no reachable content listener`,
						),
					);
				},
			);
		});
	}
}
