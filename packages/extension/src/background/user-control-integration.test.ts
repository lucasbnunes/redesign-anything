/**
 * End-to-end user-control bridge test through the real background stack.
 *
 * The bridge, the `SyncController`, and the content startup all share one
 * structural `chrome.storage.local` fake. A message from a Popup or content
 * sender therefore commits through the same storage change event the
 * production worker uses, and the socket assertions run against the real
 * reconnect scheduler.
 */
import {
	createRuleSummary,
	PROTOCOL_VERSION,
	type StyleRule,
} from "@redesign-anything/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	USER_CONTROL_MESSAGE_TYPE,
	type UserControlResponse,
	UserControlResponseSchema,
} from "../user-control/contract";
import { UserControlController } from "../user-control/controller";
import { createUserControlDispatcher } from "../user-control/dispatch";
import { createChromeUserControlStorage } from "../user-control/storage";
import { createSyncController, type SyncController } from "./sync-controller";
import {
	createSocketHarness,
	FakeChrome,
	type SocketHarness,
} from "./test/fakes";
import {
	createSyncConnectionFacade,
	registerUserControlRuntime,
	type UserControlRuntimeHandle,
} from "./user-control-runtime";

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

const popupSender = { id: EXTENSION_ID };
const contentSender = {
	id: EXTENSION_ID,
	url: PAGE_URL,
	tab: { id: 7, url: PAGE_URL },
};

interface Environment {
	chrome: FakeChrome;
	harness: SocketHarness;
	sync: SyncController;
	control: UserControlController;
	runtime: UserControlRuntimeHandle;
	send(message: unknown, sender: unknown): Promise<UserControlResponse>;
	startAndOpen(): Promise<void>;
	flush(): Promise<void>;
}

function setup(
	initial: Record<string, unknown> = { rules: [makeRule()], pausedOrigins: [] },
): Environment {
	const chrome = new FakeChrome(initial);
	const harness = createSocketHarness();
	const sync = createSyncController({
		chrome,
		createWebSocket: harness.createWebSocket,
	});
	const control = new UserControlController({
		storage: createChromeUserControlStorage(chrome),
		clock: { now: () => BASE_TIME + 5_000 },
	});
	const runtime = registerUserControlRuntime({
		chrome,
		handler: createUserControlDispatcher({
			control,
			connection: createSyncConnectionFacade(sync),
			extensionId: EXTENSION_ID,
		}),
	});

	const flush = async (): Promise<void> => {
		await vi.advanceTimersByTimeAsync(0);
	};

	return {
		chrome,
		harness,
		sync,
		control,
		runtime,
		flush,
		async send(message, sender) {
			const raw = await new Promise<unknown>((resolve) => {
				chrome.messageEvent.emit(message, sender, resolve);
			});
			const parsed = UserControlResponseSchema.safeParse(raw);
			if (!parsed.success) {
				throw new Error("The bridge returned an invalid response");
			}
			return parsed.data;
		},
		async startAndOpen() {
			await sync.start();
			harness.latest().open();
			await flush();
			harness.latest().receive({
				protocolVersion: PROTOCOL_VERSION,
				type: "rule-summaries",
				summaries: [],
			});
			await flush();
		},
	};
}

function dispose(env: Environment): void {
	env.runtime.dispose();
	env.sync.stop();
}

function summariesMessage(summaries: unknown[]) {
	return {
		protocolVersion: PROTOCOL_VERSION,
		type: "rule-summaries",
		summaries,
	};
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("user-control connection operations", () => {
	it("retries immediately after a disconnect instead of waiting for backoff", async () => {
		const env = setup();
		await env.startAndOpen();
		expect(env.harness.sockets).toHaveLength(1);

		env.harness.latest().serverClose();
		await env.flush();
		expect(env.sync.reconnectAttempt).toBe(1);

		const response = await env.send(request("reconnect", {}), popupSender);

		// The pending backoff timer was replaced by an immediate attempt.
		expect(env.harness.sockets).toHaveLength(2);
		expect(response).toMatchObject({
			ok: true,
			result: { operation: "reconnect", connected: false },
		});

		// The replaced timer cannot fire a third attempt later.
		await vi.advanceTimersByTimeAsync(999);
		expect(env.harness.sockets).toHaveLength(2);

		env.harness.latest().open();
		await env.flush();
		env.harness.latest().receive(summariesMessage([]));
		await env.flush();

		const status = await env.send(
			request("connection_status", {}),
			popupSender,
		);
		expect(status).toMatchObject({
			ok: true,
			result: { operation: "connection_status", connected: true },
		});

		dispose(env);
	});

	it("does not open a duplicate socket while connected", async () => {
		const env = setup();
		await env.startAndOpen();

		const response = await env.send(request("reconnect", {}), popupSender);

		expect(env.harness.sockets).toHaveLength(1);
		expect(env.sync.connected).toBe(true);
		expect(response).toMatchObject({
			ok: true,
			result: { operation: "reconnect", connected: true },
		});

		dispose(env);
	});
});

describe("user-control sender and origin validation", () => {
	it("rejects a content sender that names another origin", async () => {
		const env = setup();

		const rejected = await env.send(
			request("set_origin_paused", {
				origin: "https://other.test",
				paused: true,
			}),
			contentSender,
		);

		expect(rejected).toMatchObject({
			ok: false,
			error: { code: "sender_rejected" },
		});
		expect(env.chrome.data.pausedOrigins).toEqual([]);
		expect(env.chrome.writes).toHaveLength(0);

		// The same sender may pause its own origin.
		const accepted = await env.send(
			request(
				"set_origin_paused",
				{ origin: ORIGIN, paused: true },
				"request-2",
			),
			contentSender,
		);

		expect(accepted).toMatchObject({ ok: true });
		expect(env.chrome.data.pausedOrigins).toEqual([ORIGIN]);

		dispose(env);
	});

	it("rejects a sender from another extension without writing", async () => {
		const env = setup();

		const response = await env.send(request("reconnect", {}), {
			id: "other-extension",
		});

		expect(response).toMatchObject({
			ok: false,
			error: { code: "sender_rejected" },
		});
		expect(env.chrome.writes).toHaveLength(0);

		dispose(env);
	});
});

describe("user-control changes through the sync path", () => {
	it("uploads a bridge-made enabled change after reconnecting", async () => {
		const env = setup();

		// Offline: the socket exists but never opened, so nothing is uploaded.
		await env.sync.start();
		expect(env.harness.sockets).toHaveLength(1);
		expect(env.harness.latest().sent).toHaveLength(0);

		const toggle = await env.send(
			request("set_rule_enabled", { ruleId: "rule-a", enabled: false }),
			popupSender,
		);
		expect(toggle).toMatchObject({
			ok: true,
			result: {
				operation: "set_rule_enabled",
				ruleId: "rule-a",
				enabled: false,
				changed: true,
			},
		});

		const stored = (env.chrome.data.rules as StyleRule[])[0];
		expect(stored).toMatchObject({ enabled: false, version: 2 });
		expect(stored?.updatedAt).toBe(BASE_TIME + 5_000);
		expect(stored?.revisions).toEqual([{ version: 1, createdAt: BASE_TIME }]);
		expect(env.chrome.writes).toHaveLength(1);
		expect(Object.keys(env.chrome.writes[0] ?? {})).toEqual(["rules"]);
		expect(env.chrome.data.pausedOrigins).toEqual([]);
		expect(env.harness.latest().sent).toHaveLength(0);

		// Reconnection summarizes the changed replica.
		env.harness.latest().open();
		await env.flush();
		env.harness.latest().receive(summariesMessage([]));
		await env.flush();

		const hello = env.harness.latest().messagesOfType("extension-hello");
		expect(hello).toHaveLength(1);
		expect(hello[0]?.summaries).toEqual([
			createRuleSummary(stored as StyleRule),
		]);

		// The leader then requests the record and receives the exact replica.
		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-request",
			ids: ["rule-a"],
		});
		await env.flush();

		const transfers = env.harness.latest().messagesOfType("rule-transfer");
		expect(transfers).toHaveLength(1);
		expect(transfers[0]?.rules).toEqual([stored]);

		dispose(env);
	});

	it("suppresses a server echo of a bridge-made change", async () => {
		const env = setup();
		await env.startAndOpen();

		const toggle = await env.send(
			request("set_rule_enabled", { ruleId: "rule-a", enabled: false }),
			popupSender,
		);
		expect(toggle).toMatchObject({ ok: true });

		const stored = (env.chrome.data.rules as StyleRule[])[0];
		expect(stored).toMatchObject({ enabled: false, version: 2 });
		expect(env.chrome.writes).toHaveLength(1);

		const uploads = env.harness.latest().messagesOfType("rule-update");
		expect(uploads).toHaveLength(1);
		expect(uploads[0]?.rule).toEqual(stored);

		// The leader broadcasts the committed record back to the extension.
		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-update",
			rule: stored,
		});
		await env.flush();

		// The echo applied nothing twice: one write, one upload, one record.
		expect(env.chrome.writes).toHaveLength(1);
		expect(env.harness.latest().messagesOfType("rule-update")).toHaveLength(1);
		expect(env.chrome.data.rules).toEqual([stored]);

		dispose(env);
	});

	it("keeps unrelated rules when the bridge commits a change", async () => {
		const selected = makeRule();
		const untouched = makeRule({
			id: "rule-b",
			name: "Other rule",
			urlPattern: "https://other.test/*",
			css: "body { color: blue; }",
			version: 4,
			updatedAt: BASE_TIME + 100,
			revisions: [{ version: 4, createdAt: BASE_TIME + 100 }],
		});
		const env = setup({
			rules: [selected, untouched],
			pausedOrigins: ["https://paused.example"],
		});
		await env.sync.start();

		await env.send(
			request("set_origin_paused", { origin: ORIGIN, paused: true }),
			popupSender,
		);
		await env.send(
			request(
				"set_rule_enabled",
				{ ruleId: "rule-a", enabled: false },
				"request-2",
			),
			popupSender,
		);

		expect(env.chrome.data.pausedOrigins).toEqual([
			"https://paused.example",
			ORIGIN,
		]);
		const rules = env.chrome.data.rules as StyleRule[];
		expect(rules[1]).toEqual(untouched);
		expect(rules[0]).toMatchObject({
			id: "rule-a",
			enabled: false,
			version: 2,
		});
		expect(env.chrome.writes.map((write) => Object.keys(write))).toEqual([
			["pausedOrigins"],
			["rules"],
		]);

		dispose(env);
	});
});

describe("user-control rule mutations", () => {
	it("creates a rule from an extension page and writes it to storage", async () => {
		const env = setup();
		await env.sync.start();

		const response = await env.send(
			request("upsert_rule", {
				name: "Created",
				urlPattern: "https://created.test/*",
				css: "body { color: red; }",
			}),
			popupSender,
		);

		expect(response).toMatchObject({
			ok: true,
			result: {
				operation: "upsert_rule",
				rule: {
					name: "Created",
					patternType: "urlpattern",
					enabled: true,
					version: 1,
					updatedAt: BASE_TIME + 5_000,
					revisions: [{ version: 1, createdAt: BASE_TIME + 5_000 }],
				},
			},
		});
		if (!response.ok || response.result.operation !== "upsert_rule") {
			throw new Error("The bridge did not return the committed rule");
		}

		const rules = env.chrome.data.rules as StyleRule[];
		expect(rules).toHaveLength(2);
		expect(rules[1]).toEqual(response.result.rule);
		expect(env.chrome.writes).toHaveLength(1);
		expect(Object.keys(env.chrome.writes[0] ?? {})).toEqual(["rules"]);

		dispose(env);
	});

	it("deletes a rule through a tombstone and repeats idempotently", async () => {
		const env = setup();
		await env.sync.start();

		const deleted = await env.send(
			request("delete_rule", { ruleId: "rule-a" }),
			popupSender,
		);

		expect(deleted).toMatchObject({
			ok: true,
			result: {
				operation: "delete_rule",
				rule: {
					id: "rule-a",
					version: 2,
					updatedAt: BASE_TIME + 5_000,
					deletedAt: BASE_TIME + 5_000,
				},
			},
		});

		const rules = env.chrome.data.rules as StyleRule[];
		expect(rules).toHaveLength(1);
		expect(rules[0]).toMatchObject({
			id: "rule-a",
			version: 2,
			deletedAt: BASE_TIME + 5_000,
		});
		expect(env.chrome.writes).toHaveLength(1);

		const repeated = await env.send(
			request("delete_rule", { ruleId: "rule-a" }, "request-2"),
			popupSender,
		);

		expect(repeated).toMatchObject({
			ok: true,
			result: { operation: "delete_rule", rule: rules[0] },
		});
		expect(env.chrome.writes).toHaveLength(1);
		expect(env.chrome.data.rules).toEqual(rules);

		dispose(env);
	});

	it("reports structured errors without writing storage", async () => {
		const env = setup();
		await env.sync.start();

		const invalidPattern = await env.send(
			request("upsert_rule", {
				name: "Broken",
				urlPattern: "[",
				patternType: "regex",
				css: "",
			}),
			popupSender,
		);
		const missing = await env.send(
			request("delete_rule", { ruleId: "rule-missing" }, "request-2"),
			popupSender,
		);
		const invalidId = await env.send(
			request("delete_rule", { ruleId: "" }, "request-3"),
			popupSender,
		);

		expect(invalidPattern).toMatchObject({
			requestId: "request-1",
			ok: false,
			error: { code: "invalid_request" },
		});
		expect(missing).toMatchObject({
			requestId: "request-2",
			ok: false,
			error: { code: "rule_not_found" },
		});
		expect(invalidId).toMatchObject({
			requestId: "request-3",
			ok: false,
			error: { code: "invalid_rule_id" },
		});
		expect(env.chrome.writes).toHaveLength(0);
		expect((env.chrome.data.rules as StyleRule[])[0]?.version).toBe(1);

		dispose(env);
	});
});

describe("user-control request type isolation", () => {
	it("leaves non-bridge messages to the existing listeners", async () => {
		const env = setup();
		await env.sync.start();

		let responded = false;
		env.chrome.messageEvent.emit(
			{ type: "redesign-anything:content-request", requestId: "x" },
			popupSender,
			() => {
				responded = true;
			},
		);
		await env.flush();

		expect(responded).toBe(false);
		expect(env.chrome.writes).toHaveLength(0);

		dispose(env);
	});
});
