/**
 * Structural user-control storage fake.
 *
 * The fake owns no Chrome API, so controller and dispatcher tests exercise
 * the same code paths the background uses while controlling reads, writes,
 * and failures deterministically.
 */
import type { StyleRule } from "@redesign-anything/shared";
import type { UserControlState, UserControlStorage } from "../storage";

/** The storage key a fake write touched. */
export type UserControlWriteKey = "rules" | "pausedOrigins";

/** One recorded fake write. */
export interface UserControlWrite {
	key: UserControlWriteKey;
}

/**
 * An in-memory {@link UserControlStorage}.
 *
 * `failNextWrite` fails exactly one write so recovery can be observed, and
 * `afterWrite` runs after a committed write so a test can inject an external
 * change between two queued actions.
 */
export class FakeUserControlStorage implements UserControlStorage {
	state: UserControlState;
	readonly writes: UserControlWrite[] = [];
	failNextWrite: UserControlWriteKey | null = null;
	afterWrite: ((write: UserControlWrite) => void) | null = null;

	constructor(state: Partial<UserControlState> = {}) {
		this.state = {
			rules: state.rules ?? [],
			pausedOrigins: state.pausedOrigins ?? [],
		};
	}

	async read(): Promise<UserControlState> {
		return structuredClone(this.state);
	}

	async writePausedOrigins(origins: readonly string[]): Promise<void> {
		this.#commit("pausedOrigins", {
			...this.state,
			pausedOrigins: [...origins],
		});
	}

	async writeRules(rules: readonly StyleRule[]): Promise<void> {
		this.#commit("rules", { ...this.state, rules: [...rules] });
	}

	#commit(key: UserControlWriteKey, next: UserControlState): void {
		if (this.failNextWrite === key) {
			this.failNextWrite = null;
			throw new Error("The storage quota was exceeded");
		}

		this.state = next;
		const write: UserControlWrite = { key };
		this.writes.push(write);
		this.afterWrite?.(write);
	}
}
