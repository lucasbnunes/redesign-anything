import type { StyleRule } from "@redesign-anything/shared";
import { describe, expect, it } from "vitest";
import {
	type DeleteRuleResult,
	parseUserControlRequest,
	type RevertRuleResult,
	type SetOriginPausedResult,
	type SetRuleEnabledResult,
	type UpsertRuleResult,
	USER_CONTROL_ERROR_CODES,
	USER_CONTROL_MESSAGE_TYPE,
	USER_CONTROL_RESPONSE_TYPE,
	UserControlResponseSchema,
} from "./contract";
import { UserControlController } from "./controller";
import {
	createUserControlDispatcher,
	type UserControlMutationTarget,
	type UserControlRequestHandler,
} from "./dispatch";
import { FakeUserControlStorage } from "./test/fakes";

const EXTENSION_ID = "extension-id";
const BASE_TIME = 1_700_000_000_000;
const PAGE_URL = "https://example.test/page";
const ORIGIN = "https://example.test";

function makeRule(overrides: Partial<StyleRule> = {}): StyleRule {
	return {
		id: "rule-a",
		name: "Fixture rule",
		urlPattern: "https://example.test/*",
		patternType: "glob",
		css: "body { color: red; }",
		enabled: true,
		version: 1,
		updatedAt: BASE_TIME,
		revisions: [{ version: 1, createdAt: BASE_TIME }],
		...overrides,
	};
}

function request(
	operation: string,
	params: unknown,
	requestId = "request-1",
): Record<string, unknown> {
	return {
		type: USER_CONTROL_MESSAGE_TYPE,
		requestId,
		operation,
		params,
	};
}

interface Harness {
	handler: UserControlRequestHandler;
	storage: FakeUserControlStorage;
	connections: { status: number; reconnect: number };
	connected: boolean;
}

function setup(
	rules: StyleRule[] = [makeRule()],
	options: {
		target?: UserControlMutationTarget;
		revert?: { connected?: boolean; rpcBody?: unknown };
	} = {},
): Harness {
	const storage = new FakeUserControlStorage({
		rules,
		pausedOrigins: ["https://paused.example"],
	});
	const control =
		options.target ??
		new UserControlController({
			storage,
			clock: { now: () => BASE_TIME + 1_000 },
			connection: {
				status: () => options.revert?.connected ?? true,
			},
			flushSource: {
				async flush() {
					return { ok: true };
				},
			},
			rpcFetch: async () => ({
				status: 200,
				json: async () =>
					options.revert?.rpcBody ?? {
						protocolVersion: 1,
						ok: true,
						result: { id: "rule-a" },
					},
			}),
		});
	const harness: Harness = {
		storage,
		connections: { status: 0, reconnect: 0 },
		connected: false,
		handler: createUserControlDispatcher({
			control,
			connection: {
				status: () => {
					harness.connections.status += 1;
					return harness.connected;
				},
				reconnect: () => {
					harness.connections.reconnect += 1;
					return harness.connected;
				},
			},
			extensionId: EXTENSION_ID,
		}),
	};
	return harness;
}

function expectBounded(response: unknown): void {
	expect(UserControlResponseSchema.safeParse(response).success).toBe(true);
}

const popupSender = { id: EXTENSION_ID };
const contentSender = {
	id: EXTENSION_ID,
	url: PAGE_URL,
	tab: { id: 7, url: PAGE_URL },
};

describe("UserControlDispatcher connection operations", () => {
	it("reports the background connection state", async () => {
		const harness = setup();
		harness.connected = true;

		const response = await harness.handler.handle(
			request("connection_status", {}),
			popupSender,
		);

		expectBounded(response);
		expect(response).toMatchObject({
			type: USER_CONTROL_RESPONSE_TYPE,
			requestId: "request-1",
			ok: true,
			result: { operation: "connection_status", connected: true },
		});
		expect(harness.connections.status).toBe(1);
		expect(harness.connections.reconnect).toBe(0);
	});

	it("forwards an immediate reconnect to the connection owner", async () => {
		const harness = setup();

		const response = await harness.handler.handle(
			request("reconnect", {}),
			popupSender,
		);

		expectBounded(response);
		expect(response).toMatchObject({
			ok: true,
			result: { operation: "reconnect", connected: false },
		});
		expect(harness.connections.reconnect).toBe(1);
	});
});

describe("UserControlDispatcher mutations", () => {
	it("applies an origin pause from an extension page", async () => {
		const harness = setup();

		const response = await harness.handler.handle(
			request("set_origin_paused", { origin: "https://a.test", paused: true }),
			popupSender,
		);

		expectBounded(response);
		expect(response).toMatchObject({
			ok: true,
			result: {
				operation: "set_origin_paused",
				origin: "https://a.test",
				paused: true,
				changed: true,
			},
		});
		expect(harness.storage.state.pausedOrigins).toEqual([
			"https://paused.example",
			"https://a.test",
		]);
	});

	it("applies an origin pause from the tab that owns the origin", async () => {
		const harness = setup();

		const response = await harness.handler.handle(
			request("set_origin_paused", { origin: ORIGIN, paused: true }),
			contentSender,
		);

		expectBounded(response);
		expect(response).toMatchObject({ ok: true });
		expect(harness.storage.state.pausedOrigins).toContain(ORIGIN);
	});

	it("applies a rule enablement change", async () => {
		const harness = setup();

		const response = await harness.handler.handle(
			request("set_rule_enabled", { ruleId: "rule-a", enabled: false }),
			popupSender,
		);

		expectBounded(response);
		expect(response).toMatchObject({
			ok: true,
			result: {
				operation: "set_rule_enabled",
				ruleId: "rule-a",
				enabled: false,
				changed: true,
			},
		});
		expect(harness.storage.state.rules[0]?.enabled).toBe(false);
	});

	it("creates a rule from an extension page without a sender tab", async () => {
		const harness = setup([]);

		const response = await harness.handler.handle(
			request("upsert_rule", {
				name: "Created",
				urlPattern: "https://example.test/*",
				css: "body { color: red; }",
			}),
			popupSender,
		);

		expectBounded(response);
		expect(response).toMatchObject({
			ok: true,
			result: {
				operation: "upsert_rule",
				rule: {
					name: "Created",
					patternType: "urlpattern",
					enabled: true,
					version: 1,
				},
			},
		});
		expect(harness.storage.state.rules).toHaveLength(1);
		expect(harness.storage.writes).toEqual([{ key: "rules" }]);
	});

	it("deletes a rule and answers with its tombstone", async () => {
		const harness = setup();

		const response = await harness.handler.handle(
			request("delete_rule", { ruleId: "rule-a" }),
			popupSender,
		);

		expectBounded(response);
		expect(response).toMatchObject({
			ok: true,
			result: {
				operation: "delete_rule",
				rule: {
					id: "rule-a",
					version: 2,
					updatedAt: BASE_TIME + 1_000,
					deletedAt: BASE_TIME + 1_000,
				},
			},
		});
		expect(harness.storage.state.rules[0]?.deletedAt).toBe(BASE_TIME + 1_000);
	});

	it("routes a revert request and returns its tagged result", async () => {
		const harness = setup();

		const response = await harness.handler.handle(
			request("revert_rule", { ruleId: "rule-a", version: 2 }),
			popupSender,
		);

		expectBounded(response);
		expect(response).toMatchObject({
			ok: true,
			result: { operation: "revert_rule", ruleId: "rule-a" },
		});
		expect(harness.storage.writes).toHaveLength(0);
	});
});

describe("UserControlDispatcher sender validation", () => {
	it("rejects an unsupported origin without a storage write", async () => {
		const harness = setup();

		const response = await harness.handler.handle(
			request("set_origin_paused", { origin: `${ORIGIN}/`, paused: true }),
			popupSender,
		);

		expectBounded(response);
		expect(response).toMatchObject({
			ok: false,
			error: { code: USER_CONTROL_ERROR_CODES.unsupportedOrigin },
		});
		expect(harness.storage.writes).toHaveLength(0);
	});

	it("rejects a content sender whose tab origin differs", async () => {
		const harness = setup();

		const response = await harness.handler.handle(
			request("set_origin_paused", {
				origin: "https://other.test",
				paused: true,
			}),
			contentSender,
		);

		expectBounded(response);
		expect(response).toMatchObject({
			ok: false,
			error: { code: USER_CONTROL_ERROR_CODES.senderRejected },
		});
		expect(harness.storage.writes).toHaveLength(0);
		expect(harness.storage.state.pausedOrigins).toEqual([
			"https://paused.example",
		]);
	});

	it("rejects a content sender whose tab URL is unavailable", async () => {
		const harness = setup();

		const response = await harness.handler.handle(
			request("set_origin_paused", { origin: ORIGIN, paused: true }),
			{ id: EXTENSION_ID, tab: { id: 7 } },
		);

		expectBounded(response);
		expect(response).toMatchObject({
			ok: false,
			error: { code: USER_CONTROL_ERROR_CODES.senderRejected },
		});
		expect(harness.storage.writes).toHaveLength(0);
	});

	it("rejects a content sender on a restricted page", async () => {
		const harness = setup();

		const response = await harness.handler.handle(
			request("set_origin_paused", { origin: ORIGIN, paused: true }),
			{
				id: EXTENSION_ID,
				url: "chrome://settings/",
				tab: { id: 7, url: "chrome://settings/" },
			},
		);

		expectBounded(response);
		expect(response).toMatchObject({
			ok: false,
			error: { code: USER_CONTROL_ERROR_CODES.senderRejected },
		});
	});

	it("rejects a sender that is not this extension", async () => {
		const harness = setup();

		const response = await harness.handler.handle(
			request("connection_status", {}),
			{ id: "other-extension" },
		);

		expectBounded(response);
		expect(response).toMatchObject({
			ok: false,
			error: { code: USER_CONTROL_ERROR_CODES.senderRejected },
		});
		expect(harness.connections.status).toBe(0);
	});

	it("rejects an unusable sender value", async () => {
		const harness = setup();

		const response = await harness.handler.handle(
			request("connection_status", {}),
			null,
		);

		expectBounded(response);
		expect(response).toMatchObject({
			ok: false,
			error: { code: USER_CONTROL_ERROR_CODES.senderRejected },
		});
	});
});

describe("UserControlDispatcher failure shapes", () => {
	it("answers a malformed request with a bounded invalid_request error", async () => {
		const harness = setup();

		const response = await harness.handler.handle(
			{ type: USER_CONTROL_MESSAGE_TYPE, operation: "connection_status" },
			popupSender,
		);

		expectBounded(response);
		expect(response).toMatchObject({
			requestId: "",
			ok: false,
			error: { code: USER_CONTROL_ERROR_CODES.invalidRequest },
		});
	});

	it("maps a controller failure to its structured code", async () => {
		const harness = setup();

		const response = await harness.handler.handle(
			request("set_rule_enabled", { ruleId: "rule-missing", enabled: true }),
			popupSender,
		);

		expectBounded(response);
		expect(response).toMatchObject({
			ok: false,
			error: { code: USER_CONTROL_ERROR_CODES.ruleNotFound },
		});
	});

	it("answers rule mutation failures with bounded structured codes", async () => {
		const harness = setup();

		const missing = await harness.handler.handle(
			request("delete_rule", { ruleId: "rule-missing" }),
			popupSender,
		);
		const invalidPattern = await harness.handler.handle(
			request(
				"upsert_rule",
				{
					name: "Broken",
					urlPattern: "[",
					patternType: "regex",
					css: "",
				},
				"request-2",
			),
			popupSender,
		);

		expectBounded(missing);
		expect(missing).toMatchObject({
			requestId: "request-1",
			ok: false,
			error: { code: USER_CONTROL_ERROR_CODES.ruleNotFound },
		});
		expectBounded(invalidPattern);
		expect(invalidPattern).toMatchObject({
			requestId: "request-2",
			ok: false,
			error: { code: USER_CONTROL_ERROR_CODES.invalidRequest },
		});
		expect(harness.storage.writes).toHaveLength(0);
	});

	it("answers revert failures with bounded structured codes", async () => {
		const offline = setup([], { revert: { connected: false } });
		const offlineResponse = await offline.handler.handle(
			request("revert_rule", { ruleId: "rule-a" }),
			popupSender,
		);
		expectBounded(offlineResponse);
		expect(offlineResponse).toMatchObject({
			ok: false,
			error: { code: USER_CONTROL_ERROR_CODES.bridgeUnavailable },
		});

		const leaderError = setup([], {
			revert: {
				rpcBody: {
					protocolVersion: 1,
					ok: false,
					error: { code: "revision_not_found", message: "No revision 2" },
				},
			},
		});
		const leaderResponse = await leaderError.handler.handle(
			request("revert_rule", { ruleId: "rule-a", version: 2 }),
			popupSender,
		);
		expectBounded(leaderResponse);
		expect(leaderResponse).toMatchObject({
			ok: false,
			error: {
				code: USER_CONTROL_ERROR_CODES.revisionNotFound,
				message: "No revision 2",
			},
		});
		expect(leaderError.storage.writes).toHaveLength(0);
	});

	it("maps an unexpected controller failure to internal_error", async () => {
		const target: UserControlMutationTarget = {
			async setOriginPaused(): Promise<SetOriginPausedResult> {
				throw new Error("boom");
			},
			async setRuleEnabled(): Promise<SetRuleEnabledResult> {
				throw "not an error";
			},
			async upsertRule(): Promise<UpsertRuleResult> {
				throw new Error("boom");
			},
			async deleteRule(): Promise<DeleteRuleResult> {
				throw new Error("boom");
			},
			async revertRule(): Promise<RevertRuleResult> {
				throw new Error("boom");
			},
		};
		const harness = setup([], { target });

		const originResponse = await harness.handler.handle(
			request("set_origin_paused", { origin: ORIGIN, paused: true }),
			popupSender,
		);
		const ruleResponse = await harness.handler.handle(
			request("set_rule_enabled", { ruleId: "rule-a", enabled: true }),
			popupSender,
		);

		expectBounded(originResponse);
		expect(originResponse).toMatchObject({
			ok: false,
			error: { code: USER_CONTROL_ERROR_CODES.internalError },
		});
		expectBounded(ruleResponse);
		expect(ruleResponse).toMatchObject({
			ok: false,
			error: {
				code: USER_CONTROL_ERROR_CODES.internalError,
				message: "The user-control request failed",
			},
		});
	});

	it("rejects an invalid operation result instead of returning it", async () => {
		const target: UserControlMutationTarget = {
			async setOriginPaused(): Promise<SetOriginPausedResult> {
				// A faulty collaborator that answers with another operation.
				return {
					operation: "set_rule_enabled",
					ruleId: "rule-a",
					enabled: true,
					changed: true,
				} as unknown as SetOriginPausedResult;
			},
			async setRuleEnabled(): Promise<SetRuleEnabledResult> {
				return {
					operation: "set_rule_enabled",
					ruleId: "rule-a",
					enabled: true,
					changed: true,
				};
			},
			async upsertRule(): Promise<UpsertRuleResult> {
				throw new Error("not used");
			},
			async deleteRule(): Promise<DeleteRuleResult> {
				throw new Error("not used");
			},
			async revertRule(): Promise<RevertRuleResult> {
				throw new Error("not used");
			},
		};
		const harness = setup([], { target });

		const response = await harness.handler.handle(
			request("set_origin_paused", { origin: ORIGIN, paused: true }),
			popupSender,
		);

		expectBounded(response);
		expect(response).toMatchObject({
			ok: false,
			error: { code: USER_CONTROL_ERROR_CODES.invalidResponse },
		});
	});

	it("keeps every returned error message bounded", async () => {
		const target: UserControlMutationTarget = {
			async setOriginPaused(): Promise<SetOriginPausedResult> {
				throw new Error("x".repeat(2_000));
			},
			async setRuleEnabled(): Promise<SetRuleEnabledResult> {
				throw new Error("x".repeat(2_000));
			},
			async upsertRule(): Promise<UpsertRuleResult> {
				throw new Error("x".repeat(2_000));
			},
			async deleteRule(): Promise<DeleteRuleResult> {
				throw new Error("x".repeat(2_000));
			},
			async revertRule(): Promise<RevertRuleResult> {
				throw new Error("x".repeat(2_000));
			},
		};
		const harness = setup([], { target });

		const response = await harness.handler.handle(
			request("set_origin_paused", { origin: ORIGIN, paused: true }),
			popupSender,
		);

		expectBounded(response);
		expect(response.ok).toBe(false);
		if (!response.ok) {
			expect(response.error.message.length).toBeLessThanOrEqual(500);
		}
	});

	it("accepts every valid operation through the dispatcher", async () => {
		const harness = setup();
		const requests: unknown[] = [
			request("connection_status", {}, "request-a"),
			request("reconnect", {}, "request-b"),
			request(
				"set_origin_paused",
				{ origin: "https://a.test", paused: true },
				"request-c",
			),
			request(
				"set_rule_enabled",
				{ ruleId: "rule-a", enabled: true },
				"request-d",
			),
			request(
				"upsert_rule",
				{
					id: "rule-a",
					name: "Fixture rule",
					urlPattern: "https://example.test/*",
					css: "body { color: red; }",
				},
				"request-e",
			),
			request("delete_rule", { ruleId: "rule-a" }, "request-f"),
			request("revert_rule", { ruleId: "rule-a", version: 2 }, "request-g"),
		];

		for (const raw of requests) {
			const parsed = parseUserControlRequest(raw);
			expect(parsed.ok).toBe(true);
			const response = await harness.handler.handle(raw, popupSender);
			expectBounded(response);
			expect(response.ok).toBe(true);
		}
	});
});
