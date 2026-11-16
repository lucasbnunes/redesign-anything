/**
 * Popup-to-background-to-content integration tests.
 *
 * One structural `chrome.storage.local` fake is shared by the real
 * `SyncController`, the real user-control controller and dispatcher, the real
 * runtime bridge client, the real Popup adapter and state controller, and two
 * content-script instances in separate happy-dom windows. A Popup action
 * therefore travels the production path and both tabs consume the resulting
 * storage change.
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
import { OWNED_STYLE_SELECTOR } from "../../content/injector";
import {
	type ContentScriptHandle,
	startContentScript,
} from "../../content/startup";
import {
	createUserControlClient,
	type UserControlClient,
} from "../../user-control";
import { UserControlController } from "../../user-control/controller";
import { createUserControlDispatcher } from "../../user-control/dispatch";
import { createChromeUserControlStorage } from "../../user-control/storage";
import {
	createPopupChromeAdapter,
	PAUSED_ORIGINS_STORAGE_KEY,
	RULES_STORAGE_KEY,
} from "../lib/chrome-adapter";
import {
	type PopupState,
	PopupStateController,
	selectMatchingRules,
} from "../lib/popup-state";
import { FakePopupChrome, makeRule } from "./fakes";

const EXTENSION_ID = "extension-id";
const BASE_TIME = 1_700_000_000_000;
const ORIGIN = "https://example.test";
const FIRST_URL = `${ORIGIN}/one`;
const SECOND_URL = `${ORIGIN}/two`;

const popupSender = { id: EXTENSION_ID };

interface TabHandle {
	url: string;
	window: Window;
	handle: ContentScriptHandle;
}

interface Environment {
	chrome: FakeChrome;
	sockets: SocketHarness;
	sync: SyncController;
	runtime: UserControlRuntimeHandle;
	bridge: UserControlClient;
	popupChrome: FakePopupChrome;
	popupState: PopupStateController;
	tabs: TabHandle[];
	flush(): Promise<void>;
	popupSnapshot(): Extract<PopupState, { status: "ready" }>;
	dispose(): void;
}

function popupTransport(chrome: FakeChrome, sender: unknown) {
	return {
		sendMessage: (message: unknown): Promise<unknown> =>
			new Promise((resolve) => {
				chrome.messageEvent.emit(message, sender, resolve);
			}),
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

function setup(options: {
	rules: StyleRule[];
	pausedOrigins?: string[];
}): Environment {
	const chrome = new FakeChrome({
		[RULES_STORAGE_KEY]: options.rules,
		[PAUSED_ORIGINS_STORAGE_KEY]: options.pausedOrigins ?? [],
	});
	const sockets = createSocketHarness();
	const sync = createSyncController({
		chrome,
		createWebSocket: sockets.createWebSocket,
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
	const bridge = createUserControlClient({
		transport: popupTransport(chrome, popupSender),
	});

	const tabs = [startTab(chrome, FIRST_URL), startTab(chrome, SECOND_URL)];

	const popupChrome = new FakePopupChrome({
		tab: { id: 1, active: true, url: FIRST_URL },
		data: chrome.data,
	});
	// The Popup snapshot sees the same writes the content scripts do.
	chrome.storageChange.addListener((changes, areaName) => {
		popupChrome.storageChangeEvent.emit(changes, areaName);
	});

	const popupState = new PopupStateController({
		adapter: createPopupChromeAdapter({ chrome: popupChrome }),
	});
	popupState.start();

	return {
		chrome,
		sockets,
		sync,
		runtime,
		bridge,
		popupChrome,
		popupState,
		tabs,
		async flush() {
			// happy-dom defers its own work to macrotasks, so a zero-delay
			// turn is not enough for the content scripts to converge.
			for (let round = 0; round < 3; round += 1) {
				await new Promise((resolve) => setTimeout(resolve, 5));
			}
		},
		popupSnapshot() {
			const state = popupState.getSnapshot();
			if (state.status !== "ready") {
				throw new Error(`The Popup is ${state.status}`);
			}
			return state;
		},
		dispose() {
			for (const tab of tabs) {
				tab.handle.dispose();
			}
			popupState.dispose();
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

function ruleA(overrides: Partial<StyleRule> = {}): StyleRule {
	return makeRule({
		id: "rule-a",
		name: "Primary redesign",
		urlPattern: "https://example.test/*",
		patternType: "glob",
		css: "body { color: red; }",
		...overrides,
	});
}

function ruleB(overrides: Partial<StyleRule> = {}): StyleRule {
	return makeRule({
		id: "rule-b",
		name: "Secondary redesign",
		urlPattern: "https://example.test/*",
		patternType: "glob",
		css: "body { background: black; }",
		priority: 2,
		...overrides,
	});
}

function summariesMessage(summaries: unknown[]) {
	return {
		protocolVersion: PROTOCOL_VERSION,
		type: "rule-summaries",
		summaries,
	};
}

describe("origin pause across matching tabs", () => {
	it("hot-reloads pause and resume in every tab without a connection", async () => {
		const env = setup({ rules: [ruleA(), ruleB()] });
		active = env;
		await env.flush();

		// Offline: the socket exists but no connection was established.
		await env.sync.start();
		await env.flush();
		expect(env.sync.connected).toBe(false);
		expect(env.sockets.sockets).toHaveLength(1);

		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([
			ruleA().css,
			ruleB().css,
		]);
		expect(ownedCss(env.tabs[1] as TabHandle)).toEqual([
			ruleA().css,
			ruleB().css,
		]);
		expect(env.popupSnapshot()).toMatchObject({
			pausedOrigins: [],
			rules: [ruleA(), ruleB()],
		});

		const paused = await env.bridge.setOriginPaused(ORIGIN, true);
		expect(paused).toMatchObject({
			ok: true,
			result: {
				operation: "set_origin_paused",
				origin: ORIGIN,
				paused: true,
				changed: true,
			},
		});
		await env.flush();

		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([]);
		expect(ownedCss(env.tabs[1] as TabHandle)).toEqual([]);
		expect(env.chrome.data[PAUSED_ORIGINS_STORAGE_KEY]).toEqual([ORIGIN]);
		// Rule records are untouched by the master toggle.
		expect(env.chrome.data[RULES_STORAGE_KEY]).toEqual([ruleA(), ruleB()]);
		// The rules stay listed while the origin is paused.
		expect(env.popupSnapshot()).toMatchObject({
			pausedOrigins: [ORIGIN],
			rules: [ruleA(), ruleB()],
		});
		expect(env.sync.connected).toBe(false);

		const resumed = await env.bridge.setOriginPaused(ORIGIN, false);
		expect(resumed).toMatchObject({ ok: true });
		await env.flush();

		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([
			ruleA().css,
			ruleB().css,
		]);
		expect(ownedCss(env.tabs[1] as TabHandle)).toEqual([
			ruleA().css,
			ruleB().css,
		]);
		expect(env.chrome.data[PAUSED_ORIGINS_STORAGE_KEY]).toEqual([]);
		expect(env.popupSnapshot()).toMatchObject({ pausedOrigins: [] });
	});
});

describe("rule enablement across matching tabs", () => {
	it("removes and restores one rule's CSS in both tabs offline", async () => {
		const env = setup({ rules: [ruleA(), ruleB()] });
		active = env;
		await env.flush();

		const disabled = await env.bridge.setRuleEnabled("rule-a", false);
		expect(disabled).toMatchObject({
			ok: true,
			result: {
				operation: "set_rule_enabled",
				ruleId: "rule-a",
				enabled: false,
				changed: true,
			},
		});
		await env.flush();

		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([ruleB().css]);
		expect(ownedCss(env.tabs[1] as TabHandle)).toEqual([ruleB().css]);

		const stored = env.chrome.data[RULES_STORAGE_KEY] as StyleRule[];
		expect(stored[0]).toMatchObject({
			id: "rule-a",
			enabled: false,
			version: 2,
			updatedAt: BASE_TIME + 5_000,
		});
		// CSS, priority, and revision history are unchanged.
		expect(stored[0]?.css).toBe(ruleA().css);
		expect(stored[0]?.revisions).toEqual(ruleA().revisions);
		expect(stored[1]).toEqual(ruleB());

		// The Popup lists the disabled rule and reflects the committed value.
		const snapshot = env.popupSnapshot();
		expect(snapshot.rules[0]).toMatchObject({
			id: "rule-a",
			enabled: false,
			version: 2,
		});

		const enabled = await env.bridge.setRuleEnabled("rule-a", true);
		expect(enabled).toMatchObject({ ok: true });
		await env.flush();

		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([
			ruleA().css,
			ruleB().css,
		]);
		expect(ownedCss(env.tabs[1] as TabHandle)).toEqual([
			ruleA().css,
			ruleB().css,
		]);
	});

	it("applies to the latest record without restoring unrelated rules", async () => {
		const env = setup({ rules: [ruleA(), ruleB()] });
		active = env;
		await env.flush();

		// Another extension actor updates the unrelated rule after the Popup
		// displayed its snapshot.
		const externalB = ruleB({ name: "Renamed elsewhere", version: 9 });
		env.chrome.setExternal({
			[RULES_STORAGE_KEY]: [ruleA(), externalB],
		});
		await env.flush();
		expect(env.popupSnapshot().rules[1]).toEqual(externalB);

		await env.bridge.setRuleEnabled("rule-a", false);
		await env.flush();

		const stored = env.chrome.data[RULES_STORAGE_KEY] as StyleRule[];
		expect(stored[1]).toEqual(externalB);
		expect(stored[0]).toMatchObject({ id: "rule-a", enabled: false });
		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([externalB.css]);
	});
});

describe("reconnection synchronization", () => {
	it("uploads an offline enabled change and keeps a tombstone deleted", async () => {
		const tombstone = ruleB({
			deletedAt: BASE_TIME + 1_000,
			version: 3,
			updatedAt: BASE_TIME + 1_000,
		});
		const env = setup({ rules: [ruleA(), tombstone] });
		active = env;
		await env.flush();

		// Offline: nothing has been sent to a leader.
		await env.sync.start();
		await env.flush();
		expect(env.sockets.latest().sent).toHaveLength(0);
		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([ruleA().css]);

		const toggled = await env.bridge.setRuleEnabled("rule-a", false);
		expect(toggled).toMatchObject({ ok: true });
		const rejected = await env.bridge.setRuleEnabled("rule-b", true);
		expect(rejected).toMatchObject({
			ok: false,
			error: { code: "rule_deleted" },
		});
		await env.flush();

		const stored = env.chrome.data[RULES_STORAGE_KEY] as StyleRule[];
		expect(stored[0]).toMatchObject({
			id: "rule-a",
			enabled: false,
			version: 2,
		});
		expect(stored[1]?.deletedAt).toBe(BASE_TIME + 1_000);
		expect(stored).toHaveLength(2);
		// Only the enabled change wrote storage; the tombstone was rejected.
		expect(env.chrome.writes.map((write) => Object.keys(write))).toEqual([
			[RULES_STORAGE_KEY],
		]);
		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([]);
		expect(ownedCss(env.tabs[1] as TabHandle)).toEqual([]);

		// Reconnection summarizes both records, including the tombstone.
		env.sockets.latest().open();
		await env.flush();
		env.sockets.latest().receive(summariesMessage([]));
		await env.flush();

		const hello = env.sockets.latest().messagesOfType("extension-hello");
		expect(hello).toHaveLength(1);
		const summaries = hello[0]?.summaries as Array<Record<string, unknown>>;
		expect(summaries).toHaveLength(2);
		expect(summaries).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					id: "rule-a",
					version: 2,
				}),
				expect.objectContaining({
					id: "rule-b",
					version: 3,
				}),
			]),
		);

		// The leader requests the enabled change and receives the exact record.
		env.sockets.latest().receive({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-request",
			ids: ["rule-a"],
		});
		await env.flush();

		const transfers = env.sockets.latest().messagesOfType("rule-transfer");
		expect(transfers).toHaveLength(1);
		const transferred = (transfers[0]?.rules ?? []) as StyleRule[];
		expect(transferred).toEqual([stored[0]]);
		expect(transferred[0]?.enabled).toBe(false);

		// The tombstone remains stored, deleted, and listed nowhere.
		expect((env.chrome.data[RULES_STORAGE_KEY] as StyleRule[])[1]).toEqual(
			tombstone,
		);
		expect(
			selectMatchingRules(env.popupSnapshot().rules, FIRST_URL).map(
				(rule) => rule.id,
			),
		).toEqual(["rule-a"]);
	});
});

describe("existing behavior", () => {
	it("does not answer or mutate for unrelated runtime messages", async () => {
		const env = setup({ rules: [ruleA()] });
		active = env;
		await env.flush();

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
		expect(ownedCss(env.tabs[0] as TabHandle)).toEqual([ruleA().css]);
	});
});
