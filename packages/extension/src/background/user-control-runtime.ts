/**
 * Background composition for the extension-local user-control bridge.
 *
 * The runtime listener follows the existing extension-message pattern: it
 * claims only its own message type, validates the sender inside the
 * dispatcher, and answers asynchronously with a bounded response. The
 * connection façade reads the existing `SyncController` state and forwards
 * `wake()`, so the bridge never creates a second socket or a parallel
 * connection state.
 */

import { isUserControlMessage } from "../user-control/contract";
import type {
	UserControlConnection,
	UserControlRequestHandler,
} from "../user-control/dispatch";
import type { ChromeLike } from "./types";

/**
 * The connection operations the façade needs.
 *
 * `SyncController` already satisfies this structurally, so the background
 * passes it directly instead of copying its state.
 */
export interface SyncConnectionSource {
	readonly connected: boolean;
	wake(): void;
}

/**
 * Build the UI-facing connection façade over the sync controller.
 *
 * `reconnect` replaces any pending backoff with an immediate attempt and
 * returns the confirmed state before that attempt lands; the caller polls or
 * re-reads status afterwards. An active socket is never duplicated because
 * `wake()` is idempotent.
 */
export function createSyncConnectionFacade(
	source: SyncConnectionSource,
): UserControlConnection {
	return {
		status(): boolean {
			return source.connected;
		},
		reconnect(): boolean {
			source.wake();
			return source.connected;
		},
	};
}

/** Injectable dependencies for {@link registerUserControlRuntime}. */
export interface UserControlRuntimeOptions {
	chrome: ChromeLike;
	handler: UserControlRequestHandler;
}

/** The running listener. */
export interface UserControlRuntimeHandle {
	dispose(): void;
}

/**
 * Register the validated user-control dispatch path.
 *
 * The listener returns `true` only for its own message type, keeping the
 * channel open for the asynchronous reply and leaving every other message to
 * the existing listeners. Requests that do not claim this type are ignored.
 */
export function registerUserControlRuntime(
	options: UserControlRuntimeOptions,
): UserControlRuntimeHandle {
	const listener = (
		message: unknown,
		sender: unknown,
		sendResponse?: (response?: unknown) => void,
	): boolean | undefined => {
		if (!isUserControlMessage(message)) {
			return undefined;
		}

		void options.handler.handle(message, sender).then((response) => {
			sendResponse?.(response);
		});
		return true;
	};

	options.chrome.runtime?.onMessage?.addListener(listener);

	return {
		dispose(): void {
			options.chrome.runtime?.onMessage?.removeListener?.(listener);
		},
	};
}
