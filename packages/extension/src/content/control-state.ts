/**
 * The DOM-event bridge between the `document_start` injector entry and the
 * `document_idle` UI entry.
 *
 * Both entries run in the same isolated world and share the page DOM, so a
 * pair of CustomEvents carries the floating control's eligibility state
 * without sharing module instances. The payload is deliberately minimal:
 * `origin`, `paused`, and `eligible` only. Rule lists, CSS, and URL patterns
 * stay out of a page-readable surface.
 *
 * The module is UI-free, so the injector entry can import it without pulling
 * React or view code into the startup bundle.
 */

/** The event that publishes the floating control's current state. */
export const CONTROL_STATE_EVENT = "redesign-anything:control-state";

/**
 * The event that asks the injector entry to publish its current state again.
 *
 * The UI entry registers its listener first and then dispatches this event
 * once, so a late start closes the gap between the injector's first publish
 * and the UI entry's subscription.
 */
export const CONTROL_STATE_REQUEST_EVENT =
	"redesign-anything:control-state-request";

/**
 * The only data the bridge carries.
 *
 * `eligible` means at least one enabled, non-deleted rule matches the current
 * URL. `paused` describes the current origin. Nothing else is exposed.
 */
export interface ControlState {
	origin: string;
	paused: boolean;
	eligible: boolean;
}

/** Validate a bridge payload received from the page. */
export function isControlState(value: unknown): value is ControlState {
	if (typeof value !== "object" || value === null) {
		return false;
	}

	const candidate = value as Record<string, unknown>;
	return (
		typeof candidate.origin === "string" &&
		typeof candidate.paused === "boolean" &&
		typeof candidate.eligible === "boolean"
	);
}

/**
 * Copy a state into the exact payload shape.
 *
 * Constructing a fresh object guarantees that a caller cannot leak extra
 * fields into the page-readable event detail.
 */
export function toControlStateDetail(state: ControlState): ControlState {
	return {
		origin: state.origin,
		paused: state.paused,
		eligible: state.eligible,
	};
}

function dispatch(
	target: EventTarget,
	name: string,
	detail?: ControlState,
): void {
	try {
		const EventConstructor =
			typeof CustomEvent === "function" ? CustomEvent : Event;
		target.dispatchEvent(
			detail === undefined
				? new EventConstructor(name)
				: new EventConstructor(name, { detail }),
		);
	} catch {
		// A hostile page listener must not break the injector or the UI entry.
	}
}

/**
 * Ask the injector entry to publish its current state.
 *
 * Safe to call before any state exists: the injector then answers nothing.
 */
export function requestControlState(target: EventTarget): void {
	dispatch(target, CONTROL_STATE_REQUEST_EVENT);
}

/**
 * Own the latest published state in the injector entry.
 *
 * Every reconciliation and navigation calls {@link update}, which stores the
 * state and publishes it. A {@link CONTROL_STATE_REQUEST_EVENT} answers with
 * the stored state, so a UI entry that starts after the last publish still
 * receives it.
 */
export class ControlStatePublisher {
	readonly #target: EventTarget;
	#latest: ControlState | null = null;
	readonly #onRequest = (): void => {
		this.#publish();
	};

	constructor(target: EventTarget) {
		this.#target = target;
		target.addEventListener(CONTROL_STATE_REQUEST_EVENT, this.#onRequest);
	}

	/** The latest state, or `null` before the first update. */
	get latest(): ControlState | null {
		return this.#latest === null ? null : toControlStateDetail(this.#latest);
	}

	/** Store a state and publish it to the UI entry. */
	update(state: ControlState): void {
		this.#latest = toControlStateDetail(state);
		this.#publish();
	}

	/** Stop answering state requests. */
	dispose(): void {
		this.#target.removeEventListener(
			CONTROL_STATE_REQUEST_EVENT,
			this.#onRequest,
		);
	}

	#publish(): void {
		if (this.#latest === null) {
			return;
		}
		dispatch(this.#target, CONTROL_STATE_EVENT, this.#latest);
	}
}
