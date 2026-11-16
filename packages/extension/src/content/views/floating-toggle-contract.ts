/**
 * The contract between the floating-control lifecycle manager and the lazily
 * loaded floating-toggle view.
 *
 * This module is intentionally free of React and every UI import. The
 * lifecycle manager imports it for types and host constants, and the dynamic
 * view chunk imports it at runtime, so no startup path can pull UI code into
 * the document-start graph.
 */
import type { UserControlClient } from "../../user-control";

/**
 * The attribute that marks the extension-owned host element.
 *
 * The lifecycle uses it as the single stable probe for the mounted control.
 */
export const FLOATING_TOGGLE_HOST_ATTRIBUTE =
	"data-redesign-anything-floating-toggle";

/** A selector for the extension-owned host element. */
export const FLOATING_TOGGLE_HOST_SELECTOR = `[${FLOATING_TOGGLE_HOST_ATTRIBUTE}]`;

/** The authoritative state the control renders for one document. */
export interface FloatingToggleState {
	/** The exact current origin, used for the pause mutation. */
	origin: string;
	/** Whether the current origin is in `pausedOrigins`. */
	paused: boolean;
}

/** The only bridge operation the floating control performs. */
export type FloatingToggleBridge = Pick<UserControlClient, "setOriginPaused">;

/** Dependencies the view needs to mount one host in a document. */
export interface FloatingToggleMountOptions extends FloatingToggleState {
	document: Document;
	bridge: FloatingToggleBridge;
}

/**
 * The mounted control.
 *
 * `update` re-renders authoritative state without remounting, `setVisible`
 * toggles the host synchronously for captures, and `unmount` removes both the
 * React root and the host element.
 */
export interface FloatingToggleHandle {
	/** The extension-owned host element. */
	readonly host: HTMLElement;
	/** Apply new authoritative state while keeping component-local state. */
	update(state: FloatingToggleState): void;
	/** Show or hide the host synchronously, independently of React. */
	setVisible(visible: boolean): void;
	/** Remove the React root and the host element. */
	unmount(): void;
}

/** The lazily loaded view module. */
export interface FloatingToggleModule {
	mount(options: FloatingToggleMountOptions): FloatingToggleHandle;
}
