/**
 * Serialized user-control mutations over extension storage.
 *
 * Content scripts and the Popup send intents, never arrays: every action
 * queued here re-reads the latest storage inside its own turn and writes
 * only the key it owns. A stale sender snapshot therefore cannot overwrite
 * unrelated records, and a failed write leaves the previous state intact
 * without blocking later queued actions.
 */
import {
	createRuleRevision,
	nextRuleTimestamp,
	normalizeCssNewlines,
	PROTOCOL_VERSION,
	RpcRequestSchema,
	RpcResponseSchema,
	type StyleRule,
	withCssRevision,
} from "@redesign-anything/shared";
import type { SyncFlushResult } from "../background/sync-controller";
import {
	type DeleteRuleResult,
	HttpOriginSchema,
	type RevertRuleParams,
	type RevertRuleResult,
	type SetOriginPausedResult,
	type SetRuleEnabledResult,
	type UpsertRuleParams,
	type UpsertRuleResult,
	UserControlRuleIdSchema,
	UserControlRuleVersionSchema,
} from "./contract";
import { USER_CONTROL_ERROR_CODES, UserControlError } from "./errors";
import { isPatternValid } from "./pattern";
import { LEADER_RPC_URL, type RpcFetch, systemRpcFetch } from "./rpc";
import type { UserControlState, UserControlStorage } from "./storage";

/** The wall clock the controller reads for monotonic timestamps. */
export interface UserControlClock {
	now(): number;
}

/** The system clock, resolved lazily so tests can control it. */
export const systemUserControlClock: UserControlClock = {
	now() {
		return Date.now();
	},
};

/** Construction options for {@link UserControlController}. */
export interface UserControlControllerOptions {
	storage: UserControlStorage;
	clock?: UserControlClock;
	/** Override the generated rule ID source in tests. */
	createRuleId?: () => string;
	/** Gates leader-only operations; omitted fails closed. */
	connection?: RevertConnection;
	/** Drains pending local uploads before a leader-only operation. */
	flushSource?: RevertFlushSource;
	/** Override the loopback RPC transport in tests. */
	rpcFetch?: RpcFetch;
	/** Override the loopback RPC endpoint in tests. */
	rpcUrl?: string;
}

/** The connection state a leader-only operation requires. */
export interface RevertConnection {
	status(): boolean;
}

/** The pending-upload surface a leader-only operation drains first. */
export interface RevertFlushSource {
	flush(): Promise<SyncFlushResult>;
}

/** The fail-closed connection used when the background injects none. */
const offlineConnection: RevertConnection = {
	status() {
		return false;
	},
};

/** The fail-closed flush used when the background injects none. */
const unavailableFlush: RevertFlushSource = {
	async flush() {
		return {
			ok: false,
			reason: "disconnected",
			message: "The extension is not connected to the leader",
		};
	},
};

/**
 * Map a leader rule error code to the user-control vocabulary.
 *
 * Codes the leader might add later still fail bounded as `rpc_failed`, so an
 * unknown value can never leak into the response unlabelled.
 */
const REVERT_ERROR_CODES: Readonly<Record<string, string>> = {
	rule_not_found: USER_CONTROL_ERROR_CODES.ruleNotFound,
	rule_deleted: USER_CONTROL_ERROR_CODES.ruleDeleted,
	revision_not_found: USER_CONTROL_ERROR_CODES.revisionNotFound,
	no_previous_revision: USER_CONTROL_ERROR_CODES.noPreviousRevision,
	invalid_params: USER_CONTROL_ERROR_CODES.invalidRequest,
	invalid_request: USER_CONTROL_ERROR_CODES.invalidRequest,
};

function revertErrorCode(code: string): string {
	return REVERT_ERROR_CODES[code] ?? USER_CONTROL_ERROR_CODES.rpcFailed;
}

/** Map a flush failure to the user-control error the caller sees. */
function flushErrorCode(
	reason: Extract<SyncFlushResult, { ok: false }>["reason"],
): string {
	switch (reason) {
		case "disconnected":
			return USER_CONTROL_ERROR_CODES.bridgeUnavailable;
		case "storage_failed":
			return USER_CONTROL_ERROR_CODES.storageFailed;
		case "send_failed":
			return USER_CONTROL_ERROR_CODES.rpcFailed;
	}
}

/** Generate a rule ID that stays unique across replicas. */
function defaultRuleId(): string {
	const crypto = globalThis.crypto;
	if (typeof crypto?.randomUUID === "function") {
		return crypto.randomUUID();
	}
	return `rule-${Date.now().toString(36)}-${Math.random()
		.toString(36)
		.slice(2, 12)}`;
}

/**
 * Apply validated user intents to the stored rule replica.
 *
 * The controller holds no snapshot of its own. Each queued action reads the
 * current state after the previous action settled, so concurrent senders
 * observe and preserve each other's committed changes.
 */
export class UserControlController {
	readonly #storage: UserControlStorage;
	readonly #clock: UserControlClock;
	readonly #createRuleId: () => string;
	readonly #connection: RevertConnection;
	readonly #flushSource: RevertFlushSource;
	readonly #rpcFetch: RpcFetch;
	readonly #rpcUrl: string;

	/** Resolves when every action queued so far has settled. */
	#tail: Promise<void> = Promise.resolve();

	constructor(options: UserControlControllerOptions) {
		this.#storage = options.storage;
		this.#clock = options.clock ?? systemUserControlClock;
		this.#createRuleId = options.createRuleId ?? defaultRuleId;
		this.#connection = options.connection ?? offlineConnection;
		this.#flushSource = options.flushSource ?? unavailableFlush;
		this.#rpcFetch = options.rpcFetch ?? systemRpcFetch;
		this.#rpcUrl = options.rpcUrl ?? LEADER_RPC_URL;
	}

	/**
	 * Add or remove one exact origin in `pausedOrigins`.
	 *
	 * A request that already matches storage is a successful no-op with no
	 * write. Otherwise the target entry appears exactly once and every other
	 * stored entry is preserved in order.
	 */
	setOriginPaused(
		origin: string,
		paused: boolean,
	): Promise<SetOriginPausedResult> {
		return this.#enqueue(async () => {
			if (!HttpOriginSchema.safeParse(origin).success) {
				throw new UserControlError(
					USER_CONTROL_ERROR_CODES.unsupportedOrigin,
					"The origin must be an exact HTTP(S) origin",
				);
			}

			const state = await this.#read();
			const present = state.pausedOrigins.includes(origin);
			if (present === paused) {
				return {
					operation: "set_origin_paused",
					origin,
					paused,
					changed: false,
				};
			}

			const next = paused
				? [...state.pausedOrigins, origin]
				: state.pausedOrigins.filter((entry) => entry !== origin);

			try {
				await this.#storage.writePausedOrigins(next);
			} catch (error) {
				throw new UserControlError(
					USER_CONTROL_ERROR_CODES.storageFailed,
					`The paused origins could not be written: ${String(error)}`,
				);
			}

			return {
				operation: "set_origin_paused",
				origin,
				paused,
				changed: true,
			};
		});
	}

	/**
	 * Set one stored rule's `enabled` value.
	 *
	 * The rule is re-read by ID from the latest `rules` array. A rule that is
	 * missing or tombstoned is an error with no write; a rule that already
	 * holds the requested value is a successful no-op with no write.
	 * Otherwise only that record changes: `version` advances, `updatedAt`
	 * advances strictly, and CSS, priority, and revision history stay
	 * byte-identical.
	 */
	setRuleEnabled(
		ruleId: string,
		enabled: boolean,
	): Promise<SetRuleEnabledResult> {
		return this.#enqueue(async () => {
			if (!UserControlRuleIdSchema.safeParse(ruleId).success) {
				throw new UserControlError(
					USER_CONTROL_ERROR_CODES.invalidRuleId,
					"The rule ID is not valid",
				);
			}

			const state = await this.#read();
			const index = state.rules.findIndex((rule) => rule.id === ruleId);
			const previous = index < 0 ? undefined : state.rules[index];
			if (previous === undefined) {
				throw new UserControlError(
					USER_CONTROL_ERROR_CODES.ruleNotFound,
					`No stored rule has the ID ${ruleId}`,
				);
			}
			if (previous.deletedAt !== undefined) {
				throw new UserControlError(
					USER_CONTROL_ERROR_CODES.ruleDeleted,
					`The rule ${ruleId} is deleted`,
				);
			}
			if (previous.enabled === enabled) {
				return {
					operation: "set_rule_enabled",
					ruleId,
					enabled,
					changed: false,
				};
			}

			const updated = {
				...previous,
				enabled,
				version: previous.version + 1,
				updatedAt: Math.max(this.#clock.now(), previous.updatedAt + 1),
			};
			const next = state.rules.map((rule, position) =>
				position === index ? updated : rule,
			);

			try {
				await this.#storage.writeRules(next);
			} catch (error) {
				throw new UserControlError(
					USER_CONTROL_ERROR_CODES.storageFailed,
					`The stored rules could not be written: ${String(error)}`,
				);
			}

			return {
				operation: "set_rule_enabled",
				ruleId,
				enabled,
				changed: true,
			};
		});
	}

	/**
	 * Create or update one stored rule.
	 *
	 * The semantics mirror the server's `upsert_rule` service so either
	 * replica produces identical records: a missing or unknown ID creates a
	 * rule with version 1 and one revision, a known ID preserves its identity
	 * and every omitted field, and a tombstoned ID is rejected. Only a CSS
	 * change adds a revision; a metadata-only update advances the version and
	 * timestamp with no history entry.
	 */
	upsertRule(input: UpsertRuleParams): Promise<UpsertRuleResult> {
		return this.#enqueue(async () => {
			if (
				input.id !== undefined &&
				!UserControlRuleIdSchema.safeParse(input.id).success
			) {
				throw new UserControlError(
					USER_CONTROL_ERROR_CODES.invalidRuleId,
					"The rule ID is not valid",
				);
			}

			const state = await this.#read();
			const index =
				input.id === undefined
					? -1
					: state.rules.findIndex((rule) => rule.id === input.id);
			const previous = index < 0 ? undefined : state.rules[index];

			if (previous !== undefined && previous.deletedAt !== undefined) {
				throw new UserControlError(
					USER_CONTROL_ERROR_CODES.ruleDeleted,
					`The rule ${previous.id} is deleted`,
				);
			}

			// Validate the effective pattern type: an update that omits the
			// type keeps the stored one, exactly like the committed record.
			const patternType =
				input.patternType ?? previous?.patternType ?? "urlpattern";
			if (!isPatternValid(patternType, input.urlPattern)) {
				throw new UserControlError(
					USER_CONTROL_ERROR_CODES.invalidRequest,
					`The ${patternType} URL pattern is not valid`,
				);
			}

			const now = this.#clock.now();
			const css = normalizeCssNewlines(input.css);

			if (previous === undefined) {
				const updatedAt = nextRuleTimestamp(undefined, now);
				const created: StyleRule = {
					id: input.id ?? this.#createRuleId(),
					name: input.name,
					urlPattern: input.urlPattern,
					patternType,
					css,
					enabled: input.enabled ?? true,
					...(input.priority === undefined ? {} : { priority: input.priority }),
					version: 1,
					updatedAt,
					revisions: [createRuleRevision(1, updatedAt)],
				};
				const next = [...state.rules, created];
				await this.#writeRules(next);
				return { operation: "upsert_rule", rule: created };
			}

			const updatedBase: StyleRule = {
				...previous,
				name: input.name,
				urlPattern: input.urlPattern,
				patternType: input.patternType ?? previous.patternType,
				enabled: input.enabled ?? previous.enabled,
				...(input.priority === undefined
					? previous.priority === undefined
						? {}
						: { priority: previous.priority }
					: { priority: input.priority }),
			};

			const updated =
				css === previous.css
					? {
							...updatedBase,
							version: previous.version + 1,
							updatedAt: nextRuleTimestamp(previous, now),
						}
					: withCssRevision(updatedBase, css, {
							now,
							summary: "Updated CSS",
						});

			const next = state.rules.map((rule, position) =>
				position === index ? updated : rule,
			);
			await this.#writeRules(next);
			return { operation: "upsert_rule", rule: updated };
		});
	}

	/**
	 * Tombstone one stored rule and keep the record for synchronization.
	 *
	 * The tombstone advances the version and timestamp and carries
	 * `deletedAt`. Deleting an already tombstoned ID succeeds without a new
	 * version or write, matching the server's idempotent delete.
	 */
	deleteRule(ruleId: string): Promise<DeleteRuleResult> {
		return this.#enqueue(async () => {
			if (!UserControlRuleIdSchema.safeParse(ruleId).success) {
				throw new UserControlError(
					USER_CONTROL_ERROR_CODES.invalidRuleId,
					"The rule ID is not valid",
				);
			}

			const state = await this.#read();
			const index = state.rules.findIndex((rule) => rule.id === ruleId);
			const previous = index < 0 ? undefined : state.rules[index];
			if (previous === undefined) {
				throw new UserControlError(
					USER_CONTROL_ERROR_CODES.ruleNotFound,
					`No stored rule has the ID ${ruleId}`,
				);
			}
			if (previous.deletedAt !== undefined) {
				return { operation: "delete_rule", rule: previous };
			}

			const updatedAt = nextRuleTimestamp(previous, this.#clock.now());
			const tombstone: StyleRule = {
				...previous,
				version: previous.version + 1,
				updatedAt,
				deletedAt: updatedAt,
			};
			const next = state.rules.map((rule, position) =>
				position === index ? tombstone : rule,
			);
			await this.#writeRules(next);
			return { operation: "delete_rule", rule: tombstone };
		});
	}

	/**
	 * Revert one stored rule through the connected leader.
	 *
	 * Reverting needs historical CSS that only the leader keeps on disk, so
	 * this operation never writes local storage. It fails closed when the
	 * extension's own socket is down, drains every pending local upload first
	 * so the leader reverts from the latest state, and forwards one validated
	 * `revert_rule` RPC envelope. The restored rule arrives later through the
	 * normal synchronization broadcast.
	 */
	revertRule(params: RevertRuleParams): Promise<RevertRuleResult> {
		return this.#enqueue(async () => {
			if (!UserControlRuleIdSchema.safeParse(params.ruleId).success) {
				throw new UserControlError(
					USER_CONTROL_ERROR_CODES.invalidRuleId,
					"The rule ID is not valid",
				);
			}
			if (
				params.version !== undefined &&
				!UserControlRuleVersionSchema.safeParse(params.version).success
			) {
				throw new UserControlError(
					USER_CONTROL_ERROR_CODES.invalidRequest,
					"The revert version must be a positive integer",
				);
			}

			if (!this.#connection.status()) {
				throw new UserControlError(
					USER_CONTROL_ERROR_CODES.bridgeUnavailable,
					"Connect to the MCP server before reverting a rule",
				);
			}

			let flushed: SyncFlushResult;
			try {
				flushed = await this.#flushSource.flush();
			} catch (error) {
				throw new UserControlError(
					USER_CONTROL_ERROR_CODES.rpcFailed,
					`Pending rule changes could not be sent to the leader: ${String(error)}`,
				);
			}
			if (!flushed.ok) {
				throw new UserControlError(
					flushErrorCode(flushed.reason),
					`Pending rule changes could not be sent to the leader: ${flushed.message}`,
				);
			}

			const request = RpcRequestSchema.safeParse({
				protocolVersion: PROTOCOL_VERSION,
				operation: "revert_rule",
				params:
					params.version === undefined
						? { id: params.ruleId }
						: { id: params.ruleId, version: params.version },
			});
			if (!request.success) {
				throw new UserControlError(
					USER_CONTROL_ERROR_CODES.internalError,
					"The revert request could not be built",
				);
			}

			let response: Awaited<ReturnType<RpcFetch>>;
			try {
				response = await this.#rpcFetch(this.#rpcUrl, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(request.data),
				});
			} catch (error) {
				throw new UserControlError(
					USER_CONTROL_ERROR_CODES.rpcUnavailable,
					`The leader RPC endpoint could not be reached: ${String(error)}`,
				);
			}

			let raw: unknown;
			try {
				raw = await response.json();
			} catch {
				throw new UserControlError(
					USER_CONTROL_ERROR_CODES.invalidRpcResponse,
					`The leader returned an unreadable RPC response (HTTP ${response.status})`,
				);
			}

			const parsed = RpcResponseSchema.safeParse(raw);
			if (!parsed.success) {
				throw new UserControlError(
					USER_CONTROL_ERROR_CODES.invalidRpcResponse,
					`The leader returned an invalid RPC response (HTTP ${response.status})`,
				);
			}

			if (!parsed.data.ok) {
				const { code, message } = parsed.data.error;
				throw new UserControlError(
					revertErrorCode(code),
					message.length === 0
						? `The leader rejected the revert request (${code})`
						: message,
				);
			}

			return { operation: "revert_rule", ruleId: params.ruleId };
		});
	}

	/** Write the complete rules array, converting a failure to a bounded error. */
	async #writeRules(rules: readonly StyleRule[]): Promise<void> {
		try {
			await this.#storage.writeRules(rules);
		} catch (error) {
			throw new UserControlError(
				USER_CONTROL_ERROR_CODES.storageFailed,
				`The stored rules could not be written: ${String(error)}`,
			);
		}
	}

	/** Read the latest state, converting a storage failure to a bounded error. */
	async #read(): Promise<UserControlState> {
		try {
			return await this.#storage.read();
		} catch (error) {
			throw new UserControlError(
				USER_CONTROL_ERROR_CODES.storageFailed,
				`The stored user-control state could not be read: ${String(error)}`,
			);
		}
	}

	/**
	 * Run one action after every action queued before it.
	 *
	 * The tail settles in both outcomes, so a rejected action cannot poison
	 * the queue: later actions still run and still read fresh state.
	 */
	#enqueue<T>(action: () => Promise<T>): Promise<T> {
		const run = this.#tail.then(action, action);
		this.#tail = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}
}
