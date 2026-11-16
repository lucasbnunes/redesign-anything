/**
 * Side Panel-to-background-to-content integration tests.
 *
 * One structural `chrome.storage.local` fake is shared by the real
 * `SyncController`, the real user-control controller and dispatcher, the real
 * runtime bridge client, the real Side Panel adapter, preview writer, and state
 * controller, and two content-script instances in separate happy-dom windows.
 * The Side Panel is composed exactly like `background/index.ts`: the panel
 * adapter reads and writes the same storage area, so a panel action travels
 * the production path and both tabs consume the resulting storage change.
 *
 * The fake WebSocket is the leader. It answers the handshake, records every
 * upload, and can broadcast a restored record. The RPC transport is a fake
 * fetch that records the forwarded revert payload the leader's `/rpc` endpoint
 * would receive.
 */
import { PROTOCOL_VERSION, type StyleRule } from "@redesign-anything/shared";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it } from "vitest";
import {
	createSyncController,
	type SyncController,
} from "../../background/sync-controller";
import {
	createSocketHarness,
	FakeChrome,
	type SocketHarness,
} from "../../background/test/fakes";
import {
	createSyncConnectionFacade,
	registerUserControlRuntime,
	type UserControlRuntimeHandle,
} from "../../background/user-control-runtime";
import { CACHE_STORAGE_KEY, parseStyleCacheV1 } from "../../content/cache";
import { OWNED_STYLE_SELECTOR } from "../../content/injector";
import {
	type ContentScriptHandle,
	startContentScript,
} from "../../content/startup";
import {
	createUserControlClient,
	LEADER_RPC_URL,
	type RpcFetch,
	type UserControlClient,
} from "../../user-control";
import { USER_CONTROL_ERROR_CODES } from "../../user-control/contract";
import { UserControlController } from "../../user-control/controller";
import { createUserControlDispatcher } from "../../user-control/dispatch";
import { createChromeUserControlStorage } from "../../user-control/storage";
import {
	CSS_PREVIEWS_STORAGE_KEY,
	createSidePanelChromeAdapter,
	PAUSED_ORIGINS_STORAGE_KEY,
	RULES_STORAGE_KEY,
	type SidePanelChromeAdapter,
	type SidePanelChromeLike,
} from "../lib/chrome-adapter";
import { PreviewWriter } from "../lib/preview";
import {
	type SidePanelState,
	SidePanelStateController,
} from "../lib/sidepanel-state";
import { makeRule } from "./fakes";

const EXTENSION_ID = "extension-id";
const BASE_TIME = 1_700_000_000_000;
const ORIGIN = "https://example.test";
const FIRST_URL = `${ORIGIN}/one`;
const SECOND_URL = `${ORIGIN}/two`;
const CREATED_RULE_ID = "rule-created";

const panelSender = { id: EXTENSION_ID };

interface TabHandle {
	url: string;
	window: Window;
	handle: ContentScriptHandle;
}

interface RpcCall {
	url: string;
	init: { method: "POST"; headers: Record<string, string>; body: string };
}

interface RpcHarness {
	/** Every forwarded revert request, in order. */
	readonly calls: RpcCall[];
	/** How many rule uploads had left before each call. */
	readonly uploadsAtCall: number[];
	/** The parsed body of the next reply. */
	body: unknown;
	/** When set, the transport rejects instead of replying. */
	failure: unknown;
}

interface Environment {
	chrome: FakeChrome;
	sockets: SocketHarness;
	sync: SyncController;
	runtime: UserControlRuntimeHandle;
	bridge: UserControlClient;
	panel: SidePanelChromeAdapter;
	panelState: SidePanelStateController;
	previews: PreviewWriter;
	rpc: RpcHarness;
	tabs: TabHandle[];
	flush(): Promise<void>;
	/** Start the socket and complete the leader handshake. */
	connect(): Promise<void>;
	/** Every record the leader received through `rule-update`. */
	uploads(): StyleRule[];
	panelSnapshot(): Extract<SidePanelState, { status: "ready" }>;
	rules(): StyleRule[];
	dispose(): void;
}

function panelTransport(chrome: FakeChrome, sender: unknown) {
	return {
		sendMessage: (message: unknown): Promise<unknown> =>
			new Promise((resolve) => {
				chrome.messageEvent.emit(message, sender, resolve);
			}),
	};
}

/**
 * The active tab the Side Panel queries.
 *
 * The panel adapter only needs `tabs.query` plus the shared storage surface;
 * reusing the background fake's storage keeps one `onChanged` bus for the
 * panel, the sync controller, and every content script, which is what the real
 * extension provides.
 */
function panelChrome(chrome: FakeChrome): SidePanelChromeLike {
	return {
		tabs: {
			query: async () => [
				{ id: 1, active: true, url: FIRST_URL, windowType: "normal" },
			],
		},
		storage: chrome.storage,
	};
}

function startTab(chrome: FakeChrome, url: string): TabHandle {
	const window = new Window({ url });
	const document = window.document as unknown as Document;
	const handle = startContentScript({
		document,
		getLocation: () => ({ href: url, origin: ORIGIN }),
		localStorage: window.localStorage as unknown as Storage,
		// The content startup takes the storage surface, not the whole
		// `chrome` namespace.
		chrome: chrome.storage,
		MutationObserver:
			window.MutationObserver as unknown as typeof MutationObserver,
		eventTarget: new EventTarget(),
		// Keep the orthogonal floating-control chunk out of these tests.
		loadFloatingView: () => new Promise(() => {}),
	});

	return { url, window, handle };
}

function ownedCss(tab: TabHandle): string[] {
	const root = tab.window.document.documentElement as unknown as Element;
	return Array.from(
		root.querySelectorAll<HTMLStyleElement>(OWNED_STYLE_SELECTOR),
	).map((element) => element.textContent ?? "");
}

function summariesMessage(summaries: unknown[]) {
	return {
		protocolVersion: PROTOCOL_VERSION,
		type: "rule-summaries",
		summaries,
	};
}

function setup(options: {
	rules: StyleRule[];
	pausedOrigins?: string[];
}): Environment {
	const chrome = new FakeChrome({
		[RULES_STORAGE_KEY]: options.rules,
		[PAUSED_ORIGINS_STORAGE_KEY]: options.pausedOrigins ?? [],
		[CSS_PREVIEWS_STORAGE_KEY]: {},
	});
	const sockets = createSocketHarness();
	const sync = createSyncController({
		chrome,
		createWebSocket: sockets.createWebSocket,
	});

	const rpc: RpcHarness = {
		calls: [],
		uploadsAtCall: [],
		body: {
			protocolVersion: PROTOCOL_VERSION,
			ok: true,
			result: { id: "rule-a" },
		},
		failure: null,
	};
	const rpcFetch: RpcFetch = async (url, init) => {
		rpc.calls.push({ url, init });
		// Record what had already reached the leader, so a test can prove the
		// pending uploads were flushed before the revert was forwarded.
		rpc.uploadsAtCall.push(
			sockets.latest().messagesOfType("rule-update").length,
		);
		if (rpc.failure !== null) {
			throw rpc.failure;
		}
		return { status: 200, json: async () => rpc.body };
	};

	const control = new UserControlController({
		storage: createChromeUserControlStorage(chrome),
		clock: { now: () => BASE_TIME + 5_000 },
		createRuleId: () => CREATED_RULE_ID,
		connection: createSyncConnectionFacade(sync),
		flushSource: sync,
		rpcFetch,
	});
	const runtime = registerUserControlRuntime({
		chrome,
		handler: createUserControlDispatcher({
			control,
			connection: createSyncConnectionFacade(sync),
			extensionId: EXTENSION_ID,
		}),
	});
	const bridge = createUserControlClient({
		transport: panelTransport(chrome, panelSender),
	});

	const tabs = [startTab(chrome, FIRST_URL), startTab(chrome, SECOND_URL)];

	const panel = createSidePanelChromeAdapter({ chrome: panelChrome(chrome) });
	const panelState = new SidePanelStateController({ adapter: panel });
	panelState.start();
	const previews = new PreviewWriter({ adapter: panel, delayMs: 0 });

	// happy-dom defers its own work to macrotasks, so a zero-delay turn is
	// not enough for the content scripts to converge.
	const flush = async (): Promise<void> => {
		for (let round = 0; round < 3; round += 1) {
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
	};

	return {
		chrome,
		sockets,
		sync,
		runtime,
		bridge,
		panel,
		panelState,
		previews,
		rpc,
		tabs,
		flush,
		async connect() {
			await sync.start();
			await flush();
			sockets.latest().open();
			await flush();
			sockets.latest().receive(summariesMessage([]));
			await flush();
			if (!sync.handshakeComplete) {
				throw new Error("The leader handshake did not complete");
			}
		},
		uploads() {
			return sockets
				.latest()
				.messagesOfType("rule-update")
				.map((message) => message.rule as StyleRule);
		},
		panelSnapshot() {
			const state = panelState.getSnapshot();
			if (state.status !== "ready") {
				throw new Error(`The Side Panel is ${state.status}`);
			}
			return state;
		},
		rules() {
			return chrome.data[RULES_STORAGE_KEY] as StyleRule[];
		},
		dispose() {
			for (const tab of tabs) {
				tab.handle.dispose();
			}
			previews.dispose();
			panelState.dispose();
			runtime.dispose();
			sync.stop();
		},
	};
}

let active: Environment | null = null;

afterEach(() => {
	active?.dispose();
	active = null;
});

/** A rule that matches only the first test page. */
function ruleA(overrides: Partial<StyleRule> = {}): StyleRule {
	return makeRule({
		id: "rule-a",
		name: "Primary redesign",
		urlPattern: FIRST_URL,
		patternType: "glob",
		css: "body { color: red; }",
		...overrides,
	});
}

/** A rule that matches both test pages. */
function ruleB(overrides: Partial<StyleRule> = {}): StyleRule {
	return makeRule({
		id: "rule-b",
		name: "Secondary redesign",
		urlPattern: `${ORIGIN}/*`,
		patternType: "glob",
		css: "body { background: black; }",
		priority: 2,
		...overrides,
	});
}

function panelRuleIds(env: Environment): string[] {
	return env
		.panelSnapshot()
		.groups.flatMap((group) => group.rules.map((rule) => rule.id))
		.sort();
}

function cachedRules(tab: TabHandle): StyleRule[] {
	const raw = tab.window.localStorage.getItem(CACHE_STORAGE_KEY);
	return parseStyleCacheV1(raw === null ? null : JSON.parse(raw))?.rules ?? [];
}

describe("rule management across matching tabs", () => {
	it("hot-reloads create, edit, toggle, and delete on the right pages and uploads the winners", async () => {
		const env = setup({ rules: [ruleA(), ruleB()] });
		active = env;
		await env.flush();
		await env.connect();

		// Only the first page matches the narrower rule.
		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([
			ruleA().css,
			ruleB().css,
		]);
		expect(ownedCss(env.tabs[1] as TabHandle)).toEqual([ruleB().css]);
		expect(env.uploads()).toHaveLength(0);

		// Edit: changing one rule's CSS reloads the page it matches only.
		const editedCss = "body { color: teal; }";
		const edited = await env.bridge.upsertRule({
			id: ruleA().id,
			name: ruleA().name,
			urlPattern: ruleA().urlPattern,
			patternType: ruleA().patternType,
			css: editedCss,
			enabled: true,
		});
		expect(edited).toMatchObject({
			ok: true,
			result: {
				operation: "upsert_rule",
				rule: {
					id: "rule-a",
					css: editedCss,
					version: 2,
					updatedAt: BASE_TIME + 5_000,
				},
			},
		});
		await env.flush();

		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([
			editedCss,
			ruleB().css,
		]);
		expect(ownedCss(env.tabs[1] as TabHandle)).toEqual([ruleB().css]);

		// The leader receives the exact committed winner.
		expect(env.uploads()).toHaveLength(1);
		expect(env.uploads()[0]).toEqual(
			env.rules().find((rule) => rule.id === "rule-a"),
		);
		expect(env.uploads()[0]).toMatchObject({ css: editedCss, version: 2 });

		// Create: a new rule targets the second page only.
		const createdCss = "body { color: blue; }";
		const created = await env.bridge.upsertRule({
			name: "Second page",
			urlPattern: SECOND_URL,
			patternType: "glob",
			css: createdCss,
			enabled: true,
		});
		expect(created).toMatchObject({
			ok: true,
			result: {
				operation: "upsert_rule",
				rule: {
					id: CREATED_RULE_ID,
					version: 1,
					css: createdCss,
					revisions: [{ version: 1, createdAt: BASE_TIME + 5_000 }],
				},
			},
		});
		await env.flush();

		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([
			editedCss,
			ruleB().css,
		]);
		expect(ownedCss(env.tabs[1] as TabHandle)).toEqual([
			createdCss,
			ruleB().css,
		]);
		expect(env.uploads()).toHaveLength(2);
		expect(env.uploads()[1]).toEqual(
			env.rules().find((rule) => rule.id === CREATED_RULE_ID),
		);
		expect(panelRuleIds(env)).toEqual(["rule-a", "rule-b", CREATED_RULE_ID]);

		// Toggle: disabling the shared rule removes it from both pages.
		const toggled = await env.bridge.setRuleEnabled("rule-b", false);
		expect(toggled).toMatchObject({
			ok: true,
			result: {
				operation: "set_rule_enabled",
				ruleId: "rule-b",
				enabled: false,
				changed: true,
			},
		});
		await env.flush();

		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([editedCss]);
		expect(ownedCss(env.tabs[1] as TabHandle)).toEqual([createdCss]);
		expect(env.uploads()).toHaveLength(3);
		expect(env.uploads()[2]).toMatchObject({
			id: "rule-b",
			enabled: false,
			version: ruleB().version + 1,
			css: ruleB().css,
		});

		// Delete: the tombstone removes the CSS and the list row.
		const deleted = await env.bridge.deleteRule(CREATED_RULE_ID);
		expect(deleted).toMatchObject({
			ok: true,
			result: {
				operation: "delete_rule",
				rule: {
					id: CREATED_RULE_ID,
					version: 2,
					deletedAt: BASE_TIME + 5_001,
				},
			},
		});
		await env.flush();

		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([editedCss]);
		expect(ownedCss(env.tabs[1] as TabHandle)).toEqual([]);
		expect(panelRuleIds(env)).toEqual(["rule-a", "rule-b"]);

		// The tombstone record stays for synchronization and is uploaded.
		expect(env.uploads()).toHaveLength(4);
		expect(env.uploads()[3]).toEqual(
			env.rules().find((rule) => rule.id === CREATED_RULE_ID),
		);
		expect(env.uploads()[3]?.deletedAt).toBe(BASE_TIME + 5_001);
	});
});

describe("ephemeral preview overlay", () => {
	it("applies on matching pages only and never reaches the cache or the leader", async () => {
		const env = setup({ rules: [ruleA(), ruleB()] });
		active = env;
		await env.flush();
		await env.connect();
		expect(env.uploads()).toHaveLength(0);

		const writesBefore = env.chrome.writes.length;
		const draftCss = "body { color: rebeccapurple; }";

		// A debounced draft reaches the page without a committed mutation.
		env.previews.schedule(ruleA().id, ruleA().version, draftCss);
		await env.flush();

		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([draftCss, ruleB().css]);
		// Only the previewing page shows the draft.
		expect(ownedCss(env.tabs[1] as TabHandle)).toEqual([ruleB().css]);

		// The committed records did not change, so no version moved.
		expect(env.rules()).toEqual([ruleA(), ruleB()]);
		expect(env.chrome.writes.slice(writesBefore)).toEqual([
			{
				[CSS_PREVIEWS_STORAGE_KEY]: {
					[ruleA().id]: { css: draftCss, baseVersion: ruleA().version },
				},
			},
		]);
		expect(env.panelSnapshot().cssPreviews).toEqual({
			[ruleA().id]: { css: draftCss, baseVersion: ruleA().version },
		});
		// Nothing reached the leader, because a preview is not a rule change.
		expect(env.uploads()).toHaveLength(0);

		// The startup cache keeps the committed CSS while the draft is applied.
		expect(cachedRules(env.tabs[0] as TabHandle)).toEqual([ruleA(), ruleB()]);
		expect(
			cachedRules(env.tabs[0] as TabHandle).map((rule) => rule.css),
		).toEqual([ruleA().css, ruleB().css]);

		// A preview against a stale base version is inert.
		const staleCss = "body { color: black; }";
		env.previews.schedule(ruleA().id, ruleA().version + 1, staleCss);
		await env.flush();
		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([
			ruleA().css,
			ruleB().css,
		]);

		// Removing the preview restores committed CSS without a reload.
		await env.previews.remove(ruleA().id);
		await env.flush();
		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([
			ruleA().css,
			ruleB().css,
		]);
		expect(env.chrome.data[CSS_PREVIEWS_STORAGE_KEY]).toEqual({});
		expect(env.uploads()).toHaveLength(0);
	});
});

describe("editor save", () => {
	it("commits the server-compatible revision shape and trims at 20", async () => {
		const revisions = Array.from({ length: 20 }, (_, index) => ({
			version: index + 1,
			createdAt: BASE_TIME + index,
		}));
		const stored = ruleA({ version: 20, updatedAt: BASE_TIME + 19, revisions });
		const env = setup({ rules: [stored] });
		active = env;
		await env.flush();
		await env.connect();

		// The editor previews the draft against the stored version first.
		const draftCss = "body { color: navy; }";
		env.previews.schedule(stored.id, stored.version, draftCss);
		await env.flush();
		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([draftCss]);
		expect(env.rules()[0]?.version).toBe(20);

		// Save: commit, then remove the preview entry.
		const saved = await env.bridge.upsertRule({
			id: stored.id,
			name: stored.name,
			urlPattern: stored.urlPattern,
			patternType: stored.patternType,
			css: draftCss,
			enabled: true,
		});
		await env.flush();
		await env.previews.remove(stored.id);
		await env.flush();

		expect(saved).toMatchObject({ ok: true });
		const committed = env.rules()[0] as StyleRule;
		expect(committed.version).toBe(21);
		expect(committed.updatedAt).toBe(BASE_TIME + 5_000);
		expect(committed.css).toBe(draftCss);

		// Exactly one new revision, with the server's summary, newest last.
		expect(committed.revisions).toHaveLength(20);
		expect(committed.revisions.map((revision) => revision.version)).toEqual(
			Array.from({ length: 20 }, (_, index) => index + 2),
		);
		expect(committed.revisions.at(-1)).toEqual({
			version: 21,
			createdAt: BASE_TIME + 5_000,
			summary: "Updated CSS",
		});
		expect(
			committed.revisions.filter(
				(revision) => revision.summary === "Updated CSS",
			),
		).toHaveLength(1);
		// The oldest revision was trimmed away.
		expect(committed.revisions.some((revision) => revision.version === 1)).toBe(
			false,
		);

		// A metadata-only save advances the version without a revision.
		await env.bridge.upsertRule({
			id: stored.id,
			name: "Renamed elsewhere",
			urlPattern: stored.urlPattern,
			patternType: stored.patternType,
			css: draftCss,
			enabled: true,
		});
		await env.flush();
		const renamed = env.rules()[0] as StyleRule;
		expect(renamed.name).toBe("Renamed elsewhere");
		expect(renamed.version).toBe(22);
		expect(renamed.revisions).toEqual(committed.revisions);
	});
});

describe("offline convergence", () => {
	it("converges offline edits on the reconnect handshake", async () => {
		const env = setup({ rules: [ruleA(), ruleB()] });
		active = env;
		await env.flush();

		// Offline: the socket exists but no connection was established.
		await env.sync.start();
		await env.flush();
		expect(env.sync.connected).toBe(false);
		expect(env.sockets.sockets).toHaveLength(1);

		const offlineCss = "body { color: olive; }";
		const offlined = await env.bridge.upsertRule({
			id: ruleA().id,
			name: "Offline rename",
			urlPattern: ruleA().urlPattern,
			patternType: ruleA().patternType,
			css: offlineCss,
			enabled: true,
		});
		expect(offlined).toMatchObject({ ok: true });
		await env.flush();

		// Local pages already show the committed offline edit.
		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([
			offlineCss,
			ruleB().css,
		]);
		// Nothing was sent while the leader was unreachable.
		expect(env.sockets.latest().sent).toHaveLength(0);

		const stored = env.rules();
		const offlineRule = stored.find((rule) => rule.id === "rule-a");
		expect(offlineRule).toMatchObject({
			css: offlineCss,
			version: 2,
			updatedAt: BASE_TIME + 5_000,
		});

		// Reconnection summarizes the latest records, including the edit.
		env.sockets.latest().open();
		await env.flush();
		env.sockets.latest().receive(summariesMessage([]));
		await env.flush();

		const hello = env.sockets.latest().messagesOfType("extension-hello");
		expect(hello).toHaveLength(1);
		const summaries = hello[0]?.summaries as Array<Record<string, unknown>>;
		expect(summaries).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id: "rule-a", version: 2 }),
				expect.objectContaining({ id: "rule-b", version: 1 }),
			]),
		);

		// The leader asks for the winner and receives the exact record.
		env.sockets.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-request",
			ids: ["rule-a"],
		});
		await env.flush();

		const transfers = env.sockets.latest().messagesOfType("rule-transfer");
		expect(transfers).toHaveLength(1);
		expect(transfers[0]?.rules).toEqual([offlineRule]);
	});
});

describe("connected-only rollback", () => {
	it("refuses an offline revert without local writes", async () => {
		const env = setup({ rules: [ruleA(), ruleB()] });
		active = env;
		await env.flush();

		const refused = await env.bridge.revertRule({ ruleId: ruleA().id });
		expect(refused).toMatchObject({
			ok: false,
			error: { code: USER_CONTROL_ERROR_CODES.bridgeUnavailable },
		});
		if (!refused.ok) {
			expect(refused.error.message).toContain("Connect to the MCP server");
		}

		// Nothing was forwarded, written, or reloaded.
		expect(env.rpc.calls).toHaveLength(0);
		expect(env.chrome.writes).toHaveLength(0);
		expect(env.rules()).toEqual([ruleA(), ruleB()]);
		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([
			ruleA().css,
			ruleB().css,
		]);
	});

	it("forwards a connected revert to /rpc and refreshes pages from the broadcast", async () => {
		const env = setup({ rules: [ruleA(), ruleB()] });
		active = env;
		await env.flush();
		await env.connect();

		// A local CSS change the leader must see before the revert.
		const editedCss = "body { color: crimson; }";
		await env.bridge.upsertRule({
			id: ruleA().id,
			name: ruleA().name,
			urlPattern: ruleA().urlPattern,
			patternType: ruleA().patternType,
			css: editedCss,
			enabled: true,
		});
		await env.flush();
		expect(env.uploads()).toHaveLength(1);

		const writesBeforeRevert = env.chrome.writes.length;
		const reverted = await env.bridge.revertRule({
			ruleId: ruleA().id,
			version: 1,
		});
		expect(reverted).toMatchObject({
			ok: true,
			result: { operation: "revert_rule", ruleId: "rule-a" },
		});
		await env.flush();

		// The injected transport received one validated payload.
		expect(env.rpc.calls).toHaveLength(1);
		const call = env.rpc.calls[0] as RpcCall;
		expect(call.url).toBe(LEADER_RPC_URL);
		expect(call.init.method).toBe("POST");
		expect(call.init.headers["content-type"]).toBe("application/json");
		expect(JSON.parse(call.init.body)).toEqual({
			protocolVersion: PROTOCOL_VERSION,
			operation: "revert_rule",
			params: { id: "rule-a", version: 1 },
		});
		// Pending local uploads reached the leader before the revert request.
		expect(env.rpc.uploadsAtCall).toEqual([1]);

		// Reverting is leader-only: no local record changed yet.
		expect(env.chrome.writes.slice(writesBeforeRevert)).toEqual([]);
		expect(env.rules()[0]).toMatchObject({ css: editedCss, version: 2 });
		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([
			editedCss,
			ruleB().css,
		]);

		// Undo forwards the same operation without a version.
		const undone = await env.bridge.revertRule({ ruleId: ruleA().id });
		expect(undone).toMatchObject({ ok: true });
		expect(JSON.parse(env.rpc.calls[1]?.init.body ?? "")).toEqual({
			protocolVersion: PROTOCOL_VERSION,
			operation: "revert_rule",
			params: { id: "rule-a" },
		});

		// The restored record arrives through the normal broadcast.
		const restored = ruleA({
			version: 3,
			updatedAt: BASE_TIME + 6_000,
			revisions: [
				...ruleA().revisions,
				{
					version: 2,
					createdAt: BASE_TIME + 5_000,
					summary: "Updated CSS",
				},
				{ version: 3, createdAt: BASE_TIME + 6_000 },
			],
		});
		env.sockets.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-update",
			rule: restored,
		});
		await env.flush();

		expect(env.rules()[0]).toEqual(restored);
		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([
			ruleA().css,
			ruleB().css,
		]);
		expect(ownedCss(env.tabs[1] as TabHandle)).toEqual([ruleB().css]);
		expect(env.panelSnapshot().rules[0]).toMatchObject({
			id: "rule-a",
			css: ruleA().css,
			version: 3,
		});

		// The broadcast echo is recognized, so it is not re-uploaded.
		expect(env.uploads()).toHaveLength(1);
	});
});
