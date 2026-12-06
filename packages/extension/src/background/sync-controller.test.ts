import {
	canonicalRuleEncoding,
	compareRules,
	createRuleSummary,
	PROTOCOL_VERSION,
	type StyleRule,
} from "@redesign-anything/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CSS_PREVIEWS_STORAGE_KEY } from "./storage";
import {
	createSyncController,
	RECONNECT_ALARM_NAME,
	RECONNECT_ALARM_PERIOD_MINUTES,
	type SyncController,
} from "./sync-controller";
import {
	createSocketHarness,
	FakeChrome,
	type SocketHarness,
} from "./test/fakes";

const BASE_TIME = 1_700_000_000_000;
const PAUSED = ["https://paused.example"];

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

interface Environment {
	chrome: FakeChrome;
	harness: SocketHarness;
	controller: SyncController;
	startAndOpen(): Promise<void>;
	flush(): Promise<void>;
}

function setup(initialRules: StyleRule[]): Environment {
	const chrome = new FakeChrome({ rules: initialRules, pausedOrigins: PAUSED });
	const harness = createSocketHarness();
	const controller = createSyncController({
		chrome,
		createWebSocket: harness.createWebSocket,
	});
	const flush = async (): Promise<void> => {
		await vi.advanceTimersByTimeAsync(0);
	};
	return {
		chrome,
		harness,
		controller,
		flush,
		async startAndOpen() {
			await controller.start();
			harness.latest().open();
			await flush();
		},
	};
}

function storedRules(chrome: FakeChrome): StyleRule[] {
	return chrome.data.rules as StyleRule[];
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

describe("SyncController handshake", () => {
	it("sends every valid stored rule in the opening summary", async () => {
		const env = setup([
			makeRule(),
			makeRule({ id: "rule-b", version: 2, updatedAt: BASE_TIME + 5 }),
			// A malformed record is never summarized or uploaded.
			{ id: "broken" } as unknown as StyleRule,
		]);
		await env.startAndOpen();

		const hello = env.harness.latest().messagesOfType("extension-hello");
		expect(hello).toHaveLength(1);
		expect(hello[0]?.summaries).toEqual([
			createRuleSummary(makeRule()),
			createRuleSummary(
				makeRule({ id: "rule-b", version: 2, updatedAt: BASE_TIME + 5 }),
			),
		]);
		env.controller.stop();
	});

	it("requests and stores a server-newer record without inflating it", async () => {
		const local = makeRule();
		const remote = makeRule({
			css: "body { color: blue; }",
			version: 2,
			updatedAt: BASE_TIME + 1_000,
			revisions: [
				{ version: 1, createdAt: BASE_TIME },
				{ version: 2, createdAt: BASE_TIME + 1_000 },
			],
		});
		const env = setup([local]);
		await env.startAndOpen();

		env.harness.latest().receive(summariesMessage([createRuleSummary(remote)]));
		await env.flush();

		const requests = env.harness.latest().messagesOfType("rule-request");
		expect(requests).toHaveLength(1);
		expect(requests[0]?.ids).toEqual(["rule-a"]);

		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-transfer",
			rules: [remote],
		});
		await env.flush();

		expect(storedRules(env.chrome)).toEqual([remote]);
		expect(env.chrome.data.pausedOrigins).toEqual(PAUSED);
		expect(env.harness.latest().messagesOfType("rule-update")).toHaveLength(0);
		env.controller.stop();
	});

	it("keeps an extension-newer record and transfers it to the leader", async () => {
		const local = makeRule({
			css: "body { color: green; }",
			version: 2,
			updatedAt: BASE_TIME + 2_000,
		});
		const env = setup([local]);
		await env.startAndOpen();

		env.harness
			.latest()
			.receive(summariesMessage([createRuleSummary(makeRule())]));
		await env.flush();

		expect(env.harness.latest().messagesOfType("rule-request")).toHaveLength(0);

		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-request",
			ids: ["rule-a"],
		});
		await env.flush();

		const transfers = env.harness.latest().messagesOfType("rule-transfer");
		expect(transfers).toHaveLength(1);
		expect(transfers[0]?.rules).toEqual([local]);
		expect(storedRules(env.chrome)).toEqual([local]);
		expect(env.chrome.data.pausedOrigins).toEqual(PAUSED);
		env.controller.stop();
	});

	it("requests an absent rule and stores it", async () => {
		const remote = makeRule({ id: "rule-new" });
		const env = setup([]);
		await env.startAndOpen();

		env.harness.latest().receive(summariesMessage([createRuleSummary(remote)]));
		await env.flush();
		expect(env.harness.latest().messagesOfType("rule-request")[0]?.ids).toEqual(
			["rule-new"],
		);

		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-transfer",
			rules: [remote],
		});
		await env.flush();

		expect(storedRules(env.chrome)).toEqual([remote]);
		env.controller.stop();
	});

	it("does not request or rewrite records with identical metadata", async () => {
		const local = makeRule({ version: 4, updatedAt: BASE_TIME + 50 });
		const env = setup([local]);
		await env.startAndOpen();

		env.harness.latest().receive(summariesMessage([createRuleSummary(local)]));
		await env.flush();

		expect(env.harness.latest().messagesOfType("rule-request")).toHaveLength(0);
		expect(env.chrome.writes).toHaveLength(0);
		env.controller.stop();
	});

	it("uses the canonical tie-break when metadata is identical", async () => {
		const first = makeRule({ css: "body { color: alpha; }" });
		const second = makeRule({ css: "body { color: omega; }" });
		const greater = compareRules(first, second) > 0 ? first : second;
		const lesser = greater === first ? second : first;

		const serverWins = setup([lesser]);
		await serverWins.startAndOpen();
		serverWins.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-update",
			rule: greater,
		});
		await serverWins.flush();
		expect(storedRules(serverWins.chrome)).toEqual([greater]);
		serverWins.controller.stop();

		const localWins = setup([greater]);
		await localWins.startAndOpen();
		localWins.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-update",
			rule: lesser,
		});
		await localWins.flush();

		expect(storedRules(localWins.chrome)).toEqual([greater]);
		const updates = localWins.harness.latest().messagesOfType("rule-update");
		expect(updates).toHaveLength(1);
		expect(updates[0]?.rule).toEqual(greater);
		localWins.controller.stop();
	});
});

describe("SyncController tombstones", () => {
	it("stores a newer tombstone and keeps it out of active state", async () => {
		const local = makeRule();
		const tombstone = makeRule({
			css: "",
			enabled: false,
			version: 2,
			updatedAt: BASE_TIME + 1_000,
			deletedAt: BASE_TIME + 1_000,
		});
		const env = setup([local]);
		await env.startAndOpen();

		env.harness
			.latest()
			.receive(summariesMessage([createRuleSummary(tombstone)]));
		await env.flush();
		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-transfer",
			rules: [tombstone],
		});
		await env.flush();

		expect(storedRules(env.chrome)).toEqual([tombstone]);
		expect(storedRules(env.chrome)[0]?.deletedAt).toBe(BASE_TIME + 1_000);
		env.controller.stop();
	});

	it("retains a local tombstone when a stale active copy arrives", async () => {
		const stale = makeRule();
		const tombstone = makeRule({
			css: "",
			enabled: false,
			version: 2,
			updatedAt: BASE_TIME + 1_000,
			deletedAt: BASE_TIME + 1_000,
		});
		const env = setup([tombstone]);
		await env.startAndOpen();

		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-update",
			rule: stale,
		});
		await env.flush();

		expect(storedRules(env.chrome)).toEqual([tombstone]);
		expect(env.harness.latest().messagesOfType("rule-update")[0]?.rule).toEqual(
			tombstone,
		);
		env.controller.stop();
	});

	it("keeps an offline replica intact while no leader is connected", async () => {
		const offlineRule = makeRule();
		const env = setup([offlineRule]);
		await env.controller.start();

		// The socket exists but never opens; no storage write may happen.
		expect(env.chrome.writes).toHaveLength(0);
		expect(storedRules(env.chrome)).toEqual([offlineRule]);

		const edited = makeRule({
			css: "body { color: offline; }",
			version: 2,
			updatedAt: BASE_TIME + 500,
		});
		env.chrome.setExternal({ rules: [edited] });
		expect(env.harness.latest().sent).toHaveLength(0);

		env.harness.latest().open();
		await env.flush();

		const hello = env.harness.latest().messagesOfType("extension-hello");
		expect(hello[0]?.summaries).toEqual([createRuleSummary(edited)]);
		expect(storedRules(env.chrome)).toEqual([edited]);
		env.controller.stop();
	});
});

describe("SyncController flush", () => {
	async function connect(env: Environment): Promise<void> {
		await env.startAndOpen();
		env.harness.latest().receive(summariesMessage([]));
		await env.flush();
	}

	it("uploads pending local changes before resolving", async () => {
		const env = setup([makeRule()]);
		await connect(env);

		const edited = makeRule({
			css: "body { color: pending; }",
			version: 2,
			updatedAt: BASE_TIME + 300,
		});
		// Stage the write without delivering the change event, as when a
		// user-control write and a flush race on the same turn.
		env.chrome.data.rules = [edited];
		expect(env.harness.latest().messagesOfType("rule-update")).toHaveLength(0);

		await expect(env.controller.flush()).resolves.toEqual({ ok: true });

		const uploads = env.harness.latest().messagesOfType("rule-update");
		expect(uploads).toHaveLength(1);
		expect(uploads[0]?.rule).toEqual(edited);

		// A second flush has nothing left to send.
		await expect(env.controller.flush()).resolves.toEqual({ ok: true });
		expect(env.harness.latest().messagesOfType("rule-update")).toHaveLength(1);
		env.controller.stop();
	});

	it("retries an upload a send failure left pending", async () => {
		const env = setup([makeRule()]);
		await connect(env);

		const edited = makeRule({
			css: "body { color: retry; }",
			version: 2,
			updatedAt: BASE_TIME + 400,
		});
		env.chrome.data.rules = [edited];

		// The socket claims to be open but rejects the frame.
		env.harness.latest().readyState = 0;
		await expect(env.controller.flush()).resolves.toMatchObject({
			ok: false,
			reason: "send_failed",
		});

		env.harness.latest().readyState = 1;
		await expect(env.controller.flush()).resolves.toEqual({ ok: true });

		const uploads = env.harness.latest().messagesOfType("rule-update");
		expect(uploads).toHaveLength(1);
		expect(uploads[0]?.rule).toEqual(edited);
		env.controller.stop();
	});

	it("resolves immediately when no local change is pending", async () => {
		const env = setup([makeRule()]);
		await connect(env);

		await expect(env.controller.flush()).resolves.toEqual({ ok: true });
		expect(env.harness.latest().messagesOfType("rule-update")).toHaveLength(0);
		expect(env.chrome.writes).toHaveLength(0);
		env.controller.stop();
	});

	it("reports a disconnect instead of sending when offline", async () => {
		const env = setup([makeRule()]);
		await env.controller.start();

		await expect(env.controller.flush()).resolves.toMatchObject({
			ok: false,
			reason: "disconnected",
		});
		expect(env.harness.latest().sent).toHaveLength(0);

		await connect(env);
		env.harness.latest().serverClose();

		await expect(env.controller.flush()).resolves.toMatchObject({
			ok: false,
			reason: "disconnected",
		});
		expect(env.harness.latest().messagesOfType("rule-update")).toHaveLength(0);
		env.controller.stop();
	});
});

describe("SyncController validation and storage", () => {
	it("rejects malformed messages without touching rule state", async () => {
		const local = makeRule();
		const env = setup([local]);
		await env.startAndOpen();

		env.harness.latest().receive("{not json");
		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-update",
			rule: { ...local, version: 0 },
		});
		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION + 1,
			type: "ping",
		});
		await env.flush();

		expect(env.controller.protocolErrors).toHaveLength(3);
		expect(env.chrome.writes).toHaveLength(0);
		expect(storedRules(env.chrome)).toEqual([local]);
		expect(env.harness.latest().messagesOfType("protocol-error")).toHaveLength(
			3,
		);
		env.controller.stop();
	});

	it("applies a server update with one rules-only write and no echo", async () => {
		const local = makeRule();
		const remote = makeRule({
			css: "body { color: blue; }",
			version: 2,
			updatedAt: BASE_TIME + 10,
		});
		const env = setup([local]);
		await env.startAndOpen();
		env.harness.latest().receive(summariesMessage([]));
		await env.flush();

		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-update",
			rule: remote,
		});
		await env.flush();

		expect(env.chrome.writes).toHaveLength(1);
		expect(Object.keys(env.chrome.writes[0] ?? {})).toEqual(["rules"]);
		expect(storedRules(env.chrome)).toEqual([remote]);
		expect(env.chrome.data.pausedOrigins).toEqual(PAUSED);
		expect(env.harness.latest().messagesOfType("rule-update")).toHaveLength(0);
		env.controller.stop();
	});

	it("uploads a genuine local winner without changing metadata", async () => {
		const local = makeRule();
		const env = setup([local]);
		await env.startAndOpen();
		env.harness.latest().receive(summariesMessage([]));
		await env.flush();

		const edited = makeRule({
			css: "body { color: purple; }",
			version: 2,
			updatedAt: BASE_TIME + 300,
		});
		env.chrome.setExternal({ rules: [edited] });
		const writesAfterLocalEdit = env.chrome.writes.length;

		const uploads = env.harness.latest().messagesOfType("rule-update");
		expect(uploads).toHaveLength(1);
		expect(uploads[0]?.rule).toEqual(edited);
		expect(env.chrome.writes).toHaveLength(writesAfterLocalEdit);

		// The leader's committed broadcast of the same record is an echo.
		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-update",
			rule: edited,
		});
		await env.flush();

		expect(env.harness.latest().messagesOfType("rule-update")).toHaveLength(1);
		expect(storedRules(env.chrome)).toEqual([edited]);
		env.controller.stop();
	});

	it("suppresses a storage echo of its own server write", async () => {
		const local = makeRule();
		const remote = makeRule({
			css: "body { color: blue; }",
			version: 2,
			updatedAt: BASE_TIME + 10,
		});
		const env = setup([local]);
		await env.startAndOpen();
		env.harness.latest().receive(summariesMessage([]));
		await env.flush();

		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-update",
			rule: remote,
		});
		await env.flush();

		// The synchronous change event from the write must not upload anything.
		expect(env.harness.latest().messagesOfType("rule-update")).toHaveLength(0);
		env.controller.stop();
	});

	it("ignores a storage change to the preview key and uploads no rule", async () => {
		const local = makeRule();
		const env = setup([local]);
		await env.startAndOpen();
		env.harness.latest().receive(summariesMessage([]));
		await env.flush();

		const writesBefore = env.chrome.writes.length;
		env.chrome.setExternal({
			cssPreviews: {
				"rule-a": { css: "body { color: preview; }", baseVersion: 1 },
			},
		});
		await env.flush();

		expect(env.harness.latest().messagesOfType("rule-update")).toHaveLength(0);
		// The controller itself wrote nothing; only the external fake write exists.
		expect(env.chrome.writes).toHaveLength(writesBefore + 1);
		expect(storedRules(env.chrome)).toEqual([local]);
		expect(
			(env.chrome.data.cssPreviews as Record<string, { css: string }>)["rule-a"]
				?.css,
		).toBe("body { color: preview; }");
		env.controller.stop();
	});
});

describe("SyncController preview updates", () => {
	const entry = { css: "body { color: blue; }", baseVersion: 1 };

	it("writes only the named preview entry", async () => {
		const env = setup([makeRule()]);
		await env.startAndOpen();
		const writesBefore = env.chrome.writes.length;

		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "preview-update",
			ruleId: "rule-a",
			entry,
		});
		await env.flush();

		expect(env.chrome.data[CSS_PREVIEWS_STORAGE_KEY]).toEqual({
			"rule-a": entry,
		});
		const writes = env.chrome.writes.slice(writesBefore);
		expect(writes).toHaveLength(1);
		expect(Object.keys(writes[0] ?? {})).toEqual([CSS_PREVIEWS_STORAGE_KEY]);
		expect(storedRules(env.chrome)).toEqual([makeRule()]);
		expect(env.harness.latest().messagesOfType("rule-update")).toHaveLength(0);
		env.controller.stop();
	});

	it("replaces a preview and preserves other rule entries", async () => {
		const env = setup([makeRule()]);
		await env.startAndOpen();
		const other = { css: "a { color: green; }", baseVersion: 2 };
		env.chrome.setExternal({
			[CSS_PREVIEWS_STORAGE_KEY]: { "rule-other": other },
		});
		const writesBefore = env.chrome.writes.length;

		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "preview-update",
			ruleId: "rule-a",
			entry,
		});
		await env.flush();
		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "preview-update",
			ruleId: "rule-a",
			entry: { css: "body { color: purple; }", baseVersion: 1 },
		});
		await env.flush();

		expect(env.chrome.data[CSS_PREVIEWS_STORAGE_KEY]).toEqual({
			"rule-other": other,
			"rule-a": { css: "body { color: purple; }", baseVersion: 1 },
		});
		expect(env.chrome.writes.slice(writesBefore)).toHaveLength(2);
		env.controller.stop();
	});

	it("removes a preview and is a no-op when it is already absent", async () => {
		const env = setup([makeRule()]);
		await env.startAndOpen();
		env.chrome.setExternal({
			[CSS_PREVIEWS_STORAGE_KEY]: {
				"rule-a": entry,
				"rule-other": { css: "a { }", baseVersion: 2 },
			},
		});
		const writesBefore = env.chrome.writes.length;

		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "preview-update",
			ruleId: "rule-a",
			entry: null,
		});
		await env.flush();

		expect(env.chrome.data[CSS_PREVIEWS_STORAGE_KEY]).toEqual({
			"rule-other": { css: "a { }", baseVersion: 2 },
		});
		const writesAfterClear = env.chrome.writes.length;
		expect(writesAfterClear).toBe(writesBefore + 1);

		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "preview-update",
			ruleId: "rule-a",
			entry: null,
		});
		await env.flush();

		expect(env.chrome.writes).toHaveLength(writesAfterClear);
		expect(storedRules(env.chrome)).toEqual([makeRule()]);
		env.controller.stop();
	});

	it("rejects a malformed entry without touching preview storage", async () => {
		const env = setup([makeRule()]);
		await env.startAndOpen();
		const writesBefore = env.chrome.writes.length;

		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "preview-update",
			ruleId: "rule-a",
			entry: { css: "body { }", baseVersion: 0 },
		});
		await env.flush();

		expect(env.controller.protocolErrors).toHaveLength(1);
		expect(env.chrome.data[CSS_PREVIEWS_STORAGE_KEY]).toBeUndefined();
		expect(env.chrome.writes).toHaveLength(writesBefore);
		expect(env.harness.latest().messagesOfType("protocol-error")).toHaveLength(
			1,
		);
		env.controller.stop();
	});
});

describe("SyncController keep-alive and reconnect", () => {
	async function connect(env: Environment): Promise<void> {
		await env.startAndOpen();
		env.harness.latest().receive(summariesMessage([]));
		await env.flush();
	}

	it("exchanges application-level ping and pong every 20 seconds", async () => {
		const env = setup([makeRule()]);
		await connect(env);

		await vi.advanceTimersByTimeAsync(19_999);
		expect(env.harness.latest().messagesOfType("ping")).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(1);
		expect(env.harness.latest().messagesOfType("ping")).toHaveLength(1);

		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "pong",
		});
		await vi.advanceTimersByTimeAsync(20_000);

		expect(env.harness.latest().messagesOfType("ping")).toHaveLength(2);
		expect(env.harness.sockets).toHaveLength(1);
		expect(env.controller.connected).toBe(true);
		env.controller.stop();
	});

	it("answers a server ping with pong", async () => {
		const env = setup([makeRule()]);
		await connect(env);

		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "ping",
		});
		await env.flush();

		expect(env.harness.latest().messagesOfType("pong")).toHaveLength(1);
		env.controller.stop();
	});

	it("treats an unanswered ping as a disconnect and retries", async () => {
		const env = setup([makeRule()]);
		await connect(env);

		await vi.advanceTimersByTimeAsync(20_000);
		expect(env.harness.latest().messagesOfType("ping")).toHaveLength(1);

		await vi.advanceTimersByTimeAsync(20_000);
		expect(env.controller.connected).toBe(false);
		expect(env.harness.sockets).toHaveLength(1);

		await vi.advanceTimersByTimeAsync(1_000);
		expect(env.harness.sockets).toHaveLength(2);
		env.controller.stop();
	});

	it("grows the reconnect backoff and resets it after a handshake", async () => {
		const env = setup([makeRule()]);
		await connect(env);

		env.harness.latest().serverClose();
		await vi.advanceTimersByTimeAsync(999);
		expect(env.harness.sockets).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(env.harness.sockets).toHaveLength(2);

		env.harness.latest().serverClose();
		await vi.advanceTimersByTimeAsync(1_999);
		expect(env.harness.sockets).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(env.harness.sockets).toHaveLength(3);

		env.harness.latest().open();
		await env.flush();
		env.harness.latest().receive(summariesMessage([]));
		await env.flush();
		expect(env.controller.reconnectAttempt).toBe(0);

		env.harness.latest().serverClose();
		await vi.advanceTimersByTimeAsync(999);
		expect(env.harness.sockets).toHaveLength(3);
		await vi.advanceTimersByTimeAsync(1);
		expect(env.harness.sockets).toHaveLength(4);
		env.controller.stop();
	});

	it("creates the one-minute alarm and retries when it fires", async () => {
		const env = setup([makeRule()]);
		await connect(env);

		expect(env.chrome.alarmsCreated[0]).toEqual({
			name: RECONNECT_ALARM_NAME,
			info: { periodInMinutes: RECONNECT_ALARM_PERIOD_MINUTES },
		});

		// Install and browser startup recreate the same alarm.
		env.chrome.installedEvent.emit({});
		env.chrome.startupEvent.emit();
		expect(env.chrome.alarmsCreated).toHaveLength(3);
		expect(
			env.chrome.alarmsCreated.every(
				(created) => created.name === RECONNECT_ALARM_NAME,
			),
		).toBe(true);

		env.harness.latest().serverClose();
		env.chrome.alarmEvent.emit({ name: "unrelated-alarm" });
		expect(env.harness.sockets).toHaveLength(1);

		env.chrome.alarmEvent.emit({ name: RECONNECT_ALARM_NAME });
		expect(env.harness.sockets).toHaveLength(2);
		env.controller.stop();
	});

	it("reconnects immediately on every browser wake trigger", async () => {
		const triggers: Array<[string, (chrome: FakeChrome) => void]> = [
			[
				"tabs.onActivated",
				(chrome) => chrome.tabActivatedEvent.emit({ tabId: 1 }),
			],
			["tabs.onUpdated", (chrome) => chrome.tabUpdatedEvent.emit(1, {})],
			[
				"webNavigation.onCommitted",
				(chrome) => chrome.webNavigationCommittedEvent.emit({}),
			],
			["runtime.onMessage", (chrome) => chrome.messageEvent.emit({}, {})],
			["runtime.onStartup", (chrome) => chrome.startupEvent.emit()],
		];

		for (const [name, fire] of triggers) {
			const env = setup([makeRule()]);
			await connect(env);
			env.harness.latest().serverClose();
			expect(env.harness.sockets).toHaveLength(1);

			fire(env.chrome);
			expect(env.harness.sockets.length, name).toBe(2);
			env.controller.stop();
		}
	});

	it("reconciles again after an offline interval on both sides", async () => {
		const initial = makeRule();
		const env = setup([initial]);
		await connect(env);

		const serverEdit = makeRule({
			css: "body { color: server; }",
			version: 2,
			updatedAt: BASE_TIME + 100,
		});
		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-update",
			rule: serverEdit,
		});
		await env.flush();
		expect(storedRules(env.chrome)).toEqual([serverEdit]);

		env.harness.latest().serverClose();
		expect(env.controller.connected).toBe(false);

		const offlineEdit = makeRule({
			id: "rule-b",
			css: "body { color: local; }",
			version: 2,
			updatedAt: BASE_TIME + 200,
		});
		env.chrome.setExternal({ rules: [serverEdit, offlineEdit] });

		await vi.advanceTimersByTimeAsync(1_000);
		expect(env.harness.sockets).toHaveLength(2);
		env.harness.latest().open();
		await env.flush();

		const hello = env.harness.latest().messagesOfType("extension-hello");
		expect(hello[0]?.summaries).toEqual([
			createRuleSummary(serverEdit),
			createRuleSummary(offlineEdit),
		]);

		const serverNew = makeRule({
			id: "rule-c",
			css: "body { color: new; }",
			version: 1,
			updatedAt: BASE_TIME + 50,
		});
		env.harness.latest().receive(
			summariesMessage([
				createRuleSummary(serverEdit),
				// The leader is older for rule-b, so it must request it.
				createRuleSummary(makeRule({ id: "rule-b", updatedAt: BASE_TIME })),
				createRuleSummary(serverNew),
			]),
		);
		await env.flush();

		expect(env.harness.latest().messagesOfType("rule-request")[0]?.ids).toEqual(
			["rule-c"],
		);

		env.harness.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-transfer",
			rules: [serverNew],
		});
		await env.flush();

		expect(storedRules(env.chrome)).toEqual([
			serverEdit,
			offlineEdit,
			serverNew,
		]);
		expect(canonicalRuleEncoding(storedRules(env.chrome)[1] as StyleRule)).toBe(
			canonicalRuleEncoding(offlineEdit),
		);
		env.controller.stop();
	});
});
