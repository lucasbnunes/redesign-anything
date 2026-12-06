import { z } from "zod";
import {
	BROWSER_OPERATIONS,
	BrowserRequestIdSchema,
	BrowserResultSchema,
	CaptureScreenshotParamsSchema,
	GetComputedStylesParamsSchema,
	InspectDomParamsSchema,
	ListTabsParamsSchema,
} from "./browser.js";
import { CssPreviewEntrySchema } from "./previews.js";
import { StyleRuleSchema } from "./schemas.js";
import type { RuleSummary } from "./sync.js";

/**
 * Current wire protocol version for both WebSocket and HTTP RPC messages.
 *
 * Every message and envelope carries this exact value; a peer with a different
 * version is rejected before any rule state is touched.
 */
export const PROTOCOL_VERSION = 1;

/**
 * The only accepted protocol version.
 */
export const ProtocolVersionSchema = z.literal(PROTOCOL_VERSION);

/**
 * A structured RPC error.
 */
export const RpcErrorSchema = z.object({
	code: z.string().min(1),
	message: z.string(),
	details: z.unknown().optional(),
});

export type RpcError = z.infer<typeof RpcErrorSchema>;

/**
 * A handshake summary for one rule, matching {@link RuleSummary}.
 *
 * Summaries intentionally omit CSS and revision metadata; complete records
 * are transferred separately with {@link StyleRuleSchema}.
 */
export const RuleSummarySchema: z.ZodType<RuleSummary> = z.object({
	id: z.string().min(1),
	updatedAt: z.number().int().nonnegative(),
	version: z.number().int().positive(),
	deletedAt: z.number().int().nonnegative().optional(),
});

/**
 * The opening message sent by an extension on `/ws`.
 *
 * Carries the sender's summaries so both peers can plan record transfers.
 */
export const ExtensionHelloMessageSchema = z.object({
	protocolVersion: ProtocolVersionSchema,
	type: z.literal("extension-hello"),
	summaries: z.array(RuleSummarySchema),
});

export type ExtensionHelloMessage = z.infer<typeof ExtensionHelloMessageSchema>;

/**
 * The opening message sent by a follower on `/follower`.
 */
export const FollowerHelloMessageSchema = z.object({
	protocolVersion: ProtocolVersionSchema,
	type: z.literal("follower-hello"),
});

export type FollowerHelloMessage = z.infer<typeof FollowerHelloMessageSchema>;

/**
 * A complete summary set exchanged during or after a handshake.
 */
export const RuleSummariesMessageSchema = z.object({
	protocolVersion: ProtocolVersionSchema,
	type: z.literal("rule-summaries"),
	summaries: z.array(RuleSummarySchema),
});

export type RuleSummariesMessage = z.infer<typeof RuleSummariesMessageSchema>;

/**
 * A request for the complete records of the listed rule IDs.
 */
export const RuleRequestMessageSchema = z.object({
	protocolVersion: ProtocolVersionSchema,
	type: z.literal("rule-request"),
	ids: z.array(z.string().min(1)).min(1),
});

export type RuleRequestMessage = z.infer<typeof RuleRequestMessageSchema>;

/**
 * A transfer of complete, validated rule records.
 */
export const RuleTransferMessageSchema = z.object({
	protocolVersion: ProtocolVersionSchema,
	type: z.literal("rule-transfer"),
	rules: z.array(StyleRuleSchema),
});

export type RuleTransferMessage = z.infer<typeof RuleTransferMessageSchema>;

/**
 * A committed server update broadcast to connected extensions.
 */
export const RuleUpdateMessageSchema = z.object({
	protocolVersion: ProtocolVersionSchema,
	type: z.literal("rule-update"),
	rule: StyleRuleSchema,
});

export type RuleUpdateMessage = z.infer<typeof RuleUpdateMessageSchema>;

/**
 * An ephemeral preview set or clear for one rule.
 *
 * The leader sends this to connected extensions; a null `entry` clears the
 * preview. Preview content is never persisted by the leader and never enters
 * handshake reconciliation.
 */
export const PreviewUpdateMessageSchema = z.object({
	protocolVersion: ProtocolVersionSchema,
	type: z.literal("preview-update"),
	ruleId: z.string().min(1),
	entry: CssPreviewEntrySchema.nullable(),
});

export type PreviewUpdateMessage = z.infer<typeof PreviewUpdateMessageSchema>;

/**
 * An application-level keep-alive request.
 */
export const PingMessageSchema = z.object({
	protocolVersion: ProtocolVersionSchema,
	type: z.literal("ping"),
});

export type PingMessage = z.infer<typeof PingMessageSchema>;

/**
 * The response to an application-level keep-alive request.
 */
export const PongMessageSchema = z.object({
	protocolVersion: ProtocolVersionSchema,
	type: z.literal("pong"),
});

export type PongMessage = z.infer<typeof PongMessageSchema>;

/**
 * A protocol-level error report.
 */
export const ProtocolErrorMessageSchema = z.object({
	protocolVersion: ProtocolVersionSchema,
	type: z.literal("protocol-error"),
	code: z.string().min(1),
	message: z.string(),
});

export type ProtocolErrorMessage = z.infer<typeof ProtocolErrorMessageSchema>;

/**
 * A leader-to-extension request for one browser operation.
 *
 * The request is versioned like every other message; `requestId` is unique per
 * in-flight call so concurrent responses stay correlated. `params` uses the
 * operation-specific schema for its `operation` value.
 */
export const BrowserRequestMessageSchema = z.discriminatedUnion("operation", [
	z.object({
		protocolVersion: ProtocolVersionSchema,
		type: z.literal("browser-request"),
		requestId: BrowserRequestIdSchema,
		operation: z.literal("list_tabs"),
		params: ListTabsParamsSchema,
	}),
	z.object({
		protocolVersion: ProtocolVersionSchema,
		type: z.literal("browser-request"),
		requestId: BrowserRequestIdSchema,
		operation: z.literal("inspect_dom"),
		params: InspectDomParamsSchema,
	}),
	z.object({
		protocolVersion: ProtocolVersionSchema,
		type: z.literal("browser-request"),
		requestId: BrowserRequestIdSchema,
		operation: z.literal("get_computed_styles"),
		params: GetComputedStylesParamsSchema,
	}),
	z.object({
		protocolVersion: ProtocolVersionSchema,
		type: z.literal("browser-request"),
		requestId: BrowserRequestIdSchema,
		operation: z.literal("capture_screenshot"),
		params: CaptureScreenshotParamsSchema,
	}),
]);

export type BrowserRequestMessage = z.infer<typeof BrowserRequestMessageSchema>;

/**
 * A successful extension-to-leader browser response.
 *
 * Repeats the request's `requestId` and carries the operation-specific result
 * tagged with the same operation.
 */
export const BrowserSuccessResponseMessageSchema = z.object({
	protocolVersion: ProtocolVersionSchema,
	type: z.literal("browser-response"),
	requestId: BrowserRequestIdSchema,
	ok: z.literal(true),
	result: BrowserResultSchema,
});

export type BrowserSuccessResponseMessage = z.infer<
	typeof BrowserSuccessResponseMessageSchema
>;

/**
 * A failed extension-to-leader browser response.
 *
 * Repeats the request's `requestId` and carries a structured error, so the
 * leader can reject the pending call without inventing a result.
 */
export const BrowserErrorResponseMessageSchema = z.object({
	protocolVersion: ProtocolVersionSchema,
	type: z.literal("browser-response"),
	requestId: BrowserRequestIdSchema,
	ok: z.literal(false),
	error: RpcErrorSchema,
});

export type BrowserErrorResponseMessage = z.infer<
	typeof BrowserErrorResponseMessageSchema
>;

/**
 * Every valid extension-to-leader browser response.
 */
export const BrowserResponseMessageSchema = z.discriminatedUnion("ok", [
	BrowserSuccessResponseMessageSchema,
	BrowserErrorResponseMessageSchema,
]);

export type BrowserResponseMessage = z.infer<
	typeof BrowserResponseMessageSchema
>;

const SHARED_MESSAGES = [
	RuleSummariesMessageSchema,
	RuleRequestMessageSchema,
	RuleTransferMessageSchema,
	RuleUpdateMessageSchema,
	PingMessageSchema,
	PongMessageSchema,
	ProtocolErrorMessageSchema,
] as const;

/**
 * Every message an extension peer may send on `/ws`.
 */
export const ExtensionMessageSchema = z.discriminatedUnion("type", [
	ExtensionHelloMessageSchema,
	...SHARED_MESSAGES,
	BrowserResponseMessageSchema,
]);

export type ExtensionMessage = z.infer<typeof ExtensionMessageSchema>;

/**
 * Every message a follower peer may send on `/follower`.
 */
export const FollowerMessageSchema = z.discriminatedUnion("type", [
	FollowerHelloMessageSchema,
	PingMessageSchema,
	PongMessageSchema,
	ProtocolErrorMessageSchema,
]);

export type FollowerMessage = z.infer<typeof FollowerMessageSchema>;

/**
 * Every valid WebSocket message, regardless of peer role.
 *
 * Unknown message types, missing fields, invalid rules, and incompatible
 * protocol versions fail parsing.
 */
export const WebSocketMessageSchema = z.discriminatedUnion("type", [
	ExtensionHelloMessageSchema,
	FollowerHelloMessageSchema,
	...SHARED_MESSAGES,
	PreviewUpdateMessageSchema,
	BrowserRequestMessageSchema,
	BrowserResponseMessageSchema,
]);

export type WebSocketMessage = z.infer<typeof WebSocketMessageSchema>;

/**
 * The validated parameters accepted by `preview_rule`.
 *
 * Exactly one action is required: a CSS string previews that content, while
 * `clear: true` removes the active preview.
 */
export const PreviewRuleParamsSchema = z
	.object({
		id: z.string().min(1),
		css: z.string().optional(),
		clear: z.boolean().optional(),
	})
	.strict()
	.superRefine((value, ctx) => {
		if (value.clear === false) {
			ctx.addIssue({
				code: "custom",
				path: ["clear"],
				message: "clear must be true when supplied",
			});
			return;
		}
		const setsCss = value.css !== undefined;
		const clears = value.clear === true;
		if (setsCss === clears) {
			ctx.addIssue({
				code: "custom",
				message: "Provide exactly one of css or clear",
			});
		}
	});

export type PreviewRuleParams = z.infer<typeof PreviewRuleParamsSchema>;

/**
 * The result of one accepted `preview_rule` call.
 *
 * `baseVersion` is the committed rule version the preview targets, so a stale
 * preview is diagnosable. `cleared` distinguishes a removal from a set.
 */
export const PreviewRuleResultSchema = z
	.object({
		id: z.string().min(1),
		baseVersion: z.number().int().positive(),
		cleared: z.boolean(),
	})
	.strict();

export type PreviewRuleResult = z.infer<typeof PreviewRuleResultSchema>;

/**
 * Operations accepted by the loopback `/rpc` endpoint.
 *
 * Names match the MCP tools so follower forwarding stays one-to-one; browser
 * operations are additional variants, not a protocol-version change.
 */
export const RULE_OPERATIONS = [
	"list_rules",
	"get_rule",
	"upsert_rule",
	"patch_rule_css",
	"toggle_rule",
	"delete_rule",
	"revert_rule",
	"preview_rule",
] as const;

export const RpcOperationSchema = z.enum([
	...RULE_OPERATIONS,
	...BROWSER_OPERATIONS,
]);

export type RpcOperation = z.infer<typeof RpcOperationSchema>;

/**
 * A request envelope for the leader's `/rpc` endpoint.
 *
 * Unknown operations fail validation; each operation validates its own
 * `params` payload in the rule or browser service.
 */
export const RpcRequestSchema = z.object({
	protocolVersion: ProtocolVersionSchema,
	operation: RpcOperationSchema,
	params: z.record(z.string(), z.unknown()),
});

export type RpcRequest = z.infer<typeof RpcRequestSchema>;

/**
 * A successful RPC response carrying the operation result.
 */
export const RpcSuccessResponseSchema = z.object({
	protocolVersion: ProtocolVersionSchema,
	ok: z.literal(true),
	result: z.custom<unknown>((value) => value !== undefined, {
		message: "RPC result is required",
	}),
});

export type RpcSuccessResponse = z.infer<typeof RpcSuccessResponseSchema>;

/**
 * A failed RPC response carrying a structured error.
 */
export const RpcErrorResponseSchema = z.object({
	protocolVersion: ProtocolVersionSchema,
	ok: z.literal(false),
	error: RpcErrorSchema,
});

export type RpcErrorResponse = z.infer<typeof RpcErrorResponseSchema>;

/**
 * The response envelope for the leader's `/rpc` endpoint.
 */
export const RpcResponseSchema = z.discriminatedUnion("ok", [
	RpcSuccessResponseSchema,
	RpcErrorResponseSchema,
]);

export type RpcResponse = z.infer<typeof RpcResponseSchema>;
