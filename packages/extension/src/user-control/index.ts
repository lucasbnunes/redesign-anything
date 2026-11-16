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
	DeleteRuleParams,
	DeleteRuleResult,
	EmptyParams,
	ReconnectResult,
	RevertRuleParams,
	RevertRuleResult,
	SetOriginPausedParams,
	SetOriginPausedResult,
	SetRuleEnabledParams,
	SetRuleEnabledResult,
	UpsertRuleParams,
	UpsertRuleResult,
	UserControlErrorPayload,
	UserControlOperation,
	UserControlRequest,
	UserControlResponse,
	UserControlResult,
} from "./contract";
export {
	ConnectionStatusRequestSchema,
	ConnectionStatusResultSchema,
	DeleteRuleParamsSchema,
	DeleteRuleRequestSchema,
	DeleteRuleResultSchema,
	EmptyParamsSchema,
	HttpOriginSchema,
	isHttpOrigin,
	isUserControlMessage,
	MAX_USER_CONTROL_MESSAGE_LENGTH,
	parseUserControlRequest,
	ReconnectRequestSchema,
	ReconnectResultSchema,
	RevertRuleParamsSchema,
	RevertRuleRequestSchema,
	RevertRuleResultSchema,
	recoverUserControlRequestId,
	SetOriginPausedParamsSchema,
	SetOriginPausedRequestSchema,
	SetOriginPausedResultSchema,
	SetRuleEnabledParamsSchema,
	SetRuleEnabledRequestSchema,
	SetRuleEnabledResultSchema,
	UpsertRuleParamsSchema,
	UpsertRuleRequestSchema,
	UpsertRuleResultSchema,
	USER_CONTROL_MESSAGE_TYPE,
	USER_CONTROL_OPERATIONS,
	USER_CONTROL_RESPONSE_TYPE,
	UserControlErrorPayloadSchema,
	UserControlRequestIdSchema,
	UserControlRequestSchema,
	UserControlResponseSchema,
	UserControlResultSchema,
	UserControlRuleIdSchema,
	UserControlRuleVersionSchema,
} from "./contract";
export type { UserControlErrorCode } from "./errors";
export { USER_CONTROL_ERROR_CODES } from "./errors";
export { isPatternValid } from "./pattern";
export type { RpcFetch, RpcFetchResponse } from "./rpc";
export { LEADER_RPC_URL, systemRpcFetch } from "./rpc";
