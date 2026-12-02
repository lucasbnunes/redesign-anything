/**
 * Floating-control UI entry.
 *
 * This module runs as a separate `document_idle` content script. It registers
 * for the injector entry's `redesign-anything:control-state` events first and
 * then asks for the current state once, so a late start still receives the
 * latest eligibility state. Every later event drives the mounted control
 * directly.
 *
 * Capture visibility arrives through the existing `capture-start` and
 * `capture-end` DOM events rather than an in-process hook, because the two
 * content-script entries do not share module instances.
 */
import {
	CONTROL_STATE_EVENT,
	type ControlState,
	isControlState,
	requestControlState,
} from "./control-state";
import {
	FloatingControls,
	type FloatingControlsOptions,
} from "./floating-controls-ui";
import { CAPTURE_END_EVENT, CAPTURE_START_EVENT } from "./injector";
import type {
	FloatingToggleBridge,
	FloatingToggleModule,
} from "./views/floating-toggle-contract";

/** Injectable dependencies for {@link startUiEntry}. */
export interface UiEntryOptions {
	document?: Document;
	/** The shared page event target. Defaults to the global window. */
	eventTarget?: EventTarget;
	/** Override the lazy view loader in tests. */
	loadView?: () => Promise<FloatingToggleModule>;
	/** Override the runtime-bridge factory in tests. */
	createBridge?: () => FloatingToggleBridge;
}

/** The running UI entry controller. */
export interface UiEntryHandle {
	/** The floating-control lifecycle owner. */
	controls: FloatingControls;
	/** Remove every listener this entry registered. */
	dispose(): void;
}

/**
 * Start the floating-control UI entry.
 *
 * Ordering is the handshake: register the state listener, then request the
 * current state once. Any change after registration arrives as an event; any
 * change before it is covered by the answered request.
 */
export function startUiEntry(options: UiEntryOptions = {}): UiEntryHandle {
	const document = options.document ?? globalThis.document;
	const eventTarget = options.eventTarget ?? window;

	const controlsOptions: FloatingControlsOptions = { document };
	if (options.loadView !== undefined) {
		controlsOptions.loadView = options.loadView;
	}
	if (options.createBridge !== undefined) {
		controlsOptions.createBridge = options.createBridge;
	}
	const controls = new FloatingControls(controlsOptions);

	let latest: ControlState | null = null;
	let captureHidden = false;
	let disposed = false;

	/**
	 * Push the latest state into the lifecycle manager.
	 *
	 * Visibility is applied after every update, so a control that mounts while
	 * a capture is active stays hidden, and a control that mounts after the
	 * capture ended is visible.
	 */
	const apply = (): void => {
		if (disposed || latest === null) {
			return;
		}
		controls.update({
			origin: latest.origin,
			paused: latest.paused,
			eligible: latest.eligible,
		});
		controls.setVisible(!captureHidden);
	};

	const onState = (event: Event): void => {
		if (disposed) {
			return;
		}
		const detail = (event as CustomEvent<unknown>).detail;
		if (!isControlState(detail)) {
			return;
		}
		latest = detail;
		apply();
	};

	const onCaptureStart = (): void => {
		captureHidden = true;
		apply();
	};

	const onCaptureEnd = (): void => {
		captureHidden = false;
		apply();
	};

	eventTarget.addEventListener(CONTROL_STATE_EVENT, onState);
	eventTarget.addEventListener(CAPTURE_START_EVENT, onCaptureStart);
	eventTarget.addEventListener(CAPTURE_END_EVENT, onCaptureEnd);

	// The listener exists, so ask for the state that may have been published
	// before this entry started.
	requestControlState(eventTarget);

	return {
		controls,
		dispose(): void {
			if (disposed) {
				return;
			}
			disposed = true;
			eventTarget.removeEventListener(CONTROL_STATE_EVENT, onState);
			eventTarget.removeEventListener(CAPTURE_START_EVENT, onCaptureStart);
			eventTarget.removeEventListener(CAPTURE_END_EVENT, onCaptureEnd);
			controls.dispose();
		},
	};
}
