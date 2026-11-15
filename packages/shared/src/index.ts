/**
 * Shared public API for Redesign Anything.
 *
 * Consumers import schemas, matching, and their inferred types from this entry
 * point and must not depend on internal file paths.
 */

export type { CssPatch, CssPatchResult } from "./css-patch.js";
export {
	applyCssPatch,
	countLiteralOccurrences,
	normalizeCssNewlines,
} from "./css-patch.js";
export type { UrlMatchable } from "./matcher.js";
export { globToRegExpSource, matchesUrl } from "./matcher.js";
export type { CascadeRule, RuleActivity } from "./priority.js";
export {
	compareCascadeOrder,
	isActiveRule,
	patternTier,
	selectActiveRules,
} from "./priority.js";
export type {
	ExtensionHelloMessage,
	ExtensionMessage,
	FollowerHelloMessage,
	FollowerMessage,
	PingMessage,
	PongMessage,
	ProtocolErrorMessage,
	RpcError,
	RpcErrorResponse,
	RpcOperation,
	RpcRequest,
	RpcResponse,
	RpcSuccessResponse,
	RuleRequestMessage,
	RuleSummariesMessage,
	RuleTransferMessage,
	RuleUpdateMessage,
	WebSocketMessage,
} from "./rpc.js";
export {
	ExtensionHelloMessageSchema,
	ExtensionMessageSchema,
	FollowerHelloMessageSchema,
	FollowerMessageSchema,
	PingMessageSchema,
	PongMessageSchema,
	PROTOCOL_VERSION,
	ProtocolErrorMessageSchema,
	ProtocolVersionSchema,
	RpcErrorResponseSchema,
	RpcErrorSchema,
	RpcOperationSchema,
	RpcRequestSchema,
	RpcResponseSchema,
	RpcSuccessResponseSchema,
	RuleRequestMessageSchema,
	RuleSummariesMessageSchema,
	RuleSummarySchema,
	RuleTransferMessageSchema,
	RuleUpdateMessageSchema,
	WebSocketMessageSchema,
} from "./rpc.js";
export type { PatternType, RuleRevision, StyleRule } from "./schemas.js";
export {
	MAX_RULE_REVISIONS,
	PatternTypeSchema,
	RuleRevisionSchema,
	StyleRuleSchema,
} from "./schemas.js";
export type {
	RuleCollection,
	RuleMerge,
	RuleMetadata,
	RuleSummary,
	SummaryReconciliation,
} from "./sync.js";
export {
	canonicalRuleEncoding,
	compareRuleMetadata,
	compareRules,
	compareRuleToSummary,
	createRuleSummary,
	reconcileRuleSummaries,
	reconcileRules,
	selectRuleWinner,
} from "./sync.js";
