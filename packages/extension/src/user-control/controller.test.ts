import type { StyleRule } from "@redesign-anything/shared";
import { describe, expect, it } from "vitest";
import type { SyncFlushResult } from "../background/sync-controller";
import { type UserControlClock, UserControlController } from "./controller";
import { USER_CONTROL_ERROR_CODES } from "./errors";
import type { RpcFetch, RpcFetchResponse } from "./rpc";
import type { UserControlStorage } from "./storage";
import { FakeUserControlStorage } from "./test/fakes";

const BASE_TIME = 1_700_000_000_000;
const PAUSED_ORIGIN = "https://paused.example";

function makeRule(overrides: Partial<StyleRule> = {}): StyleRule {
	return {
		id: "rule-a",
		name: "Fixture rule",
		urlPattern: "https://example.test/*",
		patternType: "glob",
		css: "body { color: red; }",
		enabled: true,
		version: 3,
		updatedAt: BASE_TIME,
		revisions: [
			{ version: 1, createdAt: BASE_TIME - 2_000 },
			{ version: 2, createdAt: BASE_TIME - 1_000, summary: "Second" },
			{ version: 3, createdAt: BASE_TIME },
		],
		...overrides,
	};
}

function fixedClock(now: number): UserControlClock {
	return { now: () => now };
}

interface Harness {
	storage: FakeUserControlStorage;
	controller: UserControlController;
}

function setup(
	rules: StyleRule[],
	pausedOrigins: string[] = [],
	now = BASE_TIME + 10_000,
	createRuleId?: () => string,
): Harness {
	const storage = new FakeUserControlStorage({ rules, pausedOrigins });
	const controller = new UserControlController({
		storage,
		clock: fixedClock(now),
		...(createRuleId === undefined ? {} : { createRuleId }),
	});
	return { storage, controller };
}

async function errorCode(promise: Promise<unknown>): Promise<unknown> {
	try {
		await promise;
	} catch (error) {
		return (error as { code?: unknown }).code;
	}
	return "no error";
}

/** Let every queued microtask of the controller run. */
async function settle(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("UserControlController origin pause", () => {
	it("adds one exact origin and preserves every other entry", async () => {
		const { storage, controller } = setup(
			[],
			[PAUSED_ORIGIN, "https://b.test"],
		);

		const result = await controller.setOriginPaused("https://a.test", true);

		expect(result).toEqual({
			operation: "set_origin_paused",
			origin: "https://a.test",
			paused: true,
			changed: true,
		});
		expect(storage.state.pausedOrigins).toEqual([
			PAUSED_ORIGIN,
			"https://b.test",
			"https://a.test",
		]);
		expect(storage.writes).toEqual([{ key: "pausedOrigins" }]);
	});

	it("removes only the exact origin", async () => {
		const { storage, controller } = setup(
			[],
			[PAUSED_ORIGIN, "https://paused.example:8443", "https://b.test"],
		);

		const result = await controller.setOriginPaused(PAUSED_ORIGIN, false);

		expect(result.changed).toBe(true);
		expect(storage.state.pausedOrigins).toEqual([
			"https://paused.example:8443",
			"https://b.test",
		]);
	});

	it("never duplicates an origin already in the list", async () => {
		const { storage, controller } = setup([], [PAUSED_ORIGIN]);

		const result = await controller.setOriginPaused(PAUSED_ORIGIN, true);

		expect(result.changed).toBe(false);
		expect(storage.writes).toHaveLength(0);
		expect(storage.state.pausedOrigins).toEqual([PAUSED_ORIGIN]);
	});

	it("treats removing an absent origin as a no-op", async () => {
		const { storage, controller } = setup([], [PAUSED_ORIGIN]);

		const result = await controller.setOriginPaused("https://a.test", false);

		expect(result.changed).toBe(false);
		expect(storage.writes).toHaveLength(0);
	});

	it("rejects an origin that is not an exact HTTP(S) origin", async () => {
		const { storage, controller } = setup([]);

		expect(
			await errorCode(controller.setOriginPaused("https://a.test/path", true)),
		).toBe(USER_CONTROL_ERROR_CODES.unsupportedOrigin);
		expect(storage.writes).toHaveLength(0);
	});
});

describe("UserControlController rule enablement", () => {
	it("changes only the selected record and keeps revision history", async () => {
		const untouched = makeRule({
			id: "rule-b",
			name: "Other",
			css: "body { color: blue; }",
			enabled: false,
			priority: 5,
			version: 2,
			updatedAt: BASE_TIME - 50,
			revisions: [{ version: 1, createdAt: BASE_TIME - 50 }],
		});
		const selected = makeRule();
		const { storage, controller } = setup([selected, untouched]);

		const result = await controller.setRuleEnabled("rule-a", false);

		expect(result).toEqual({
			operation: "set_rule_enabled",
			ruleId: "rule-a",
			enabled: false,
			changed: true,
		});

		const [stored, preserved] = storage.state.rules;
		expect(preserved).toEqual(untouched);
		expect(stored).toEqual({
			...selected,
			enabled: false,
			version: selected.version + 1,
			updatedAt: BASE_TIME + 10_000,
		});
		expect(stored?.revisions).toEqual(selected.revisions);
		expect(stored?.css).toBe(selected.css);
		expect(storage.writes).toEqual([{ key: "rules" }]);
	});

	it("keeps other rules from a later external change", async () => {
		const first = makeRule();
		const second = makeRule({ id: "rule-b", urlPattern: "https://b.test/*" });
		const { storage, controller } = setup([first, second]);

		// A second actor commits a third rule after the first queued action.
		storage.afterWrite = () => {
			storage.afterWrite = null;
			storage.state = {
				...storage.state,
				rules: [...storage.state.rules, makeRule({ id: "rule-c" })],
			};
		};

		const toggledFirst = controller.setRuleEnabled("rule-a", false);
		const toggledSecond = controller.setRuleEnabled("rule-b", false);
		await Promise.all([toggledFirst, toggledSecond]);

		// The second action re-read latest state instead of acting on a stale
		// snapshot, so the externally added record survives.
		expect(storage.state.rules.map((rule) => rule.id)).toEqual([
			"rule-a",
			"rule-b",
			"rule-c",
		]);
	});

	it("treats an already requested value as a successful no-op", async () => {
		const { storage, controller } = setup([makeRule({ enabled: false })]);

		const result = await controller.setRuleEnabled("rule-a", false);

		expect(result.changed).toBe(false);
		expect(storage.writes).toHaveLength(0);
		expect(storage.state.rules[0]?.version).toBe(3);
	});

	it("advances updatedAt strictly beyond the previous value", async () => {
		const previous = makeRule({ updatedAt: BASE_TIME });
		const { storage, controller } = setup([previous], [], BASE_TIME - 5_000);

		await controller.setRuleEnabled("rule-a", false);

		expect(storage.state.rules[0]?.updatedAt).toBe(BASE_TIME + 1);
	});

	it("rejects a missing rule without writing", async () => {
		const { storage, controller } = setup([makeRule()]);

		expect(await errorCode(controller.setRuleEnabled("rule-x", false))).toBe(
			USER_CONTROL_ERROR_CODES.ruleNotFound,
		);
		expect(storage.writes).toHaveLength(0);
	});

	it("rejects a deleted rule without writing", async () => {
		const tombstone = makeRule({
			enabled: false,
			css: "",
			deletedAt: BASE_TIME + 1,
		});
		const { storage, controller } = setup([tombstone]);

		expect(await errorCode(controller.setRuleEnabled("rule-a", true))).toBe(
			USER_CONTROL_ERROR_CODES.ruleDeleted,
		);
		expect(storage.writes).toHaveLength(0);
	});

	it("rejects an invalid rule ID without reading or writing", async () => {
		const { storage, controller } = setup([makeRule()]);

		expect(await errorCode(controller.setRuleEnabled("", true))).toBe(
			USER_CONTROL_ERROR_CODES.invalidRuleId,
		);
		expect(storage.writes).toHaveLength(0);
	});
});

describe("UserControlController upsert", () => {
	it("creates a rule with the server defaults", async () => {
		const { storage, controller } = setup([], [], BASE_TIME, () => "rule-new");

		const result = await controller.upsertRule({
			name: "New rule",
			urlPattern: "https://example.test/*",
			css: "body { color: red; }",
		});

		const created = storage.state.rules[0];
		expect(result).toEqual({ operation: "upsert_rule", rule: created });
		expect(created).toEqual({
			id: "rule-new",
			name: "New rule",
			urlPattern: "https://example.test/*",
			patternType: "urlpattern",
			css: "body { color: red; }",
			enabled: true,
			version: 1,
			updatedAt: BASE_TIME,
			revisions: [{ version: 1, createdAt: BASE_TIME }],
		});
		expect(storage.writes).toEqual([{ key: "rules" }]);
	});

	it("keeps supplied creation fields and an unknown supplied ID", async () => {
		const { storage, controller } = setup([], [], BASE_TIME, () => "unused");

		const result = await controller.upsertRule({
			id: "caller-id",
			name: "New rule",
			urlPattern: "^https://example\\.test/",
			patternType: "regex",
			css: "body {\r\n\tcolor: red;\r\n}",
			enabled: false,
			priority: 7,
		});

		expect(result.rule).toMatchObject({
			id: "caller-id",
			patternType: "regex",
			css: "body {\n\tcolor: red;\n}",
			enabled: false,
			priority: 7,
			version: 1,
		});
		expect(storage.state.rules).toEqual([result.rule]);
	});

	it("updates metadata without a revision when CSS is unchanged", async () => {
		const previous = makeRule({ priority: 3, enabled: true });
		const { storage, controller } = setup([previous]);

		const result = await controller.upsertRule({
			id: "rule-a",
			name: "Renamed",
			urlPattern: "https://renamed.test/*",
			css: previous.css,
			priority: 3,
		});

		const stored = storage.state.rules[0];
		expect(stored).toEqual({
			...previous,
			name: "Renamed",
			urlPattern: "https://renamed.test/*",
			version: previous.version + 1,
			updatedAt: BASE_TIME + 10_000,
		});
		expect(stored?.revisions).toEqual(previous.revisions);
		expect(result.rule).toEqual(stored);
	});

	it("adds exactly one Updated CSS revision when CSS changes", async () => {
		const previous = makeRule();
		const { storage, controller } = setup([previous]);

		await controller.upsertRule({
			id: "rule-a",
			name: previous.name,
			urlPattern: previous.urlPattern,
			patternType: previous.patternType,
			css: "body { color: blue; }",
		});

		const stored = storage.state.rules[0];
		expect(stored?.version).toBe(previous.version + 1);
		expect(stored?.updatedAt).toBe(BASE_TIME + 10_000);
		expect(stored?.revisions).toEqual([
			...previous.revisions,
			{
				version: previous.version + 1,
				createdAt: BASE_TIME + 10_000,
				summary: "Updated CSS",
			},
		]);
		expect(stored?.css).toBe("body { color: blue; }");
	});

	it("does not treat normalized-identical CSS as a change", async () => {
		const previous = makeRule({ css: "body {\n\tcolor: red;\n}" });
		const { storage, controller } = setup([previous]);

		await controller.upsertRule({
			id: "rule-a",
			name: previous.name,
			urlPattern: previous.urlPattern,
			css: "body {\r\n\tcolor: red;\r\n}",
		});

		expect(storage.state.rules[0]?.revisions).toEqual(previous.revisions);
	});

	it("preserves omitted fields on update", async () => {
		const previous = makeRule({
			patternType: "glob",
			enabled: false,
			priority: 4,
		});
		const { storage, controller } = setup([previous]);

		await controller.upsertRule({
			id: "rule-a",
			name: "Renamed",
			urlPattern: previous.urlPattern,
			css: previous.css,
		});

		expect(storage.state.rules[0]).toMatchObject({
			patternType: "glob",
			enabled: false,
			priority: 4,
		});
	});

	it("trims revision history to the newest twenty entries", async () => {
		const revisions = Array.from({ length: 20 }, (_, index) => ({
			version: index + 1,
			createdAt: BASE_TIME - 10_000 + index,
		}));
		const previous = makeRule({ version: 20, revisions });
		const { storage, controller } = setup([previous]);

		await controller.upsertRule({
			id: "rule-a",
			name: previous.name,
			urlPattern: previous.urlPattern,
			css: "body { color: blue; }",
		});

		const stored = storage.state.rules[0];
		expect(stored?.revisions).toHaveLength(20);
		expect(stored?.revisions[0]?.version).toBe(2);
		expect(stored?.revisions.at(-1)).toEqual({
			version: 21,
			createdAt: BASE_TIME + 10_000,
			summary: "Updated CSS",
		});
	});

	it("rejects a tombstoned ID without writing", async () => {
		const tombstone = makeRule({ deletedAt: BASE_TIME + 1 });
		const { storage, controller } = setup([tombstone]);

		expect(
			await errorCode(
				controller.upsertRule({
					id: "rule-a",
					name: tombstone.name,
					urlPattern: tombstone.urlPattern,
					css: tombstone.css,
				}),
			),
		).toBe(USER_CONTROL_ERROR_CODES.ruleDeleted);
		expect(storage.writes).toHaveLength(0);
		expect(storage.state.rules).toEqual([tombstone]);
	});

	it("rejects an invalid pattern without writing", async () => {
		const { storage, controller } = setup([
			makeRule({
				patternType: "regex",
				urlPattern: "^https://example\\.test/",
			}),
		]);

		expect(
			await errorCode(
				controller.upsertRule({
					name: "Broken",
					urlPattern: "https://example.test/[",
					patternType: "regex",
					css: "",
				}),
			),
		).toBe(USER_CONTROL_ERROR_CODES.invalidRequest);
		expect(
			await errorCode(
				controller.upsertRule({
					name: "Broken",
					urlPattern: "https://example.test/:id(",
					patternType: "urlpattern",
					css: "",
				}),
			),
		).toBe(USER_CONTROL_ERROR_CODES.invalidRequest);
		// An update that omits the type is validated against the stored type.
		expect(
			await errorCode(
				controller.upsertRule({
					id: "rule-a",
					name: "Broken",
					urlPattern: "(",
					css: "body { color: blue; }",
				}),
			),
		).toBe(USER_CONTROL_ERROR_CODES.invalidRequest);

		expect(storage.writes).toHaveLength(0);
		expect(storage.state.rules[0]?.css).toBe("body { color: red; }");
	});

	it("accepts valid patterns for every pattern type", async () => {
		const { controller } = setup([], [], BASE_TIME, () => "rule-new");
		const patterns = [
			["exact", "https://example.test/page"],
			["prefix", "https://example.test/"],
			["glob", "https://*.test/*"],
			["regex", "^https://example\\.test/"],
			["urlpattern", "https://example.test/:path*"],
		] as const;

		for (const [patternType, urlPattern] of patterns) {
			await expect(
				controller.upsertRule({
					name: patternType,
					urlPattern,
					patternType,
					css: "",
				}),
			).resolves.toMatchObject({ rule: { patternType } });
		}
	});

	it("commits to the latest record after an external update", async () => {
		const first = makeRule();
		const { storage, controller } = setup([first]);

		// Another replica commits a newer record after the first queued action
		// wrote, but before the second action reads.
		storage.afterWrite = () => {
			storage.afterWrite = null;
			const [current] = storage.state.rules;
			storage.state = {
				...storage.state,
				rules: [
					{
						...(current as StyleRule),
						name: "External",
						version: 9,
						updatedAt: BASE_TIME + 500,
					},
					makeRule({ id: "rule-external", name: "Externally added" }),
				],
			};
		};

		const created = controller.upsertRule({
			name: "First",
			urlPattern: "https://first.test/*",
			css: "",
		});
		const updated = controller.upsertRule({
			id: "rule-a",
			name: "Second",
			urlPattern: first.urlPattern,
			css: first.css,
		});
		await Promise.all([created, updated]);

		expect(storage.state.rules).toHaveLength(2);
		expect(storage.state.rules[0]).toMatchObject({
			id: "rule-a",
			name: "Second",
			version: 10,
			updatedAt: BASE_TIME + 10_000,
		});
	});
});

describe("UserControlController delete", () => {
	it("stores a tombstone and keeps every unrelated record", async () => {
		const selected = makeRule();
		const untouched = makeRule({ id: "rule-b", name: "Other" });
		const { storage, controller } = setup([selected, untouched]);

		const result = await controller.deleteRule("rule-a");

		const tombstone = {
			...selected,
			version: selected.version + 1,
			updatedAt: BASE_TIME + 10_000,
			deletedAt: BASE_TIME + 10_000,
		};
		expect(result).toEqual({ operation: "delete_rule", rule: tombstone });
		expect(storage.state.rules).toEqual([tombstone, untouched]);
		expect(storage.writes).toEqual([{ key: "rules" }]);
	});

	it("returns the existing tombstone without a second write", async () => {
		const tombstone = makeRule({
			version: 4,
			updatedAt: BASE_TIME + 1,
			deletedAt: BASE_TIME + 1,
		});
		const { storage, controller } = setup([tombstone]);

		const result = await controller.deleteRule("rule-a");

		expect(result).toEqual({ operation: "delete_rule", rule: tombstone });
		expect(storage.writes).toHaveLength(0);
		expect(storage.state.rules).toEqual([tombstone]);
	});

	it("rejects a missing rule without writing", async () => {
		const { storage, controller } = setup([makeRule()]);

		expect(await errorCode(controller.deleteRule("rule-x"))).toBe(
			USER_CONTROL_ERROR_CODES.ruleNotFound,
		);
		expect(storage.writes).toHaveLength(0);
	});

	it("rejects an invalid rule ID without reading or writing", async () => {
		const { storage, controller } = setup([makeRule()]);

		expect(await errorCode(controller.deleteRule(""))).toBe(
			USER_CONTROL_ERROR_CODES.invalidRuleId,
		);
		expect(storage.writes).toHaveLength(0);
	});

	it("advances updatedAt strictly beyond the previous value", async () => {
		const previous = makeRule({ updatedAt: BASE_TIME + 20_000 });
		const { storage, controller } = setup([previous], [], BASE_TIME);

		await controller.deleteRule("rule-a");

		const stored = storage.state.rules[0];
		expect(stored?.updatedAt).toBe(BASE_TIME + 20_001);
		expect(stored?.deletedAt).toBe(BASE_TIME + 20_001);
	});
});

describe("UserControlController failures and recovery", () => {
	it("leaves prior state intact when a write fails", async () => {
		const rule = makeRule();
		const { storage, controller } = setup([rule]);
		storage.failNextWrite = "rules";

		expect(await errorCode(controller.setRuleEnabled("rule-a", false))).toBe(
			USER_CONTROL_ERROR_CODES.storageFailed,
		);
		expect(storage.state.rules).toEqual([rule]);
		expect(storage.writes).toHaveLength(0);
	});

	it("runs later queued actions after a failed one", async () => {
		const rule = makeRule();
		const other = makeRule({ id: "rule-b" });
		const { storage, controller } = setup([rule, other]);
		storage.failNextWrite = "rules";

		const failed = controller.setRuleEnabled("rule-a", false);
		const recovered = controller.setRuleEnabled("rule-b", false);

		expect(await errorCode(failed)).toBe(
			USER_CONTROL_ERROR_CODES.storageFailed,
		);
		await expect(recovered).resolves.toMatchObject({ changed: true });
		expect(storage.state.rules[0]?.enabled).toBe(true);
		expect(storage.state.rules[1]?.enabled).toBe(false);
		expect(storage.writes).toEqual([{ key: "rules" }]);
	});

	it("reports a failed pause write without changing the list", async () => {
		const { storage, controller } = setup([], [PAUSED_ORIGIN]);
		storage.failNextWrite = "pausedOrigins";

		expect(
			await errorCode(controller.setOriginPaused("https://a.test", true)),
		).toBe(USER_CONTROL_ERROR_CODES.storageFailed);
		expect(storage.state.pausedOrigins).toEqual([PAUSED_ORIGIN]);

		const recovered = await controller.setOriginPaused("https://a.test", true);
		expect(recovered.changed).toBe(true);
		expect(storage.state.pausedOrigins).toEqual([
			PAUSED_ORIGIN,
			"https://a.test",
		]);
	});

	it("commits locally with no connection dependency", async () => {
		// The controller has no transport collaborator: the only way to observe
		// its result is extension storage, exactly as when the extension is
		// offline and the leader never sees the change until reconnection.
		const { storage, controller } = setup([makeRule({ enabled: false })]);

		const result = await controller.setRuleEnabled("rule-a", true);

		expect(result.changed).toBe(true);
		expect(storage.state.rules[0]?.enabled).toBe(true);
		expect(storage.writes).toEqual([{ key: "rules" }]);
	});
});

describe("UserControlController revert", () => {
	interface RpcCall {
		url: string;
		init: { method: "POST"; headers: Record<string, string>; body: string };
	}

	interface RevertHarness {
		storage: FakeUserControlStorage;
		controller: UserControlController;
		calls: RpcCall[];
		connection: { connected: boolean; checks: number };
		flush: { calls: number };
	}

	function jsonResponse(body: unknown, status = 200): RpcFetchResponse {
		return {
			status,
			json: async () => body,
		};
	}

	function revertSetup(
		options: {
			connected?: boolean;
			flushResult?: SyncFlushResult;
			flushThrows?: boolean;
			rpcThrows?: boolean;
			rpcBody?: unknown;
			rpcStatus?: number;
			rpcJsonThrows?: boolean;
			onFlush?: () => void;
		} = {},
	): RevertHarness {
		const storage = new FakeUserControlStorage({ rules: [makeRule()] });
		const calls: RpcCall[] = [];
		const connection = { connected: options.connected ?? true, checks: 0 };
		const flush = { calls: 0 };

		const rpcFetch: RpcFetch = async (url, init) => {
			calls.push({ url, init });
			if (options.rpcThrows === true) {
				throw new Error("fetch failed");
			}
			if (options.rpcJsonThrows === true) {
				return {
					status: options.rpcStatus ?? 200,
					json: async () => {
						throw new Error("not json");
					},
				};
			}
			return jsonResponse(
				options.rpcBody ?? {
					protocolVersion: 1,
					ok: true,
					result: { id: "rule-a" },
				},
				options.rpcStatus ?? 200,
			);
		};

		const controller = new UserControlController({
			storage,
			clock: fixedClock(BASE_TIME + 10_000),
			connection: {
				status() {
					connection.checks += 1;
					return connection.connected;
				},
			},
			flushSource: {
				async flush() {
					flush.calls += 1;
					options.onFlush?.();
					if (options.flushThrows === true) {
						throw new Error("flush exploded");
					}
					return options.flushResult ?? { ok: true };
				},
			},
			rpcFetch,
			rpcUrl: "http://127.0.0.1:9/rpc",
		});

		return { storage, controller, calls, connection, flush };
	}

	it("refuses to revert while the connection is down", async () => {
		const harness = revertSetup({ connected: false });

		expect(
			await errorCode(harness.controller.revertRule({ ruleId: "rule-a" })),
		).toBe(USER_CONTROL_ERROR_CODES.bridgeUnavailable);
		expect(harness.connection.checks).toBe(1);
		expect(harness.flush.calls).toBe(0);
		expect(harness.calls).toHaveLength(0);
		expect(harness.storage.writes).toHaveLength(0);

		// The explicit message tells the user what to do next.
		try {
			await harness.controller.revertRule({ ruleId: "rule-a" });
		} catch (error) {
			expect((error as Error).message).toContain("Connect to the MCP server");
		}
	});

	it("fails closed without injected dependencies", async () => {
		const { storage, controller } = setup([makeRule()]);

		expect(await errorCode(controller.revertRule({ ruleId: "rule-a" }))).toBe(
			USER_CONTROL_ERROR_CODES.bridgeUnavailable,
		);
		expect(storage.writes).toHaveLength(0);
	});

	it("flushes pending uploads, then forwards one validated RPC request", async () => {
		const harness = revertSetup({
			rpcBody: { protocolVersion: 1, ok: true, result: { id: "rule-a" } },
		});

		const result = await harness.controller.revertRule({
			ruleId: "rule-a",
			version: 2,
		});

		expect(result).toEqual({ operation: "revert_rule", ruleId: "rule-a" });
		expect(harness.flush.calls).toBe(1);
		expect(harness.calls).toHaveLength(1);
		const call = harness.calls[0];
		expect(call?.url).toBe("http://127.0.0.1:9/rpc");
		expect(call?.init.method).toBe("POST");
		expect(call?.init.headers["content-type"]).toBe("application/json");
		expect(JSON.parse(call?.init.body ?? "")).toEqual({
			protocolVersion: 1,
			operation: "revert_rule",
			params: { id: "rule-a", version: 2 },
		});
		expect(harness.storage.writes).toHaveLength(0);
	});

	it("omits an absent version from the forwarded payload", async () => {
		const harness = revertSetup();

		await harness.controller.revertRule({ ruleId: "rule-a" });

		expect(JSON.parse(harness.calls[0]?.init.body ?? "")).toEqual({
			protocolVersion: 1,
			operation: "revert_rule",
			params: { id: "rule-a" },
		});
	});

	it("flushes after a queued local mutation has committed", async () => {
		const harness = revertSetup({
			onFlush: () => {
				expect(harness.storage.state.rules[0]?.enabled).toBe(false);
			},
		});

		const mutation = harness.controller.setRuleEnabled("rule-a", false);
		const revert = harness.controller.revertRule({ ruleId: "rule-a" });
		await Promise.all([mutation, revert]);

		expect(harness.storage.writes).toEqual([{ key: "rules" }]);
	});

	it("reports a flush failure without forwarding or writing", async () => {
		const failedFlush = revertSetup({
			flushResult: {
				ok: false,
				reason: "send_failed",
				message: "1 pending rule change could not be sent",
			},
		});
		expect(
			await errorCode(failedFlush.controller.revertRule({ ruleId: "rule-a" })),
		).toBe(USER_CONTROL_ERROR_CODES.rpcFailed);

		const offlineFlush = revertSetup({
			flushResult: {
				ok: false,
				reason: "disconnected",
				message: "The extension is not connected to the leader",
			},
		});
		expect(
			await errorCode(offlineFlush.controller.revertRule({ ruleId: "rule-a" })),
		).toBe(USER_CONTROL_ERROR_CODES.bridgeUnavailable);

		const throwingFlush = revertSetup({ flushThrows: true });
		expect(
			await errorCode(
				throwingFlush.controller.revertRule({ ruleId: "rule-a" }),
			),
		).toBe(USER_CONTROL_ERROR_CODES.rpcFailed);

		for (const harness of [failedFlush, offlineFlush, throwingFlush]) {
			expect(harness.calls).toHaveLength(0);
			expect(harness.storage.writes).toHaveLength(0);
		}
	});

	it("reports an unreachable transport without local writes", async () => {
		const harness = revertSetup({ rpcThrows: true });

		expect(
			await errorCode(harness.controller.revertRule({ ruleId: "rule-a" })),
		).toBe(USER_CONTROL_ERROR_CODES.rpcUnavailable);
		expect(harness.storage.writes).toHaveLength(0);
	});

	it("rejects malformed replies instead of assuming success", async () => {
		const malformed = revertSetup({ rpcBody: { ok: true } });
		expect(
			await errorCode(malformed.controller.revertRule({ ruleId: "rule-a" })),
		).toBe(USER_CONTROL_ERROR_CODES.invalidRpcResponse);

		const unreadable = revertSetup({ rpcJsonThrows: true, rpcStatus: 502 });
		expect(
			await errorCode(unreadable.controller.revertRule({ ruleId: "rule-a" })),
		).toBe(USER_CONTROL_ERROR_CODES.invalidRpcResponse);

		expect(malformed.storage.writes).toHaveLength(0);
		expect(unreadable.storage.writes).toHaveLength(0);
	});

	it("maps leader revert failures to bounded user-control codes", async () => {
		const cases: Array<[string, string]> = [
			["revision_not_found", USER_CONTROL_ERROR_CODES.revisionNotFound],
			["no_previous_revision", USER_CONTROL_ERROR_CODES.noPreviousRevision],
			["rule_not_found", USER_CONTROL_ERROR_CODES.ruleNotFound],
			["rule_deleted", USER_CONTROL_ERROR_CODES.ruleDeleted],
			["invalid_params", USER_CONTROL_ERROR_CODES.invalidRequest],
			["protocol_error", USER_CONTROL_ERROR_CODES.rpcFailed],
		];

		for (const [leaderCode, expected] of cases) {
			const harness = revertSetup({
				rpcBody: {
					protocolVersion: 1,
					ok: false,
					error: { code: leaderCode, message: "x".repeat(900) },
				},
			});

			expect(
				await errorCode(harness.controller.revertRule({ ruleId: "rule-a" })),
			).toBe(expected);
			expect(harness.storage.writes).toHaveLength(0);
		}
	});

	it("rejects an invalid version before calling any collaborator", async () => {
		const harness = revertSetup();

		expect(
			await errorCode(
				harness.controller.revertRule({ ruleId: "rule-a", version: 0 }),
			),
		).toBe(USER_CONTROL_ERROR_CODES.invalidRequest);
		expect(harness.connection.checks).toBe(0);
		expect(harness.flush.calls).toBe(0);
		expect(harness.calls).toHaveLength(0);
	});
});

describe("UserControlController serialization", () => {
	it("runs queued actions one after another in arrival order", async () => {
		const { storage } = setup([
			makeRule({ id: "rule-a" }),
			makeRule({ id: "rule-b" }),
		]);
		const events: string[] = [];
		let release: (() => void) | undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let gateNextWrite = true;

		const gated: UserControlStorage = {
			async read() {
				events.push("read");
				return storage.read();
			},
			async writePausedOrigins(origins) {
				return storage.writePausedOrigins(origins);
			},
			async writeRules(rules) {
				events.push("write-start");
				if (gateNextWrite) {
					gateNextWrite = false;
					await gate;
				}
				await storage.writeRules(rules);
				events.push("write-end");
			},
		};
		const controller = new UserControlController({
			storage: gated,
			clock: fixedClock(BASE_TIME + 10_000),
		});

		const first = controller.setRuleEnabled("rule-a", false);
		await settle();
		const second = controller.setRuleEnabled("rule-b", false);
		await settle();

		// The second action cannot read while the first write is in flight.
		expect(events).toEqual(["read", "write-start"]);

		release?.();
		await Promise.all([first, second]);

		expect(events).toEqual([
			"read",
			"write-start",
			"write-end",
			"read",
			"write-start",
			"write-end",
		]);
		expect(storage.state.rules.map((rule) => rule.enabled)).toEqual([
			false,
			false,
		]);
		expect(storage.state.rules.map((rule) => rule.version)).toEqual([4, 4]);
	});
});
