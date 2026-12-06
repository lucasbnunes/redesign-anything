/**
 * Shared public API for Redesign Anything.
 *
 * Consumers import schemas, matching, and their inferred types from this entry
 * point and must not depend on internal file paths.
 */

export type {
	BoundingRect,
	BrowserOperation,
	BrowserResult,
	CaptureScreenshotParams,
	CaptureScreenshotResult,
	ComputedStyleEntry,
	DomNode,
	GetComputedStylesParams,
	GetComputedStylesResult,
	InspectDomParams,
	InspectDomResult,
	ListTabsParams,
	ListTabsResult,
	ScreenshotResult,
	TabDescriptor,
	TabId,
} from "./browser.js";
export {
	BoundingRectSchema,
	BROWSER_OPERATIONS,
	BrowserOperationSchema,
	BrowserRequestIdSchema,
	BrowserResultSchema,
	CaptureScreenshotParamsSchema,
	CaptureScreenshotResultSchema,
	ComputedStyleEntrySchema,
	CssSelectorSchema,
	countDomNodes,
	DEFAULT_COMPUTED_STYLE_PROPERTIES,
	DEFAULT_MAX_DOM_DEPTH,
	DomNodeSchema,
	GetComputedStylesParamsSchema,
	GetComputedStylesResultSchema,
	InspectDomParamsSchema,
	InspectDomResultSchema,
	ListTabsParamsSchema,
	ListTabsResultSchema,
	MAX_COMPUTED_STYLE_MATCHES,
	MAX_COMPUTED_STYLE_PROPERTIES,
	MAX_DOM_DEPTH,
	MAX_DOM_NODES,
	MAX_SELECTOR_LENGTH,
	MAX_TEXT_PREVIEW_LENGTH,
	PNG_BASE64_PREFIX,
	PngBase64Schema,
	ScreenshotResultSchema,
	TabDescriptorSchema,
	TabIdSchema,
} from "./browser.js";
export type { CssPatch, CssPatchResult } from "./css-patch.js";
export {
	applyCssPatch,
	countLiteralOccurrences,
	normalizeCssNewlines,
} from "./css-patch.js";
export type { UrlMatchable } from "./matcher.js";
export { globToRegExpSource, matchesUrl } from "./matcher.js";
export type { CssPreviewEntry, CssPreviewsRecord } from "./previews.js";
export {
	CssPreviewEntrySchema,
	CssPreviewsRecordSchema,
} from "./previews.js";
export type { CascadeRule, RuleActivity } from "./priority.js";
export {
	compareCascadeOrder,
	isActiveRule,
	patternTier,
	selectActiveRules,
} from "./priority.js";
export type { CssRevisionOptions } from "./revisions.js";
export {
	appendRuleRevision,
	createRuleRevision,
	nextRuleTimestamp,
	trimRuleRevisions,
	withCssRevision,
} from "./revisions.js";
export type {
	BrowserErrorResponseMessage,
	BrowserRequestMessage,
	BrowserResponseMessage,
	BrowserSuccessResponseMessage,
	ExtensionHelloMessage,
	ExtensionMessage,
	FollowerHelloMessage,
	FollowerMessage,
	PingMessage,
	PongMessage,
	PreviewRuleParams,
	PreviewRuleResult,
	PreviewUpdateMessage,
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
	BrowserErrorResponseMessageSchema,
	BrowserRequestMessageSchema,
	BrowserResponseMessageSchema,
	BrowserSuccessResponseMessageSchema,
	ExtensionHelloMessageSchema,
	ExtensionMessageSchema,
	FollowerHelloMessageSchema,
	FollowerMessageSchema,
	PingMessageSchema,
	PongMessageSchema,
	PROTOCOL_VERSION,
	PreviewRuleParamsSchema,
	PreviewRuleResultSchema,
	PreviewUpdateMessageSchema,
	ProtocolErrorMessageSchema,
	ProtocolVersionSchema,
	RpcErrorResponseSchema,
	RpcErrorSchema,
	RpcOperationSchema,
	RpcRequestSchema,
	RpcResponseSchema,
	RpcSuccessResponseSchema,
	RULE_OPERATIONS,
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
