/**
 * Public surface of the extension-local user-control bridge.
 *
 * Content scripts and the Popup import from this module only. The controller,
 * storage adapter, dispatcher, and sender checks stay background-internal so
 * no interface can bypass validation or write storage directly.
 */

export type {
	UserControlClient,
	UserControlClientOptions,
	UserControlTransport,
} from "./client";
export { createUserControlClient } from "./client";
export type {
	ConnectionStatusResult,
	EmptyParams,
	ReconnectResult,
	SetOriginPausedParams,
	SetOriginPausedResult,
	SetRuleEnabledParams,
	SetRuleEnabledResult,
	UserControlErrorPayload,
	UserControlOperation,
	UserControlRequest,
	UserControlResponse,
	UserControlResult,
} from "./contract";
export {
	ConnectionStatusRequestSchema,
	ConnectionStatusResultSchema,
	EmptyParamsSchema,
	HttpOriginSchema,
	isHttpOrigin,
	isUserControlMessage,
	MAX_USER_CONTROL_MESSAGE_LENGTH,
	parseUserControlRequest,
	ReconnectRequestSchema,
	ReconnectResultSchema,
	recoverUserControlRequestId,
	SetOriginPausedParamsSchema,
	SetOriginPausedRequestSchema,
	SetOriginPausedResultSchema,
	SetRuleEnabledParamsSchema,
	SetRuleEnabledRequestSchema,
	SetRuleEnabledResultSchema,
	USER_CONTROL_MESSAGE_TYPE,
	USER_CONTROL_OPERATIONS,
	USER_CONTROL_RESPONSE_TYPE,
	UserControlErrorPayloadSchema,
	UserControlRequestIdSchema,
	UserControlRequestSchema,
	UserControlResponseSchema,
	UserControlResultSchema,
	UserControlRuleIdSchema,
} from "./contract";
export type { UserControlErrorCode } from "./errors";
export { USER_CONTROL_ERROR_CODES } from "./errors";
