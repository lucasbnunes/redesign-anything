/**
 * Structural fakes shared by the floating-control tests.
 *
 * They model the lazily loaded view and the user-control bridge without React
 * or a background runtime, so lifecycle tests can control load order and
 * mutation failures precisely.
 */
import {
	USER_CONTROL_RESPONSE_TYPE,
	type UserControlResponse,
} from "../../user-control";
import {
	FLOATING_TOGGLE_HOST_ATTRIBUTE,
	type FloatingToggleBridge,
	type FloatingToggleHandle,
	type FloatingToggleModule,
	type FloatingToggleMountOptions,
	type FloatingToggleState,
} from "../views/floating-toggle-contract";

/** One recorded mount of the fake view. */
export interface FakeMount {
	options: FloatingToggleMountOptions;
	host: HTMLElement;
	states: FloatingToggleState[];
	visibility: boolean[];
	unmountCount: number;
}

/**
 * A loader that counts imports and can hold them pending.
 *
 * Deferred mode lets a test change eligibility while the chunk is resolving
 * and prove the generation check mounts nothing.
 */
export class FakeFloatingView {
	readonly mounts: FakeMount[] = [];
	loadCount = 0;
	deferred = false;
	readonly #waiting: Array<() => void> = [];

	readonly loadView = (): Promise<FloatingToggleModule> => {
		this.loadCount += 1;
		if (!this.deferred) {
			return Promise.resolve(this.#module);
		}

		return new Promise<FloatingToggleModule>((resolve) => {
			this.#waiting.push(() => {
				resolve(this.#module);
			});
		});
	};

	get latest(): FakeMount | undefined {
		return this.mounts.at(-1);
	}

	/** Resolve every held import. */
	resolve(): void {
		for (const resolve of this.#waiting.splice(0)) {
			resolve();
		}
	}

	readonly #module: FloatingToggleModule = {
		mount: (options: FloatingToggleMountOptions): FloatingToggleHandle => {
			const host = options.document.createElement("div");
			host.setAttribute(FLOATING_TOGGLE_HOST_ATTRIBUTE, "");
			options.document.body?.appendChild(host);

			const mount: FakeMount = {
				options,
				host,
				states: [{ origin: options.origin, paused: options.paused }],
				visibility: [],
				unmountCount: 0,
			};
			this.mounts.push(mount);

			return {
				host,
				update(state) {
					mount.states.push(state);
				},
				setVisible(visible) {
					mount.visibility.push(visible);
					host.style.setProperty(
						"visibility",
						visible ? "visible" : "hidden",
						"important",
					);
				},
				unmount() {
					mount.unmountCount += 1;
					host.remove();
				},
			};
		},
	};
}

/** A recorded origin-pause call. */
export interface BridgeCall {
	origin: string;
	paused: boolean;
}

/** A fake bridge that records calls and answers through a supplied handler. */
export interface RecordingBridge {
	bridge: FloatingToggleBridge;
	calls: BridgeCall[];
}

/** Build a bridge that records every call. */
export function recordingBridge(
	respond: (origin: string, paused: boolean) => Promise<UserControlResponse>,
): RecordingBridge {
	const calls: BridgeCall[] = [];

	return {
		calls,
		bridge: {
			setOriginPaused(origin, paused) {
				calls.push({ origin, paused });
				return respond(origin, paused);
			},
		},
	};
}

/** A validated successful origin-pause response. */
export function successResponse(
	origin: string,
	paused: boolean,
): UserControlResponse {
	return {
		type: USER_CONTROL_RESPONSE_TYPE,
		requestId: "test-request",
		ok: true,
		result: {
			operation: "set_origin_paused",
			origin,
			paused,
			changed: true,
		},
	};
}

/** A validated failed response. */
export function failureResponse(
	code: string,
	message: string,
): UserControlResponse {
	return {
		type: USER_CONTROL_RESPONSE_TYPE,
		requestId: "test-request",
		ok: false,
		error: { code, message },
	};
}
