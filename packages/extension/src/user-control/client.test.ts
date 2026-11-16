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

		expect(harness.sent.map((request) => request.operation)).toEqual([
			"reconnect",
			"set_origin_paused",
			"set_rule_enabled",
		]);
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
