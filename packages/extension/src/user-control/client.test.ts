import { describe, expect, it } from "vitest";
import { createUserControlClient, type UserControlTransport } from "./client";
import {
	parseUserControlRequest,
	USER_CONTROL_ERROR_CODES,
	USER_CONTROL_MESSAGE_TYPE,
	USER_CONTROL_RESPONSE_TYPE,
	type UserControlRequest,
	UserControlResponseSchema,
	type UserControlResult,
} from "./contract";

const RULE = {
	id: "rule-a",
	name: "Fixture",
	urlPattern: "https://example.test/*",
	patternType: "glob" as const,
	css: "body { color: red; }",
	enabled: true,
	version: 1,
	updatedAt: 1_700_000_000_000,
	revisions: [{ version: 1, createdAt: 1_700_000_000_000 }],
};

function resultFor(request: UserControlRequest): UserControlResult {
	switch (request.operation) {
		case "connection_status":
			return { operation: "connection_status", connected: true };
		case "reconnect":
			return { operation: "reconnect", connected: false };
		case "set_origin_paused":
			return {
				operation: "set_origin_paused",
				origin: request.params.origin,
				paused: request.params.paused,
				changed: true,
			};
		case "set_rule_enabled":
			return {
				operation: "set_rule_enabled",
				ruleId: request.params.ruleId,
				enabled: request.params.enabled,
				changed: true,
			};
		case "upsert_rule":
			return { operation: "upsert_rule", rule: RULE };
		case "delete_rule":
			return {
				operation: "delete_rule",
				rule: { ...RULE, deletedAt: RULE.updatedAt + 1 },
			};
		case "revert_rule":
			return { operation: "revert_rule", ruleId: request.params.ruleId };
	}
}

function respondingTransport(
	response: (request: UserControlRequest) => unknown,
): { transport: UserControlTransport; sent: UserControlRequest[] } {
	const sent: UserControlRequest[] = [];
	return {
		sent,
		transport: {
			async sendMessage(message) {
				const parsed = parseUserControlRequest(message);
				if (!parsed.ok) {
					throw new Error("The client sent an invalid request");
				}
				sent.push(parsed.request);
				return response(parsed.request);
			},
		},
	};
}

function client(transport: UserControlTransport) {
	return createUserControlClient({
		transport,
		createRequestId: () => "request-1",
	});
}

describe("createUserControlClient", () => {
	it("sends a correlated connection-status request", async () => {
		const harness = respondingTransport((request) => ({
			type: USER_CONTROL_RESPONSE_TYPE,
			requestId: request.requestId,
			ok: true,
			result: { operation: "connection_status", connected: true },
		}));
		const response = await client(harness.transport).connectionStatus();

		expect(harness.sent).toEqual([
			{
				type: USER_CONTROL_MESSAGE_TYPE,
				requestId: "request-1",
				operation: "connection_status",
				params: {},
			},
		]);
		expect(response).toMatchObject({
			ok: true,
			result: { connected: true },
		});
	});

	it("builds every typed request with its validated parameters", async () => {
		const harness = respondingTransport((request) => ({
			type: USER_CONTROL_RESPONSE_TYPE,
			requestId: request.requestId,
			ok: true,
			result: resultFor(request),
		}));
		const bridge = client(harness.transport);

		await bridge.reconnect();
		await bridge.setOriginPaused("https://example.test", true);
		await bridge.setRuleEnabled("rule-a", false);
		await bridge.upsertRule({
			id: "rule-a",
			name: "Fixture",
			urlPattern: "https://example.test/*",
			css: "body { color: red; }",
		});
		await bridge.deleteRule("rule-a");
		await bridge.revertRule({ ruleId: "rule-a", version: 2 });

		expect(harness.sent.map((request) => request.operation)).toEqual([
			"reconnect",
			"set_origin_paused",
			"set_rule_enabled",
			"upsert_rule",
			"delete_rule",
			"revert_rule",
		]);
		expect(harness.sent[3]?.params).toEqual({
			id: "rule-a",
			name: "Fixture",
			urlPattern: "https://example.test/*",
			css: "body { color: red; }",
		});
		expect(harness.sent[4]?.params).toEqual({ ruleId: "rule-a" });
		expect(harness.sent[5]?.params).toEqual({ ruleId: "rule-a", version: 2 });
	});

	it("returns the committed record for rule mutations", async () => {
		const harness = respondingTransport((request) => ({
			type: USER_CONTROL_RESPONSE_TYPE,
			requestId: request.requestId,
			ok: true,
			result: resultFor(request),
		}));
		const bridge = client(harness.transport);

		const upserted = await bridge.upsertRule({
			name: "Fixture",
			urlPattern: "https://example.test/*",
			css: "body { color: red; }",
		});
		const deleted = await bridge.deleteRule("rule-a");

		expect(upserted).toMatchObject({
			ok: true,
			result: { operation: "upsert_rule", rule: { id: "rule-a", version: 1 } },
		});
		expect(deleted).toMatchObject({
			ok: true,
			result: {
				operation: "delete_rule",
				rule: { id: "rule-a", deletedAt: RULE.updatedAt + 1 },
			},
		});
	});

	it("builds revert requests with and without a target version", async () => {
		const harness = respondingTransport((request) => ({
			type: USER_CONTROL_RESPONSE_TYPE,
			requestId: request.requestId,
			ok: true,
			result: resultFor(request),
		}));
		const bridge = client(harness.transport);

		const undo = await bridge.revertRule({ ruleId: "rule-a" });
		const exact = await bridge.revertRule({ ruleId: "rule-a", version: 3 });

		expect(harness.sent[0]?.params).toEqual({ ruleId: "rule-a" });
		expect(harness.sent[1]?.params).toEqual({ ruleId: "rule-a", version: 3 });
		expect(undo).toMatchObject({
			requestId: "request-1",
			ok: true,
			result: { operation: "revert_rule", ruleId: "rule-a" },
		});
		expect(exact).toMatchObject({ ok: true, result: { ruleId: "rule-a" } });
	});

	it("maps revert leader failures without rewriting their codes", async () => {
		const codes = [
			USER_CONTROL_ERROR_CODES.bridgeUnavailable,
			USER_CONTROL_ERROR_CODES.revisionNotFound,
			USER_CONTROL_ERROR_CODES.noPreviousRevision,
			USER_CONTROL_ERROR_CODES.rpcFailed,
		];
		for (const code of codes) {
			const bridge = client({
				async sendMessage() {
					return {
						type: USER_CONTROL_RESPONSE_TYPE,
						requestId: "request-1",
						ok: false,
						error: { code, message: "The rule could not be reverted" },
					};
				},
			});

			await expect(
				bridge.revertRule({ ruleId: "rule-a" }),
			).resolves.toMatchObject({ ok: false, error: { code } });
		}
	});

	it("returns a bounded bridge_unavailable error when the transport throws", async () => {
		const bridge = client({
			async sendMessage() {
				throw new Error("The message port closed");
			},
		});

		const response = await bridge.connectionStatus();

		expect(UserControlResponseSchema.safeParse(response).success).toBe(true);
		expect(response).toMatchObject({
			requestId: "request-1",
			ok: false,
			error: { code: USER_CONTROL_ERROR_CODES.bridgeUnavailable },
		});
	});

	it("rejects an invalid response shape", async () => {
		const bridge = client({
			async sendMessage() {
				return { ok: true };
			},
		});

		const response = await bridge.connectionStatus();

		expect(response).toMatchObject({
			ok: false,
			error: { code: USER_CONTROL_ERROR_CODES.invalidResponse },
		});
	});

	it("rejects a response correlated to another request", async () => {
		const bridge = client({
			async sendMessage() {
				return {
					type: USER_CONTROL_RESPONSE_TYPE,
					requestId: "request-other",
					ok: true,
					result: { operation: "connection_status", connected: true },
				};
			},
		});

		const response = await bridge.connectionStatus();

		expect(response).toMatchObject({
			requestId: "request-1",
			ok: false,
			error: { code: USER_CONTROL_ERROR_CODES.invalidResponse },
		});
	});

	it("passes a background rejection through unchanged", async () => {
		const bridge = client({
			async sendMessage() {
				return {
					type: USER_CONTROL_RESPONSE_TYPE,
					requestId: "request-1",
					ok: false,
					error: {
						code: USER_CONTROL_ERROR_CODES.senderRejected,
						message: "The origin does not match the sender tab",
					},
				};
			},
		});

		const response = await bridge.setOriginPaused("https://example.test", true);

		expect(response).toMatchObject({
			ok: false,
			error: { code: USER_CONTROL_ERROR_CODES.senderRejected },
		});
	});

	it("maps rule mutation failures without rewriting their codes", async () => {
		const codes = [
			USER_CONTROL_ERROR_CODES.ruleNotFound,
			USER_CONTROL_ERROR_CODES.ruleDeleted,
			USER_CONTROL_ERROR_CODES.invalidRequest,
		];
		for (const code of codes) {
			const bridge = client({
				async sendMessage() {
					return {
						type: USER_CONTROL_RESPONSE_TYPE,
						requestId: "request-1",
						ok: false,
						error: { code, message: "The rule could not be changed" },
					};
				},
			});

			await expect(
				bridge.upsertRule({
					name: "Fixture",
					urlPattern: "https://example.test/*",
					css: "",
				}),
			).resolves.toMatchObject({ ok: false, error: { code } });
			await expect(bridge.deleteRule("rule-a")).resolves.toMatchObject({
				ok: false,
				error: { code },
			});
		}
	});

	it("rejects a rule mutation reply correlated to another request", async () => {
		const bridge = client({
			async sendMessage() {
				return {
					type: USER_CONTROL_RESPONSE_TYPE,
					requestId: "request-other",
					ok: true,
					result: {
						operation: "upsert_rule",
						rule: RULE,
					},
				};
			},
		});

		const response = await bridge.upsertRule({
			name: "Fixture",
			urlPattern: "https://example.test/*",
			css: "",
		});

		expect(response).toMatchObject({
			requestId: "request-1",
			ok: false,
			error: { code: USER_CONTROL_ERROR_CODES.invalidResponse },
		});
	});

	it("generates unique request IDs without a caller-supplied source", async () => {
		const ids: string[] = [];
		const bridge = createUserControlClient({
			transport: {
				async sendMessage(message) {
					const parsed = parseUserControlRequest(message);
					if (!parsed.ok) {
						throw new Error("The client sent an invalid request");
					}
					ids.push(parsed.request.requestId);
					return {
						type: USER_CONTROL_RESPONSE_TYPE,
						requestId: parsed.request.requestId,
						ok: true,
						result: { operation: "connection_status", connected: false },
					};
				},
			},
		});

		await bridge.connectionStatus();
		await bridge.connectionStatus();

		expect(ids).toHaveLength(2);
		expect(ids[0]).not.toBe(ids[1]);
	});
});
