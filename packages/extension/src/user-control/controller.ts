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
	HttpOriginSchema,
	type SetOriginPausedResult,
	type SetRuleEnabledResult,
	UserControlRuleIdSchema,
} from "./contract";
import { USER_CONTROL_ERROR_CODES, UserControlError } from "./errors";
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

	/** Resolves when every action queued so far has settled. */
	#tail: Promise<void> = Promise.resolve();

	constructor(options: UserControlControllerOptions) {
		this.#storage = options.storage;
		this.#clock = options.clock ?? systemUserControlClock;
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
