/**
 * Stable error codes for the extension-local user-control bridge.
 *
 * The codes travel to the Popup and to content scripts inside a bounded
 * `ok: false` response. They stay lowercase with underscores, matching the
 * existing browser-operation and RPC codes, so interface code can switch on
 * one vocabulary. Nothing here reaches the MCP protocol.
 */
export const USER_CONTROL_ERROR_CODES = {
	/** The request envelope or its parameters failed validation. */
	invalidRequest: "invalid_request",
	/** The operation is not a user-control operation this build supports. */
	unsupportedOperation: "unsupported_operation",
	/** The origin is not an exact HTTP(S) origin. */
	unsupportedOrigin: "unsupported_origin",
	/** The rule ID is missing or not a bounded identifier. */
	invalidRuleId: "invalid_rule_id",
	/** No stored rule has the requested ID. */
	ruleNotFound: "rule_not_found",
	/** The selected rule is a tombstone and cannot be changed. */
	ruleDeleted: "rule_deleted",
	/** Extension storage rejected a read or write. */
	storageFailed: "storage_failed",
	/** The message sender is not trusted for the requested operation. */
	senderRejected: "sender_rejected",
	/** The background returned an unusable result for the operation. */
	invalidResponse: "invalid_response",
	/** The background could not be reached from the calling context. */
	bridgeUnavailable: "bridge_unavailable",
	/** The leader's loopback RPC endpoint could not be reached. */
	rpcUnavailable: "rpc_unavailable",
	/** The leader rejected a forwarded operation for another reason. */
	rpcFailed: "rpc_failed",
	/** The leader's reply did not match the shared RPC response schema. */
	invalidRpcResponse: "invalid_rpc_response",
	/** The rule has no CSS revision with the requested version. */
	revisionNotFound: "revision_not_found",
	/** The rule has no preceding CSS revision to revert to. */
	noPreviousRevision: "no_previous_revision",
	/** An unexpected failure that must not leak internals. */
	internalError: "internal_error",
} as const;

export type UserControlErrorCode =
	(typeof USER_CONTROL_ERROR_CODES)[keyof typeof USER_CONTROL_ERROR_CODES];

/**
 * A structured user-control failure raised inside the extension.
 *
 * The message is bounded when it reaches a response, so a host exception
 * cannot leak an unbounded stack trace to the Popup or a content script.
 */
export class UserControlError extends Error {
	readonly code: string;

	constructor(code: string, message: string) {
		super(message.slice(0, 500));
		this.name = "UserControlError";
		this.code = code;
	}
}

/**
 * Extract a structured code from any thrown value.
 *
 * Only {@link UserControlError} carries a code; everything else becomes a
 * generic internal error.
 */
export function userControlErrorCode(error: unknown): string {
	return error instanceof UserControlError
		? error.code
		: USER_CONTROL_ERROR_CODES.internalError;
}

/** Extract a bounded, human-readable message from any thrown value. */
export function userControlErrorMessage(error: unknown): string {
	if (error instanceof UserControlError) {
		return error.message;
	}
	if (error instanceof Error) {
		return error.message.slice(0, 500);
	}
	return "The user-control request failed";
}
