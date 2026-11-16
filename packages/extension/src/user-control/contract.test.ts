import { describe, expect, it } from "vitest";
import {
	HttpOriginSchema,
	isHttpOrigin,
	isUserControlMessage,
	parseUserControlRequest,
	recoverUserControlRequestId,
	SetOriginPausedResultSchema,
	USER_CONTROL_ERROR_CODES,
	USER_CONTROL_MESSAGE_TYPE,
	USER_CONTROL_RESPONSE_TYPE,
	UserControlRequestSchema,
	UserControlResponseSchema,
} from "./contract";

function request(
	operation: string,
	params: unknown,
	overrides: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		type: USER_CONTROL_MESSAGE_TYPE,
		requestId: "request-1",
		operation,
		params,
		...overrides,
	};
}

function parseError(raw: unknown): string {
	const parsed = parseUserControlRequest(raw);
	expect(parsed.ok).toBe(false);
	return parsed.ok ? "" : parsed.error.code;
}

describe("parseUserControlRequest acceptance", () => {
	it("accepts a connection-status query", () => {
		const parsed = parseUserControlRequest(request("connection_status", {}));
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) {
			return;
		}
		expect(parsed.request.operation).toBe("connection_status");
		expect(parsed.request.requestId).toBe("request-1");
	});

	it("accepts an immediate reconnect request", () => {
		const parsed = parseUserControlRequest(request("reconnect", {}));
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) {
			return;
		}
		expect(parsed.request.operation).toBe("reconnect");
	});

	it("accepts origin pause and resume requests", () => {
		const paused = parseUserControlRequest(
			request("set_origin_paused", {
				origin: "https://example.test",
				paused: true,
			}),
		);
		expect(paused.ok).toBe(true);
		if (paused.ok && paused.request.operation === "set_origin_paused") {
			expect(paused.request.params).toEqual({
				origin: "https://example.test",
				paused: true,
			});
		}

		const resumed = parseUserControlRequest(
			request("set_origin_paused", {
				origin: "http://localhost:3000",
				paused: false,
			}),
		);
		expect(resumed.ok).toBe(true);
	});

	it("accepts a rule enablement request", () => {
		const parsed = parseUserControlRequest(
			request("set_rule_enabled", { ruleId: "rule-a", enabled: false }),
		);
		expect(parsed.ok).toBe(true);
		if (parsed.ok && parsed.request.operation === "set_rule_enabled") {
			expect(parsed.request.params).toEqual({
				ruleId: "rule-a",
				enabled: false,
			});
		}
	});

	it("accepts create and update rule requests", () => {
		const created = parseUserControlRequest(
			request("upsert_rule", {
				name: "Fixture",
				urlPattern: "https://example.test/*",
				css: "body { color: red; }",
			}),
		);
		expect(created.ok).toBe(true);
		if (created.ok && created.request.operation === "upsert_rule") {
			expect(created.request.params).toEqual({
				name: "Fixture",
				urlPattern: "https://example.test/*",
				css: "body { color: red; }",
			});
		}

		const updated = parseUserControlRequest(
			request("upsert_rule", {
				id: "rule-a",
				name: "Fixture",
				urlPattern: "^https://example\\.test/",
				patternType: "regex",
				css: "",
				enabled: false,
				priority: 5,
			}),
		);
		expect(updated.ok).toBe(true);
		if (updated.ok && updated.request.operation === "upsert_rule") {
			expect(updated.request.params).toEqual({
				id: "rule-a",
				name: "Fixture",
				urlPattern: "^https://example\\.test/",
				patternType: "regex",
				css: "",
				enabled: false,
				priority: 5,
			});
		}
	});

	it("accepts a rule delete request", () => {
		const parsed = parseUserControlRequest(
			request("delete_rule", { ruleId: "rule-a" }),
		);
		expect(parsed.ok).toBe(true);
		if (parsed.ok && parsed.request.operation === "delete_rule") {
			expect(parsed.request.params).toEqual({ ruleId: "rule-a" });
		}
	});

	it("accepts a rule revert request", () => {
		const withoutVersion = parseUserControlRequest(
			request("revert_rule", { ruleId: "rule-a" }),
		);
		expect(withoutVersion.ok).toBe(true);
		if (
			withoutVersion.ok &&
			withoutVersion.request.operation === "revert_rule"
		) {
			expect(withoutVersion.request.params).toEqual({ ruleId: "rule-a" });
		}

		const withVersion = parseUserControlRequest(
			request("revert_rule", { ruleId: "rule-a", version: 2 }),
		);
		expect(withVersion.ok).toBe(true);
		if (withVersion.ok && withVersion.request.operation === "revert_rule") {
			expect(withVersion.request.params).toEqual({
				ruleId: "rule-a",
				version: 2,
			});
		}
	});

	it("agrees with the exported request union for a valid request", () => {
		const raw = request("set_origin_paused", {
			origin: "https://example.test",
			paused: true,
		});
		expect(UserControlRequestSchema.safeParse(raw).success).toBe(true);
		expect(parseUserControlRequest(raw).ok).toBe(true);
		expect(
			UserControlRequestSchema.safeParse(request("unknown", {})).success,
		).toBe(false);
	});
});

describe("parseUserControlRequest rejection", () => {
	it("rejects malformed envelopes", () => {
		const malformed: unknown[] = [
			null,
			"connection_status",
			[],
			{},
			request("connection_status", {}, { type: "other" }),
			request("connection_status", {}, { requestId: "" }),
			request("connection_status", {}, { requestId: "x".repeat(129) }),
			request("connection_status", {}, { extra: true }),
		];
		for (const raw of malformed) {
			expect(parseError(raw)).toBe(USER_CONTROL_ERROR_CODES.invalidRequest);
		}
	});

	it("rejects malformed parameters", () => {
		expect(parseError(request("connection_status", { unexpected: true }))).toBe(
			USER_CONTROL_ERROR_CODES.invalidRequest,
		);
		expect(parseError(request("reconnect", undefined))).toBe(
			USER_CONTROL_ERROR_CODES.invalidRequest,
		);
		expect(
			parseError(
				request("set_origin_paused", {
					origin: "https://example.test",
					paused: "yes",
				}),
			),
		).toBe(USER_CONTROL_ERROR_CODES.invalidRequest);
		expect(
			parseError(request("set_rule_enabled", { ruleId: "rule-a", enabled: 1 })),
		).toBe(USER_CONTROL_ERROR_CODES.invalidRequest);
	});

	it("rejects unknown operations distinctly", () => {
		expect(parseError(request("pause_everything", {}))).toBe(
			USER_CONTROL_ERROR_CODES.unsupportedOperation,
		);
	});

	it("rejects malformed rule create and delete parameters", () => {
		const invalidUpserts: unknown[] = [
			{ urlPattern: "https://example.test/*", css: "" },
			{ name: "Fixture", urlPattern: "", css: "" },
			{ name: "Fixture", urlPattern: "https://example.test/*", css: 7 },
			{
				name: "Fixture",
				urlPattern: "https://example.test/*",
				css: "",
				patternType: "wildcard",
			},
			{
				name: "Fixture",
				urlPattern: "https://example.test/*",
				css: "",
				unexpected: true,
			},
		];
		for (const params of invalidUpserts) {
			expect(parseError(request("upsert_rule", params))).toBe(
				USER_CONTROL_ERROR_CODES.invalidRequest,
			);
		}

		expect(parseError(request("delete_rule", {}))).toBe(
			USER_CONTROL_ERROR_CODES.invalidRuleId,
		);
		expect(parseError(request("delete_rule", { ruleId: "" }))).toBe(
			USER_CONTROL_ERROR_CODES.invalidRuleId,
		);
		expect(
			parseError(request("delete_rule", { ruleId: "rule-a", extra: true })),
		).toBe(USER_CONTROL_ERROR_CODES.invalidRequest);
	});

	it("rejects malformed revert parameters", () => {
		expect(parseError(request("revert_rule", {}))).toBe(
			USER_CONTROL_ERROR_CODES.invalidRuleId,
		);
		expect(parseError(request("revert_rule", { ruleId: "" }))).toBe(
			USER_CONTROL_ERROR_CODES.invalidRuleId,
		);
		const invalidVersions: unknown[] = [0, -1, 1.5, "2", null];
		for (const version of invalidVersions) {
			expect(
				parseError(request("revert_rule", { ruleId: "rule-a", version })),
			).toBe(USER_CONTROL_ERROR_CODES.invalidRequest);
		}
		expect(
			parseError(request("revert_rule", { ruleId: "rule-a", force: true })),
		).toBe(USER_CONTROL_ERROR_CODES.invalidRequest);
	});

	it("rejects invalid rule IDs on upsert distinctly", () => {
		const invalid: unknown[] = ["", 7, "x".repeat(513)];
		for (const id of invalid) {
			expect(
				parseError(
					request("upsert_rule", {
						id,
						name: "Fixture",
						urlPattern: "https://example.test/*",
						css: "",
					}),
				),
			).toBe(USER_CONTROL_ERROR_CODES.invalidRuleId);
		}
	});

	it("rejects unsupported origins distinctly", () => {
		const origins = [
			"",
			"https://example.test/",
			"https://example.test/path",
			"https://example.test:443",
			"ftp://example.test",
			"chrome-extension://abcdef",
			"file:///tmp/page.html",
			"not a url",
			"   ",
		];
		for (const origin of origins) {
			expect(
				parseError(request("set_origin_paused", { origin, paused: true })),
			).toBe(USER_CONTROL_ERROR_CODES.unsupportedOrigin);
		}
	});

	it("rejects missing and invalid rule IDs distinctly", () => {
		const invalid: unknown[] = ["", 7, null, "x".repeat(513)];
		for (const ruleId of invalid) {
			expect(
				parseError(request("set_rule_enabled", { ruleId, enabled: true })),
			).toBe(USER_CONTROL_ERROR_CODES.invalidRuleId);
		}
	});

	it("recovers a useful request ID or reports an unusable one", () => {
		expect(recoverUserControlRequestId({ requestId: "request-9" })).toBe(
			"request-9",
		);
		expect(recoverUserControlRequestId({ requestId: 9 })).toBe("");
		expect(recoverUserControlRequestId(null)).toBe("");
	});
});

describe("HTTP origin validation", () => {
	it("accepts canonical HTTP(S) origins only", () => {
		expect(isHttpOrigin("https://example.test")).toBe(true);
		expect(isHttpOrigin("http://localhost:3000")).toBe(true);
		expect(isHttpOrigin("http://127.0.0.1:8080")).toBe(true);
		expect(HttpOriginSchema.safeParse("https://sub.example.test").success).toBe(
			true,
		);

		expect(isHttpOrigin("https://example.test/")).toBe(false);
		expect(HttpOriginSchema.safeParse("wss://example.test").success).toBe(
			false,
		);
	});
});

describe("user-control response validation", () => {
	it("accepts bounded successes and failures", () => {
		expect(
			UserControlResponseSchema.safeParse({
				type: USER_CONTROL_RESPONSE_TYPE,
				requestId: "request-1",
				ok: true,
				result: { operation: "connection_status", connected: true },
			}).success,
		).toBe(true);

		expect(
			UserControlResponseSchema.safeParse({
				type: USER_CONTROL_RESPONSE_TYPE,
				requestId: "request-1",
				ok: false,
				error: {
					code: USER_CONTROL_ERROR_CODES.senderRejected,
					message: "The origin does not match the sender tab",
				},
			}).success,
		).toBe(true);

		// An unrecoverable request ID is reported with an empty correlation.
		expect(
			UserControlResponseSchema.safeParse({
				type: USER_CONTROL_RESPONSE_TYPE,
				requestId: "",
				ok: false,
				error: {
					code: USER_CONTROL_ERROR_CODES.invalidRequest,
					message: "The user-control request is not valid",
				},
			}).success,
		).toBe(true);
	});

	it("rejects invalid response shapes", () => {
		const invalid: unknown[] = [
			null,
			{
				type: "other",
				requestId: "r",
				ok: true,
				result: { operation: "reconnect", connected: false },
			},
			{
				type: USER_CONTROL_RESPONSE_TYPE,
				requestId: "r",
				ok: true,
				result: { operation: "unknown", connected: false },
			},
			{
				type: USER_CONTROL_RESPONSE_TYPE,
				requestId: "r",
				ok: true,
				error: { code: "x", message: "y" },
			},
			{
				type: USER_CONTROL_RESPONSE_TYPE,
				requestId: "r",
				ok: false,
			},
			{
				type: USER_CONTROL_RESPONSE_TYPE,
				requestId: "r",
				ok: false,
				error: { code: "", message: "y" },
			},
			{
				type: USER_CONTROL_RESPONSE_TYPE,
				requestId: "r",
				ok: false,
				error: { code: "invalid_request", message: "x".repeat(501) },
			},
		];
		for (const raw of invalid) {
			expect(UserControlResponseSchema.safeParse(raw).success).toBe(false);
		}
	});

	it("rejects a result whose operation does not match its payload", () => {
		expect(
			SetOriginPausedResultSchema.safeParse({
				operation: "set_origin_paused",
				origin: "https://example.test/path",
				paused: true,
				changed: true,
			}).success,
		).toBe(false);
	});

	it("accepts rule mutation results carrying a complete record", () => {
		const rule = {
			id: "rule-a",
			name: "Fixture",
			urlPattern: "https://example.test/*",
			patternType: "glob",
			css: "body { color: red; }",
			enabled: true,
			version: 2,
			updatedAt: 1_700_000_000_000,
			revisions: [{ version: 2, createdAt: 1_700_000_000_000 }],
		};

		expect(
			UserControlResponseSchema.safeParse({
				type: USER_CONTROL_RESPONSE_TYPE,
				requestId: "request-1",
				ok: true,
				result: { operation: "upsert_rule", rule },
			}).success,
		).toBe(true);
		expect(
			UserControlResponseSchema.safeParse({
				type: USER_CONTROL_RESPONSE_TYPE,
				requestId: "request-1",
				ok: true,
				result: {
					operation: "delete_rule",
					rule: {
						...rule,
						deletedAt: 1_700_000_000_001,
					},
				},
			}).success,
		).toBe(true);

		// A mutation result without its record is not a public result.
		expect(
			UserControlResponseSchema.safeParse({
				type: USER_CONTROL_RESPONSE_TYPE,
				requestId: "request-1",
				ok: true,
				result: { operation: "delete_rule", ruleId: "rule-a" },
			}).success,
		).toBe(false);

		// A revert result reports the accepted target only.
		expect(
			UserControlResponseSchema.safeParse({
				type: USER_CONTROL_RESPONSE_TYPE,
				requestId: "request-1",
				ok: true,
				result: { operation: "revert_rule", ruleId: "rule-a" },
			}).success,
		).toBe(true);
		expect(
			UserControlResponseSchema.safeParse({
				type: USER_CONTROL_RESPONSE_TYPE,
				requestId: "request-1",
				ok: true,
				result: { operation: "revert_rule" },
			}).success,
		).toBe(false);
	});

	it("claims only its own message type", () => {
		expect(isUserControlMessage(request("reconnect", {}))).toBe(true);
		expect(
			isUserControlMessage({ type: "redesign-anything:content-request" }),
		).toBe(false);
		expect(isUserControlMessage(null)).toBe(false);
		expect(isUserControlMessage("text")).toBe(false);
	});
});
