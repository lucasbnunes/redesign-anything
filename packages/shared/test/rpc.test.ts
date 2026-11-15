import {
	ExtensionMessageSchema,
	FollowerMessageSchema,
	PingMessageSchema,
	PROTOCOL_VERSION,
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
