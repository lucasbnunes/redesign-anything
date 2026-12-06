/**
 * Process-role coordination: leader ownership, follower forwarding, and
 * jittered active failover.
 *
 * The process that binds the loopback bridge owns durable state. Every other
 * process forwards MCP operations to the leader and keeps a persistent
 * `/follower` socket. When that socket closes unexpectedly, each follower
 * waits a random jitter and tries to bind; one wins and loads storage and the
 * watcher before serving, while the losers reconnect as followers.
 */
import type {
	CaptureScreenshotParams,
	CaptureScreenshotResult,
	GetComputedStylesParams,
	GetComputedStylesResult,
	InspectDomParams,
	InspectDomResult,
	ListTabsParams,
	ListTabsResult,
	RuleSummary,
	StyleRule,
} from "@redesign-anything/shared";
import type { RuleApplication } from "./application.js";
import {
	createFetchRpcSend,
	createFollowerApplication,
} from "./application.js";
import {
	BRIDGE_HOST,
	DEFAULT_BRIDGE_PORT,
	isAddressInUseError,
	LoopbackBridge,
} from "./bridge.js";
import { FollowerConnection } from "./follower.js";
import type { LeaderResources } from "./leader.js";
import { openLeaderResources } from "./leader.js";
import type {
	DeleteRuleInput,
	ListRulesQuery,
	PatchRuleCssInput,
	RevertRuleInput,
	ToggleRuleInput,
	UpsertRuleInput,
} from "./service.js";
import type { RuleStorage } from "./storage.js";
import type { TimerApi } from "./timers.js";
import { systemTimers } from "./timers.js";
import type { ExternalStylesheetEdit, StylesheetWatcher } from "./watcher.js";

/** The role this process currently performs. */
export type RuleServerRole = "leader" | "follower";

/**
 * Default election delay: random 50–200 ms, as required by the spec.
 */
export function defaultElectionJitterMs(): number {
	return 50 + Math.floor(Math.random() * 151);
}

/**
 * Options accepted by {@link RuleServerRuntime.start}.
 */
export interface RuleServerRuntimeOptions {
	dataDir: string;
	/** Bridge port. Defaults to 43120; tests inject ephemeral ports. */
	port?: number;
	/** Per-file watcher debounce override, mainly for tests. */
	debounceMs?: number;
	/** Application-level keep-alive interval. */
	keepAliveIntervalMs?: number;
	/** Scheduler used for keep-alive and election delays. */
	timers?: TimerApi;
	/** Bounded RPC and WebSocket payload size. */
	maxBodyBytes?: number;
	/** Bounded browser response size enforced by the leader broker. */
	maxBrowserResponseBytes?: number;
	/** Bound for one in-flight browser call. */
	browserRequestTimeoutMs?: number;
	/** Override for the random election delay, mainly for tests. */
	electionJitterMs?: () => number;
	onCommitted?: (rule: StyleRule) => void | Promise<void>;
	onExternalEdit?: (
		edit: ExternalStylesheetEdit,
		storage: RuleStorage,
	) => void | Promise<void>;
	onExternalDelete?: (
		ruleId: string,
		storage: RuleStorage,
	) => void | Promise<void>;
}

/**
 * The application proxy returned to MCP.
 *
 * A role change swaps the delegate without replacing the object the stdio
 * server already holds.
 */
interface SwitchableApplication extends RuleApplication {
	setTarget(application: RuleApplication): void;
}

function createSwitchableApplication(
	initial: RuleApplication,
): SwitchableApplication {
	let target = initial;
	return {
		setTarget: (application) => {
			target = application;
		},
		listRules: (input: ListRulesQuery): Promise<RuleSummary[]> =>
			target.listRules(input),
		getRule: (input: { id: string }): Promise<StyleRule> =>
			target.getRule(input),
		upsertRule: (input: UpsertRuleInput): Promise<StyleRule> =>
			target.upsertRule(input),
		patchRuleCss: (input: PatchRuleCssInput): Promise<StyleRule> =>
			target.patchRuleCss(input),
		toggleRule: (input: ToggleRuleInput): Promise<StyleRule> =>
			target.toggleRule(input),
		deleteRule: (input: DeleteRuleInput): Promise<StyleRule> =>
			target.deleteRule(input),
		revertRule: (input: RevertRuleInput): Promise<StyleRule> =>
			target.revertRule(input),
		previewRule: (input) => target.previewRule(input),
		listTabs: (input: ListTabsParams): Promise<ListTabsResult> =>
			target.listTabs(input),
		inspectDom: (input: InspectDomParams): Promise<InspectDomResult> =>
			target.inspectDom(input),
		getComputedStyles: (
			input: GetComputedStylesParams,
		): Promise<GetComputedStylesResult> => target.getComputedStyles(input),
		captureScreenshot: (
			input: CaptureScreenshotParams,
		): Promise<CaptureScreenshotResult> => target.captureScreenshot(input),
	};
}

/** An application that always fails because no role was installed. */
const uninitializedApplication: RuleApplication = {
	listRules: async () => {
		throw new Error("Rule server role is not initialized");
	},
	getRule: async () => {
		throw new Error("Rule server role is not initialized");
	},
	upsertRule: async () => {
		throw new Error("Rule server role is not initialized");
	},
	patchRuleCss: async () => {
		throw new Error("Rule server role is not initialized");
	},
	toggleRule: async () => {
		throw new Error("Rule server role is not initialized");
	},
	deleteRule: async () => {
		throw new Error("Rule server role is not initialized");
	},
	revertRule: async () => {
		throw new Error("Rule server role is not initialized");
	},
	previewRule: async () => {
		throw new Error("Rule server role is not initialized");
	},
	listTabs: async () => {
		throw new Error("Rule server role is not initialized");
	},
	inspectDom: async () => {
		throw new Error("Rule server role is not initialized");
	},
	getComputedStyles: async () => {
		throw new Error("Rule server role is not initialized");
	},
	captureScreenshot: async () => {
		throw new Error("Rule server role is not initialized");
	},
};

/**
 * One coordinated MCP process.
 */
export class RuleServerRuntime {
	readonly #options: RuleServerRuntimeOptions;
	readonly #timers: TimerApi;
	readonly #application: SwitchableApplication;

	#role: RuleServerRole = "follower";
	#bridge: LoopbackBridge | undefined;
	#resources: LeaderResources | undefined;
	#connection: FollowerConnection | undefined;
	#closed = false;

	#electionPending = false;
	#electionTimer: unknown = null;
	#generation = 0;

	private constructor(options: RuleServerRuntimeOptions) {
		this.#options = options;
		this.#timers = options.timers ?? systemTimers;
		this.#application = createSwitchableApplication(uninitializedApplication);
	}

	/**
	 * Start as leader when the port is free, otherwise as a follower.
	 *
	 * A bind error other than `EADDRINUSE` rejects and stays fatal.
	 */
	static async start(
		options: RuleServerRuntimeOptions,
	): Promise<RuleServerRuntime> {
		const runtime = new RuleServerRuntime(options);
		await runtime.#start();
		return runtime;
	}

	/** The current role. */
	get role(): RuleServerRole {
		return this.#role;
	}

	/** The bound port, or the configured port while following. */
	get port(): number {
		return this.#bridge?.port ?? this.#options.port ?? DEFAULT_BRIDGE_PORT;
	}

	/** The data directory this process was started for. */
	get dataDir(): string {
		return this.#options.dataDir;
	}

	/** The current leader store, only while leading. */
	get storage(): RuleStorage | undefined {
		return this.#resources?.storage;
	}

	/** The current leader rule service, only while leading. */
	get service(): LeaderResources["service"] | undefined {
		return this.#resources?.service;
	}

	/** The current leader watcher, only while leading. */
	get watcher(): StylesheetWatcher | undefined {
		return this.#resources?.watcher;
	}

	/** The bound bridge, only while leading. */
	get bridge(): LoopbackBridge | undefined {
		return this.#bridge;
	}

	/** Whether this follower currently has an open `/follower` socket. */
	get followerConnected(): boolean {
		return this.#connection?.connected ?? false;
	}

	/** The stable application proxy MCP tools call. */
	get application(): RuleApplication {
		return this.#application;
	}

	/** Stop the bridge or follower socket and release leader resources. */
	async close(): Promise<void> {
		if (this.#closed) {
			return;
		}
		this.#closed = true;
		this.#generation += 1;
		if (this.#electionTimer !== null) {
			this.#timers.clearTimeout(this.#electionTimer);
			this.#electionTimer = null;
		}
		this.#electionPending = false;

		const connection = this.#connection;
		this.#connection = undefined;
		connection?.stop();

		const bridge = this.#bridge;
		this.#bridge = undefined;
		const resources = this.#resources;
		this.#resources = undefined;
		if (bridge !== undefined) {
			await bridge.close();
		}
		if (resources !== undefined) {
			await resources.close();
		}
	}

	async #start(): Promise<void> {
		const bridge = this.#createBridge();
		try {
			await bridge.listen();
		} catch (error) {
			await bridge.close();
			if (!isAddressInUseError(error)) {
				throw error;
			}
			this.#startFollower();
			return;
		}

		try {
			await this.#adoptLeader(bridge);
		} catch (error) {
			await bridge.close();
			throw error;
		}
	}

	#createBridge(): LoopbackBridge {
		return new LoopbackBridge({
			port: this.#options.port ?? DEFAULT_BRIDGE_PORT,
			...(this.#options.maxBodyBytes === undefined
				? {}
				: { maxBodyBytes: this.#options.maxBodyBytes }),
			...(this.#options.maxBrowserResponseBytes === undefined
				? {}
				: { maxBrowserResponseBytes: this.#options.maxBrowserResponseBytes }),
			...(this.#options.browserRequestTimeoutMs === undefined
				? {}
				: { browserRequestTimeoutMs: this.#options.browserRequestTimeoutMs }),
			...(this.#options.keepAliveIntervalMs === undefined
				? {}
				: { keepAliveIntervalMs: this.#options.keepAliveIntervalMs }),
			timers: this.#timers,
		});
	}

	/**
	 * Load the durable store and begin serving as leader.
	 *
	 * The follower socket is stopped only after storage, the watcher, and the
	 * bridge context are ready, so a failed adoption can fall back safely.
	 */
	async #adoptLeader(bridge: LoopbackBridge): Promise<void> {
		const resources = await openLeaderResources({
			dataDir: this.#options.dataDir,
			browser: bridge.browser,
			...(this.#options.debounceMs === undefined
				? {}
				: { debounceMs: this.#options.debounceMs }),
			...(this.#options.onExternalEdit === undefined
				? {}
				: { onExternalEdit: this.#options.onExternalEdit }),
			...(this.#options.onExternalDelete === undefined
				? {}
				: { onExternalDelete: this.#options.onExternalDelete }),
			onCommittedRule: async (rule) => {
				await this.#options.onCommitted?.(rule);
				bridge.broadcastRule(rule);
			},
		});

		bridge.attach({ application: resources.application, sync: resources.sync });

		const connection = this.#connection;
		this.#connection = undefined;
		connection?.stop();

		this.#resources = resources;
		this.#bridge = bridge;
		this.#application.setTarget(resources.application);
		this.#role = "leader";
	}

	#startFollower(): void {
		this.#role = "follower";
		const port = this.#options.port ?? DEFAULT_BRIDGE_PORT;
		this.#application.setTarget(
			createFollowerApplication(
				createFetchRpcSend(`http://${BRIDGE_HOST}:${port}/rpc`),
			),
		);

		const connection = new FollowerConnection({
			url: `ws://${BRIDGE_HOST}:${port}/follower`,
			onClose: () => {
				this.#handleFollowerClose();
			},
			...(this.#options.keepAliveIntervalMs === undefined
				? {}
				: { keepAliveIntervalMs: this.#options.keepAliveIntervalMs }),
			timers: this.#timers,
		});
		this.#connection = connection;
		connection.start();
	}

	#handleFollowerClose(): void {
		if (this.#closed || this.#role !== "follower") {
			return;
		}
		this.#scheduleElection();
	}

	#scheduleElection(): void {
		if (this.#closed || this.#electionPending) {
			return;
		}
		this.#electionPending = true;
		this.#generation += 1;
		const generation = this.#generation;
		const delay = (this.#options.electionJitterMs ?? defaultElectionJitterMs)();
		this.#electionTimer = this.#timers.setTimeout(() => {
			this.#electionTimer = null;
			this.#electionPending = false;
			if (this.#closed || generation !== this.#generation) {
				return;
			}
			void this.#attemptElection();
		}, delay);
	}

	async #attemptElection(): Promise<void> {
		if (this.#closed || this.#role !== "follower") {
			return;
		}

		const bridge = this.#createBridge();
		try {
			await bridge.listen();
		} catch {
			await bridge.close();
			if (this.#closed) {
				return;
			}
			// Losing the election (or a leader still restarting) returns to
			// follower mode; the persistent socket keeps retrying.
			this.#reconnectFollower();
			return;
		}

		try {
			await this.#adoptLeader(bridge);
		} catch {
			await bridge.close();
			if (this.#closed) {
				return;
			}
			this.#reconnectFollower();
		}
	}

	#reconnectFollower(): void {
		if (this.#closed || this.#role !== "follower") {
			return;
		}
		const connection = this.#connection;
		if (connection === undefined) {
			this.#startFollower();
			return;
		}
		connection.start();
	}
}
