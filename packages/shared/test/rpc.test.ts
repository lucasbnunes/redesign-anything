import {
	BrowserRequestMessageSchema,
	BrowserResponseMessageSchema,
	ExtensionMessageSchema,
	FollowerMessageSchema,
	PingMessageSchema,
	PROTOCOL_VERSION,
	PreviewRuleParamsSchema,
	PreviewUpdateMessageSchema,
	RpcOperationSchema,
	RpcRequestSchema,
	RpcResponseSchema,
	RuleSummarySchema,
	StyleRuleSchema,
	WebSocketMessageSchema,
} from "@redesign-anything/shared";
import { describe, expect, it } from "vitest";

const BASE_TIME = 1_700_000_000_000;

/** A complete, valid rule fixture used as the base for malformed variants. */
function validRule(): Record<string, unknown> {
	return {
		id: "rule-1",
		name: "Dark theme",
		urlPattern: "https://example.com/*",
		patternType: "glob",
		css: "body { background: #111; color: #eee; }",
		enabled: true,
		version: 3,
		updatedAt: BASE_TIME,
		revisions: [{ version: 1, createdAt: BASE_TIME }],
	};
}

function tombstoneRule(): Record<string, unknown> {
	return {
		...validRule(),
		enabled: false,
		css: "",
		deletedAt: BASE_TIME + 100,
	};
}

function validSummary(): Record<string, unknown> {
	return {
		id: "rule-1",
		updatedAt: BASE_TIME,
		version: 3,
	};
}

/** One valid instance of every WebSocket message variant. */
function validMessages(): Record<string, unknown>[] {
	return [
		{
			protocolVersion: PROTOCOL_VERSION,
			type: "extension-hello",
			summaries: [
				validSummary(),
				{ ...validSummary(), id: "rule-2", deletedAt: BASE_TIME + 1 },
			],
		},
		{ protocolVersion: PROTOCOL_VERSION, type: "follower-hello" },
		{
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-summaries",
			summaries: [validSummary()],
		},
		{
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-request",
			ids: ["rule-1"],
		},
		{
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-transfer",
			rules: [validRule(), tombstoneRule()],
		},
		{
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-update",
			rule: validRule(),
		},
		{ protocolVersion: PROTOCOL_VERSION, type: "ping" },
		{ protocolVersion: PROTOCOL_VERSION, type: "pong" },
		{
			protocolVersion: PROTOCOL_VERSION,
			type: "protocol-error",
			code: "invalid-message",
			message: "Unknown message type",
		},
	];
}

describe("RuleSummarySchema", () => {
	it("accepts active and deleted summaries", () => {
		expect(RuleSummarySchema.safeParse(validSummary()).success).toBe(true);
		expect(
			RuleSummarySchema.safeParse({
				...validSummary(),
				deletedAt: BASE_TIME + 1,
			}).success,
		).toBe(true);
	});

	it.each([
		["negative updatedAt", { updatedAt: -1 }],
		["non-integer updatedAt", { updatedAt: 1.5 }],
		["zero version", { version: 0 }],
		["empty id", { id: "" }],
	])("rejects a summary with %s", (_label, override) => {
		expect(
			RuleSummarySchema.safeParse({
				...validSummary(),
				...override,
			}).success,
		).toBe(false);
	});
});

describe("WebSocketMessageSchema", () => {
	it("accepts every message variant", () => {
		for (const message of validMessages()) {
			expect(
				WebSocketMessageSchema.safeParse(message).success,
				JSON.stringify(message),
			).toBe(true);
		}
	});

	it("rejects an unknown message type", () => {
		expect(
			WebSocketMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				type: "rule-unknown",
			}).success,
		).toBe(false);
	});

	it("rejects a missing message type", () => {
		expect(
			WebSocketMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
			}).success,
		).toBe(false);
	});

	it("rejects an incompatible protocol version", () => {
		expect(
			WebSocketMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION + 1,
				type: "ping",
			}).success,
		).toBe(false);
	});

	it("rejects a nonliteral protocol version", () => {
		expect(
			WebSocketMessageSchema.safeParse({
				protocolVersion: String(PROTOCOL_VERSION),
				type: "ping",
			}).success,
		).toBe(false);
	});

	it("rejects non-object messages", () => {
		for (const message of [null, "ping", 1, []]) {
			expect(WebSocketMessageSchema.safeParse(message).success).toBe(false);
		}
	});

	it("rejects an invalid rule inside a transfer", () => {
		expect(
			WebSocketMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				type: "rule-transfer",
				rules: [{ ...validRule(), version: 0 }],
			}).success,
		).toBe(false);
	});

	it("rejects an invalid rule inside an update", () => {
		const invalid = validRule();
		delete invalid.css;

		expect(
			WebSocketMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				type: "rule-update",
				rule: invalid,
			}).success,
		).toBe(false);
	});

	it("rejects an invalid summary in a hello message", () => {
		expect(
			WebSocketMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				type: "extension-hello",
				summaries: [{ ...validSummary(), updatedAt: -1 }],
			}).success,
		).toBe(false);
	});

	it("rejects an empty rule-request ID list", () => {
		expect(
			WebSocketMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				type: "rule-request",
				ids: [],
			}).success,
		).toBe(false);
	});
});

describe("PreviewUpdateMessageSchema", () => {
	it("accepts a set payload with a validated preview entry", () => {
		const message = {
			protocolVersion: PROTOCOL_VERSION,
			type: "preview-update",
			ruleId: "rule-1",
			entry: { css: "body { color: red; }", baseVersion: 2 },
		};

		expect(PreviewUpdateMessageSchema.safeParse(message).success).toBe(true);
		expect(WebSocketMessageSchema.safeParse(message).success).toBe(true);
	});

	it("accepts a clear payload", () => {
		const message = {
			protocolVersion: PROTOCOL_VERSION,
			type: "preview-update",
			ruleId: "rule-1",
			entry: null,
		};

		expect(PreviewUpdateMessageSchema.safeParse(message).success).toBe(true);
		expect(WebSocketMessageSchema.safeParse(message).success).toBe(true);
	});

	it("rejects a malformed preview entry", () => {
		expect(
			WebSocketMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				type: "preview-update",
				ruleId: "rule-1",
				entry: { css: "body { }", baseVersion: 0 },
			}).success,
		).toBe(false);
	});

	it("rejects a missing entry and an empty rule ID", () => {
		expect(
			WebSocketMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				type: "preview-update",
				ruleId: "rule-1",
			}).success,
		).toBe(false);
		expect(
			WebSocketMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				type: "preview-update",
				ruleId: "",
				entry: null,
			}).success,
		).toBe(false);
	});
});

describe("PreviewRuleParamsSchema", () => {
	it("accepts a set call", () => {
		expect(
			PreviewRuleParamsSchema.safeParse({
				id: "rule-1",
				css: "body { color: red; }",
			}).success,
		).toBe(true);
	});

	it("accepts a clear call", () => {
		expect(
			PreviewRuleParamsSchema.safeParse({ id: "rule-1", clear: true }).success,
		).toBe(true);
	});

	it.each([
		["both actions", { id: "rule-1", css: "body { }", clear: true }],
		["neither action", { id: "rule-1" }],
		["clear false", { id: "rule-1", clear: false }],
		["empty id", { id: "", css: "body { }" }],
		["non-string css", { id: "rule-1", css: 42 }],
		["unknown key", { id: "rule-1", css: "body { }", extra: true }],
	])("rejects %s", (_label, params) => {
		expect(PreviewRuleParamsSchema.safeParse(params).success).toBe(false);
	});
});

describe("peer role unions", () => {
	it("accepts extension messages on the extension union", () => {
		for (const message of validMessages()) {
			if (message.type === "follower-hello") {
				continue;
			}
			expect(ExtensionMessageSchema.safeParse(message).success).toBe(true);
		}
	});

	it("rejects the follower handshake on the extension union", () => {
		expect(
			ExtensionMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				type: "follower-hello",
			}).success,
		).toBe(false);
	});

	it("accepts the follower handshake and keep-alive on the follower union", () => {
		expect(
			FollowerMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				type: "follower-hello",
			}).success,
		).toBe(true);
		expect(PingMessageSchema.safeParse(validMessages()[6]).success).toBe(true);
	});

	it("rejects rule updates on the follower union", () => {
		expect(
			FollowerMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				type: "rule-update",
				rule: validRule(),
			}).success,
		).toBe(false);
	});
});

describe("RpcRequestSchema", () => {
	it("accepts every operation with a params object", () => {
		for (const operation of RpcOperationSchema.options) {
			expect(
				RpcRequestSchema.safeParse({
					protocolVersion: PROTOCOL_VERSION,
					operation,
					params: {},
				}).success,
			).toBe(true);
		}
	});

	it("accepts operation parameters", () => {
		expect(
			RpcRequestSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				operation: "patch_rule_css",
				params: {
					id: "rule-1",
					patches: [{ search: "red", replacement: "blue" }],
				},
			}).success,
		).toBe(true);
	});

	it("accepts a preview_rule operation envelope", () => {
		expect(
			RpcRequestSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				operation: "preview_rule",
				params: { id: "rule-1", css: "body { color: red; }" },
			}).success,
		).toBe(true);
	});

	it("rejects an unknown operation", () => {
		expect(
			RpcRequestSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				operation: "drop_all_rules",
				params: {},
			}).success,
		).toBe(false);
	});

	it("rejects missing params", () => {
		expect(
			RpcRequestSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				operation: "list_rules",
			}).success,
		).toBe(false);
	});

	it("rejects an incompatible protocol version", () => {
		expect(
			RpcRequestSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION + 1,
				operation: "list_rules",
				params: {},
			}).success,
		).toBe(false);
	});
});

describe("RpcResponseSchema", () => {
	it("accepts a result response", () => {
		expect(
			RpcResponseSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				ok: true,
				result: { rules: [validRule()] },
			}).success,
		).toBe(true);
	});

	it("accepts a null result", () => {
		expect(
			RpcResponseSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				ok: true,
				result: null,
			}).success,
		).toBe(true);
	});

	it("accepts an error response with optional details", () => {
		expect(
			RpcResponseSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				ok: false,
				error: {
					code: "RULE_NOT_FOUND",
					message: "No rule with that ID",
					details: { id: "rule-1" },
				},
			}).success,
		).toBe(true);
	});

	it("rejects a success response without a result", () => {
		expect(
			RpcResponseSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				ok: true,
			}).success,
		).toBe(false);
	});

	it("rejects an unknown response discriminant", () => {
		expect(
			RpcResponseSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				ok: "maybe",
				result: {},
			}).success,
		).toBe(false);
	});

	it("rejects an error response without a code", () => {
		expect(
			RpcResponseSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				ok: false,
				error: { code: "", message: "Broken" },
			}).success,
		).toBe(false);
	});

	it("rejects an incompatible protocol version", () => {
		expect(
			RpcResponseSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION - 1,
				ok: true,
				result: {},
			}).success,
		).toBe(false);
	});
});

describe("StyleRuleSchema transfer payloads", () => {
	it("accepts complete active and tombstone records", () => {
		expect(StyleRuleSchema.safeParse(validRule()).success).toBe(true);
		expect(StyleRuleSchema.safeParse(tombstoneRule()).success).toBe(true);
	});
});

/** The base64 encoding of a 1x1 PNG, used as the screenshot fixture. */
const PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const REQUEST_ID = "0f7f4f26-6a4a-4c02-8b0c-2c6f1d5e9a10";

/** One valid `browser-request` message for every browser operation. */
function validBrowserRequests(): Record<string, unknown>[] {
	return [
		{
			protocolVersion: PROTOCOL_VERSION,
			type: "browser-request",
			requestId: REQUEST_ID,
			operation: "list_tabs",
			params: {},
		},
		{
			protocolVersion: PROTOCOL_VERSION,
			type: "browser-request",
			requestId: REQUEST_ID,
			operation: "inspect_dom",
			params: { tabId: 3, selector: ".card", maxDepth: 12 },
		},
		{
			protocolVersion: PROTOCOL_VERSION,
			type: "browser-request",
			requestId: REQUEST_ID,
			operation: "get_computed_styles",
			params: { selector: ".card", properties: ["display", "color"] },
		},
		{
			protocolVersion: PROTOCOL_VERSION,
			type: "browser-request",
			requestId: REQUEST_ID,
			operation: "capture_screenshot",
			params: { disableRedesign: true },
		},
	];
}

/** One valid `browser-response` message for every browser result variant. */
function validBrowserResponses(): Record<string, unknown>[] {
	return [
		{
			protocolVersion: PROTOCOL_VERSION,
			type: "browser-response",
			requestId: REQUEST_ID,
			ok: true,
			result: {
				operation: "list_tabs",
				tabs: [
					{
						tabId: 3,
						windowId: 1,
						url: "https://example.com/",
						title: "Example",
						active: true,
						matchedRuleIds: ["rule-1"],
					},
				],
			},
		},
		{
			protocolVersion: PROTOCOL_VERSION,
			type: "browser-response",
			requestId: REQUEST_ID,
			ok: true,
			result: {
				operation: "inspect_dom",
				root: {
					tag: "main",
					classes: [],
					children: [{ tag: "h1", classes: [], children: [] }],
				},
				truncated: false,
			},
		},
		{
			protocolVersion: PROTOCOL_VERSION,
			type: "browser-response",
			requestId: REQUEST_ID,
			ok: true,
			result: {
				operation: "get_computed_styles",
				matches: [
					{
						computedStyles: { display: "block" },
						inlineStyles: {},
						rect: { width: 100, height: 20, top: 0, left: 0 },
					},
				],
			},
		},
		{
			protocolVersion: PROTOCOL_VERSION,
			type: "browser-response",
			requestId: REQUEST_ID,
			ok: true,
			result: {
				operation: "capture_screenshot",
				data: PNG_BASE64,
				mimeType: "image/png",
			},
		},
		{
			protocolVersion: PROTOCOL_VERSION,
			type: "browser-response",
			requestId: REQUEST_ID,
			ok: false,
			error: {
				code: "BROWSER_TARGET_NOT_FOUND",
				message: "The tab no longer exists",
			},
		},
	];
}

describe("BrowserRequestMessageSchema", () => {
	it("accepts every browser operation", () => {
		for (const message of validBrowserRequests()) {
			expect(
				BrowserRequestMessageSchema.safeParse(message).success,
				JSON.stringify(message),
			).toBe(true);
		}
	});

	it("applies operation defaults while parsing", () => {
		const result = BrowserRequestMessageSchema.safeParse({
			protocolVersion: PROTOCOL_VERSION,
			type: "browser-request",
			requestId: REQUEST_ID,
			operation: "inspect_dom",
			params: {},
		});

		expect(result.success).toBe(true);
		if (!result.success || result.data.operation !== "inspect_dom") {
			return;
		}
		expect(result.data.params.maxDepth).toBe(6);
		expect(result.data.params.includeAttributes).toBe(false);
	});

	it("rejects an unknown browser operation", () => {
		expect(
			BrowserRequestMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				type: "browser-request",
				requestId: REQUEST_ID,
				operation: "navigate",
				params: { url: "https://example.com/" },
			}).success,
		).toBe(false);
	});

	it.each([
		["a missing request ID", { requestId: undefined }],
		["an empty request ID", { requestId: "" }],
		["a missing params object", { params: undefined }],
		["an incompatible protocol version", { protocolVersion: 2 }],
		["a missing operation", { operation: undefined }],
	])("rejects a request with %s", (_label, override) => {
		const request = validBrowserRequests()[0] ?? {};
		expect(
			BrowserRequestMessageSchema.safeParse({ ...request, ...override })
				.success,
		).toBe(false);
	});

	it.each([
		["an excessive depth", { selector: "body", maxDepth: 13 }],
		["an empty selector", { selector: "" }],
		["a non-boolean attribute option", { includeAttributes: "yes" }],
	])("rejects an inspect_dom request with %s", (_label, params) => {
		expect(
			BrowserRequestMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				type: "browser-request",
				requestId: REQUEST_ID,
				operation: "inspect_dom",
				params,
			}).success,
		).toBe(false);
	});

	it("rejects a get_computed_styles request without a selector", () => {
		expect(
			BrowserRequestMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				type: "browser-request",
				requestId: REQUEST_ID,
				operation: "get_computed_styles",
				params: { properties: ["display"] },
			}).success,
		).toBe(false);
	});

	it("rejects a capture_screenshot request with an invalid tab ID", () => {
		expect(
			BrowserRequestMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				type: "browser-request",
				requestId: REQUEST_ID,
				operation: "capture_screenshot",
				params: { tabId: -1 },
			}).success,
		).toBe(false);
	});

	it("rejects params that belong to another operation", () => {
		expect(
			BrowserRequestMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				type: "browser-request",
				requestId: REQUEST_ID,
				operation: "capture_screenshot",
				params: { selector: "body" },
			}).success,
		).toBe(false);
	});
});

describe("BrowserResponseMessageSchema", () => {
	it("accepts successful and failed responses", () => {
		for (const message of validBrowserResponses()) {
			expect(
				BrowserResponseMessageSchema.safeParse(message).success,
				JSON.stringify(message),
			).toBe(true);
		}
	});

	it("correlates a response with its request ID", () => {
		const request = BrowserRequestMessageSchema.parse(
			validBrowserRequests()[0],
		);
		const response = BrowserResponseMessageSchema.parse({
			protocolVersion: PROTOCOL_VERSION,
			type: "browser-response",
			requestId: request.requestId,
			ok: false,
			error: { code: "BROWSER_UNAVAILABLE", message: "No extension" },
		});

		expect(response.requestId).toBe(request.requestId);
		expect(response.ok).toBe(false);
	});

	it.each([
		["a missing request ID", { requestId: undefined }],
		["an empty request ID", { requestId: "" }],
		["a missing result", { result: undefined }],
		["an unknown discriminant", { ok: "maybe" }],
		["an incompatible protocol version", { protocolVersion: 2 }],
	])("rejects a success response with %s", (_label, override) => {
		const response = validBrowserResponses()[0] ?? {};
		expect(
			BrowserResponseMessageSchema.safeParse({ ...response, ...override })
				.success,
		).toBe(false);
	});

	it("rejects a success response carrying an error instead of a result", () => {
		expect(
			BrowserResponseMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				type: "browser-response",
				requestId: REQUEST_ID,
				ok: true,
				error: { code: "BROKEN", message: "Broken" },
			}).success,
		).toBe(false);
	});

	it("rejects a response with a result that does not match its operation", () => {
		expect(
			BrowserResponseMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				type: "browser-response",
				requestId: REQUEST_ID,
				ok: true,
				result: {
					operation: "capture_screenshot",
					data: "not-a-png",
					mimeType: "image/png",
				},
			}).success,
		).toBe(false);
	});

	it("rejects an error response without a code", () => {
		expect(
			BrowserResponseMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				type: "browser-response",
				requestId: REQUEST_ID,
				ok: false,
				error: { code: "", message: "Broken" },
			}).success,
		).toBe(false);
	});
});

describe("browser messages on the WebSocket unions", () => {
	it("round-trips requests and responses through JSON", () => {
		for (const message of [
			...validBrowserRequests(),
			...validBrowserResponses(),
		]) {
			const first = WebSocketMessageSchema.parse(message);
			const second = WebSocketMessageSchema.parse(
				JSON.parse(JSON.stringify(first)) as unknown,
			);
			expect(second).toEqual(first);
		}
	});

	it("accepts both browser message types on the all-peer union", () => {
		for (const message of [
			...validBrowserRequests(),
			...validBrowserResponses(),
		]) {
			expect(WebSocketMessageSchema.safeParse(message).success).toBe(true);
		}
	});

	it("accepts responses but not requests on the extension union", () => {
		for (const response of validBrowserResponses()) {
			expect(ExtensionMessageSchema.safeParse(response).success).toBe(true);
		}
		for (const request of validBrowserRequests()) {
			expect(ExtensionMessageSchema.safeParse(request).success).toBe(false);
		}
	});

	it("rejects malformed browser responses", () => {
		expect(
			WebSocketMessageSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				type: "browser-response",
				requestId: REQUEST_ID,
				ok: true,
				result: { operation: "list_tabs" },
			}).success,
		).toBe(false);
	});

	it("keeps rule messages compatible", () => {
		for (const message of validMessages()) {
			expect(WebSocketMessageSchema.safeParse(message).success).toBe(true);
		}
		expect(PROTOCOL_VERSION).toBe(1);
	});

	it("keeps the rule operations available beside the browser operations", () => {
		expect(RpcOperationSchema.options).toEqual([
			"list_rules",
			"get_rule",
			"upsert_rule",
			"patch_rule_css",
			"toggle_rule",
			"delete_rule",
			"revert_rule",
			"preview_rule",
			"list_tabs",
			"inspect_dom",
			"get_computed_styles",
			"capture_screenshot",
		]);
		expect(RpcOperationSchema.options).toHaveLength(12);
	});

	it("accepts browser operations on RPC requests", () => {
		for (const operation of [
			"list_tabs",
			"inspect_dom",
			"get_computed_styles",
			"capture_screenshot",
		] as const) {
			expect(
				RpcRequestSchema.safeParse({
					protocolVersion: PROTOCOL_VERSION,
					operation,
					params: {},
				}).success,
			).toBe(true);
		}
	});
});
