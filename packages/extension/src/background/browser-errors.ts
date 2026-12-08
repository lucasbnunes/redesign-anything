/**
 * Stable error codes for extension-side browser operations.
 *
 * The codes travel to the MCP leader inside a `browser-response` error body.
 * They stay lowercase with underscores so they read like the existing RPC
 * codes (`invalid_params`, `bridge_unavailable`) and stay stable when the
 * leader maps them to tool errors.
 */
export const BROWSER_ERROR_CODES = {
	/** The request body failed shared schema validation. */
	invalidRequest: "invalid_request",
	/** The operation is not a browser operation this build supports. */
	unsupportedOperation: "unsupported_operation",
	/** An explicit tab ID no longer names an existing tab. */
	targetNotFound: "target_not_found",
	/** The resolved tab cannot host the extension content script. */
	targetRestricted: "target_restricted",
	/** No eligible target could be resolved or reached. */
	targetUnavailable: "target_unavailable",
	/** Chrome or extension storage could not answer a browser request. */
	browserUnavailable: "browser_unavailable",
	/** The tab has no reachable content listener. */
	listenerUnavailable: "listener_unavailable",
	/** A bounded content or capture wait expired. */
	requestTimeout: "request_timeout",
	/** The content script or Chrome returned an unusable payload. */
	invalidResponse: "invalid_response",
	/** Chrome rejected the visible-tab capture or returned no PNG. */
	captureFailed: "capture_failed",
	/** The paint barrier or capture preparation did not complete in time. */
	captureTimeout: "capture_timeout",
	/** The resolved target tab is hidden or its window is minimized. */
	captureTargetHidden: "capture_target_hidden",
	/** The selector is not valid CSS. */
	invalidSelector: "invalid_selector",
	/** Another capture already owns this page. */
	captureInProgress: "capture_in_progress",
	/** An unexpected failure that must not leak internals. */
	internalError: "internal_error",
} as const;

export type BrowserErrorCode =
	(typeof BROWSER_ERROR_CODES)[keyof typeof BROWSER_ERROR_CODES];

/**
 * A structured browser failure raised inside the background worker.
 *
 * The message is bounded when it reaches a response, so a host exception
 * cannot leak an unbounded stack trace to the MCP leader.
 */
export class BrowserOperationError extends Error {
	readonly code: string;

	constructor(code: string, message: string) {
		super(message.slice(0, 500));
		this.name = "BrowserOperationError";
		this.code = code;
	}
}

/**
 * Extract a structured code from any thrown value.
 *
 * Only {@link BrowserOperationError} carries a code; everything else becomes
 * a generic internal error.
 */
export function browserErrorCode(error: unknown): string {
	return error instanceof BrowserOperationError
		? error.code
		: BROWSER_ERROR_CODES.internalError;
}

/**
 * Extract a bounded, human-readable message from any thrown value.
 */
export function browserErrorMessage(error: unknown): string {
	if (error instanceof BrowserOperationError) {
		return error.message;
	}
	if (error instanceof Error) {
		return error.message.slice(0, 500);
	}
	return "The browser request failed";
}
