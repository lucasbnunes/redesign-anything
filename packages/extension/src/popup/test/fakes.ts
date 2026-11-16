/**
 * Structural fakes for Popup tests.
 *
 * The fakes implement only the adapter and bridge interfaces the Popup
 * consumes. They store no Chrome API and no DOM, so adapter, controller,
 * component, and integration tests exercise the same code the built Popup
 * runs.
 */
import type { StyleRule } from "@redesign-anything/shared";
import {
	USER_CONTROL_RESPONSE_TYPE,
	type UserControlClient,
	type UserControlResponse,
} from "../../user-control";
import { USER_CONTROL_ERROR_CODES } from "../../user-control/contract";
import type {
	PopupChromeLike,
	PopupChromeSnapshot,
	PopupTabActivatedInfo,
	PopupTabChangeInfo,
	PopupTabLike,
	PopupTabsQuery,
} from "../lib/chrome-adapter";

/** A minimal extension event with listener bookkeeping. */
export class FakePopupEvent<TArgs extends unknown[]> {
	readonly listeners: Array<(...args: TArgs) => void> = [];

	readonly addListener = (listener: (...args: TArgs) => void): void => {
		this.listeners.push(listener);
	};

	readonly removeListener = (listener: (...args: TArgs) => void): void => {
		const index = this.listeners.indexOf(listener);
		if (index >= 0) {
			this.listeners.splice(index, 1);
		}
	};

	emit(...args: TArgs): void {
		for (const listener of [...this.listeners]) {
			listener(...args);
		}
	}
}

/** Construction options for {@link FakePopupChrome}. */
export interface FakePopupChromeOptions {
	/** The tab the next query returns; `null` means no active tab. */
	tab?: PopupTabLike | null;
	/** The backing storage object, shared with a background fake. */
	data?: Record<string, unknown>;
	/** Fail the next tab query with this error. */
	queryError?: string;
	/** Fail the next storage read with this error. */
	storageError?: string;
}

/**
 * An in-memory Popup `chrome` surface.
 *
 * `tab` can be replaced between reads to model activation and navigation.
 * Every event is emitted manually so a test decides exactly when a refresh
 * starts.
 */
export class FakePopupChrome implements PopupChromeLike {
	data: Record<string, unknown>;
	tab: PopupTabLike | null;
	queryError: string | null;
	storageError: string | null;

	/** Every tab query the adapter sent, in order. */
	readonly queries: PopupTabsQuery[] = [];

	/** Every Side Panel request the adapter sent, in order. */
	readonly sidePanelCalls: number[] = [];

	/** When set, `sidePanel.open` rejects with this error. */
	sidePanelError: string | null = null;

	readonly storageChangeEvent = new FakePopupEvent<
		[Record<string, { newValue?: unknown; oldValue?: unknown }>, string]
	>();
	readonly tabActivatedEvent = new FakePopupEvent<[PopupTabActivatedInfo]>();
	readonly tabUpdatedEvent = new FakePopupEvent<
		[number, PopupTabChangeInfo, PopupTabLike]
	>();

	readonly tabs: PopupChromeLike["tabs"];
	readonly storage: PopupChromeLike["storage"];
	readonly sidePanel: NonNullable<PopupChromeLike["sidePanel"]>;

	constructor(options: FakePopupChromeOptions = {}) {
		this.tab = options.tab ?? null;
		this.data = options.data ?? {};
		this.queryError = options.queryError ?? null;
		this.storageError = options.storageError ?? null;

		this.tabs = {
			query: async (query) => {
				this.queries.push(query);
				if (this.queryError !== null) {
					throw new Error(this.queryError);
				}
				return this.tab === null ? [] : [this.tab];
			},
			onActivated: this.tabActivatedEvent,
			onUpdated: this.tabUpdatedEvent,
		};

		this.storage = {
			local: {
				get: async (keys) => {
					if (this.storageError !== null) {
						throw new Error(this.storageError);
					}
					const result: Record<string, unknown> = {};
					for (const key of keys) {
						if (key in this.data) {
							result[key] = this.data[key];
						}
					}
					return result;
				},
			},
			onChanged: this.storageChangeEvent,
		};

		this.sidePanel = {
			open: async ({ tabId }) => {
				this.sidePanelCalls.push(tabId);
				if (this.sidePanelError !== null) {
					throw new Error(this.sidePanelError);
				}
			},
		};
	}

	/** Replace the active tab and emit the matching activation event. */
	activate(tab: PopupTabLike | null): void {
		this.tab = tab;
		this.tabActivatedEvent.emit({ tabId: tab?.id ?? -1 });
	}

	/** Emit a storage change without changing the backing data. */
	emitStorageChange(
		changes: Record<string, { newValue?: unknown; oldValue?: unknown }>,
		areaName = "local",
	): void {
		this.storageChangeEvent.emit(changes, areaName);
	}

	/** Write data and emit the change the way another actor would. */
	setExternal(items: Record<string, unknown>): void {
		const changes: Record<string, { newValue?: unknown }> = {};
		for (const [key, value] of Object.entries(items)) {
			this.data[key] = value;
			changes[key] = { newValue: value };
		}
		this.emitStorageChange(changes);
	}

	/** The number of registered listeners on every event. */
	get listenerCount(): number {
		return (
			this.storageChangeEvent.listeners.length +
			this.tabActivatedEvent.listeners.length +
			this.tabUpdatedEvent.listeners.length
		);
	}
}

/** One recorded bridge call. */
export interface FakeBridgeCalls {
	status: number;
	reconnect: number;
	origins: Array<{ origin: string; paused: boolean }>;
	rules: Array<{ ruleId: string; enabled: boolean }>;
}

/**
 * A scriptable user-control bridge.
 *
 * Handlers decide timing and outcome, so a test can hold a response open and
 * assert that the interface waits for the committed result.
 */
export class FakeUserControlBridge implements UserControlClient {
	statusHandler: () => Promise<UserControlResponse>;
	reconnectHandler: () => Promise<UserControlResponse>;
	originHandler: (
		origin: string,
		paused: boolean,
	) => Promise<UserControlResponse>;
	ruleHandler: (
		ruleId: string,
		enabled: boolean,
	) => Promise<UserControlResponse>;

	readonly calls: FakeBridgeCalls = {
		status: 0,
		reconnect: 0,
		origins: [],
		rules: [],
	};

	constructor() {
		this.statusHandler = async () => connectionStatusResponse(false);
		this.reconnectHandler = async () => reconnectResponse(false);
		this.originHandler = async (origin, paused) =>
			setOriginPausedResponse(origin, paused);
		this.ruleHandler = async (ruleId, enabled) =>
			setRuleEnabledResponse(ruleId, enabled);
	}

	connectionStatus(): Promise<UserControlResponse> {
		this.calls.status += 1;
		return this.statusHandler();
	}

	reconnect(): Promise<UserControlResponse> {
		this.calls.reconnect += 1;
		return this.reconnectHandler();
	}

	setOriginPaused(
		origin: string,
		paused: boolean,
	): Promise<UserControlResponse> {
		this.calls.origins.push({ origin, paused });
		return this.originHandler(origin, paused);
	}

	setRuleEnabled(
		ruleId: string,
		enabled: boolean,
	): Promise<UserControlResponse> {
		this.calls.rules.push({ ruleId, enabled });
		return this.ruleHandler(ruleId, enabled);
	}

	/**
	 * The Popup never creates or deletes rules; the side panel does. The fake
	 * still satisfies the shared client so both surfaces use one interface.
	 */
	upsertRule(): Promise<UserControlResponse> {
		return Promise.resolve(failureResponse());
	}

	/** The Popup never deletes rules; see {@link upsertRule}. */
	deleteRule(): Promise<UserControlResponse> {
		return Promise.resolve(failureResponse());
	}

	/** The Popup never reverts rules; see {@link upsertRule}. */
	revertRule(): Promise<UserControlResponse> {
		return Promise.resolve(failureResponse());
	}

	request(): Promise<UserControlResponse> {
		return Promise.resolve(failureResponse());
	}
}

/** A settled value, or a promise the test settles later. */
export interface Deferred<T> {
	promise: Promise<T>;
	resolve(value: T): void;
	reject(error: unknown): void;
}

/** Create a manually settled promise. */
export function deferred<T>(): Deferred<T> {
	let resolveValue!: (value: T) => void;
	let rejectValue!: (error: unknown) => void;
	const promise = new Promise<T>((resolve, reject) => {
		resolveValue = resolve;
		rejectValue = reject;
	});
	return { promise, resolve: resolveValue, reject: rejectValue };
}

/**
 * An adapter whose reads are settled by the test.
 *
 * This is the only way to model a slow prior-tab read: the fake records each
 * request and the test resolves them out of order.
 */
export class ScriptedPopupAdapter {
	readonly reads: Array<Deferred<PopupChromeSnapshot>> = [];
	readonly sidePanelCalls: number[] = [];
	sidePanelError: string | null = null;

	#listeners = new Set<() => void>();
	#unsubscribeCount = 0;

	read(): Promise<PopupChromeSnapshot> {
		const read = deferred<PopupChromeSnapshot>();
		this.reads.push(read);
		return read.promise;
	}

	subscribe(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#unsubscribeCount += 1;
			this.#listeners.delete(listener);
		};
	}

	/** Fire every subscription, as a storage or tab event would. */
	emit(): void {
		for (const listener of [...this.#listeners]) {
			listener();
		}
	}

	get listenerCount(): number {
		return this.#listeners.size;
	}

	/** How often a subscription cleanup ran. */
	get unsubscribeCount(): number {
		return this.#unsubscribeCount;
	}

	async openSidePanel(tabId: number): Promise<void> {
		this.sidePanelCalls.push(tabId);
		if (this.sidePanelError !== null) {
			throw new Error(this.sidePanelError);
		}
	}
}

/** A successful connection-status reply. */
export function connectionStatusResponse(
	connected: boolean,
): UserControlResponse {
	return {
		type: USER_CONTROL_RESPONSE_TYPE,
		requestId: "test-request",
		ok: true,
		result: { operation: "connection_status", connected },
	};
}

/** A successful reconnect reply. */
export function reconnectResponse(connected: boolean): UserControlResponse {
	return {
		type: USER_CONTROL_RESPONSE_TYPE,
		requestId: "test-request",
		ok: true,
		result: { operation: "reconnect", connected },
	};
}

/** A successful origin pause reply. */
export function setOriginPausedResponse(
	origin: string,
	paused: boolean,
	changed = true,
): UserControlResponse {
	return {
		type: USER_CONTROL_RESPONSE_TYPE,
		requestId: "test-request",
		ok: true,
		result: { operation: "set_origin_paused", origin, paused, changed },
	};
}

/** A successful rule enablement reply. */
export function setRuleEnabledResponse(
	ruleId: string,
	enabled: boolean,
	changed = true,
): UserControlResponse {
	return {
		type: USER_CONTROL_RESPONSE_TYPE,
		requestId: "test-request",
		ok: true,
		result: { operation: "set_rule_enabled", ruleId, enabled, changed },
	};
}

/** A bounded bridge failure reply. */
export function failureResponse(
	code: string = USER_CONTROL_ERROR_CODES.bridgeUnavailable,
	message = "The background could not be reached",
): UserControlResponse {
	return {
		type: USER_CONTROL_RESPONSE_TYPE,
		requestId: "test-request",
		ok: false,
		error: { code, message },
	};
}

/** Build one valid stored rule. */
export function makeRule(overrides: Partial<StyleRule> = {}): StyleRule {
	return {
		id: "rule-a",
		name: "Fixture rule",
		urlPattern: "https://example.test/*",
		patternType: "glob",
		css: "body { color: red; }",
		enabled: true,
		version: 1,
		updatedAt: 1_700_000_000_000,
		revisions: [{ version: 1, createdAt: 1_700_000_000_000 }],
		...overrides,
	};
}
