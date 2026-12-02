/**
 * Floating-control lifecycle manager for the `document_idle` UI entry.
 *
 * The manager receives precomputed eligibility state from the injector
 * entry's DOM-event bridge. It owns four guarantees:
 *
 * 1. It never evaluates rule data itself; `eligible` arrives ready to apply.
 * 2. The view chunk is loaded with one dynamic import per document, and only
 *    after `document.body` exists.
 * 3. A generation token protects every mount, so a late import cannot mount
 *    stale UI after ineligibility or disposal.
 * 4. Unmount always disposes the mounted handle.
 *
 * The module has no React import; the view is reachable only through the
 * injected loader (the default being a dynamic import).
 */

import { createUserControlClient } from "../user-control";
import type {
	FloatingToggleBridge,
	FloatingToggleHandle,
	FloatingToggleModule,
	FloatingToggleState,
} from "./views/floating-toggle-contract";

/**
 * The authoritative UI input for one evaluation.
 *
 * The injector entry computes `eligible` and `paused`; the UI entry copies
 * them from the published bridge state without touching rule data.
 */
export interface FloatingControlState {
	/** The exact current origin, used for the pause mutation. */
	origin: string;
	/** Whether the current origin is in `pausedOrigins`. */
	paused: boolean;
	/** Whether at least one enabled, non-deleted rule matches the URL. */
	eligible: boolean;
}

/** Injectable dependencies for {@link FloatingControls}. */
export interface FloatingControlsOptions {
	/** The document to mount into. Defaults to the global document. */
	document?: Document;
	/** The lazy view loader. Defaults to the dynamic view import. */
	loadView?: () => Promise<FloatingToggleModule>;
	/** The bridge factory used on first mount. */
	createBridge?: () => FloatingToggleBridge;
}

/**
 * Load the real view module.
 *
 * The mapping keeps the public module shape stable while the view exports its
 * mount function directly.
 */
async function loadFloatingToggleView(): Promise<FloatingToggleModule> {
	const view = await import("./views/FloatingToggle.tsx");
	return { mount: view.mountFloatingToggle };
}

/**
 * Build the runtime-bridge client for the real extension runtime.
 *
 * The transport resolves `chrome.runtime` lazily so a missing runtime becomes
 * a bounded bridge error at activation time instead of a startup failure.
 */
function createDefaultBridge(): FloatingToggleBridge {
	return createUserControlClient({
		transport: {
			sendMessage(message) {
				const runtime = (
					globalThis as {
						chrome?: {
							runtime?: { sendMessage(message: unknown): Promise<unknown> };
						};
					}
				).chrome?.runtime;

				if (runtime === undefined) {
					return Promise.reject(
						new Error("The extension runtime is unavailable"),
					);
				}

				return runtime.sendMessage(message);
			},
		},
	});
}

function stateOf(state: FloatingControlState): FloatingToggleState {
	return { origin: state.origin, paused: state.paused };
}

/**
 * Own the floating control's presence in one document.
 *
 * Every published state calls {@link FloatingControls.update}; the manager
 * then mounts, re-renders, or unmounts the control to match it.
 */
export class FloatingControls {
	readonly #document: Document;
	readonly #loadView: () => Promise<FloatingToggleModule>;
	readonly #createBridge: () => FloatingToggleBridge;

	#bridge: FloatingToggleBridge | undefined;
	#module: FloatingToggleModule | null = null;
	#loading: Promise<FloatingToggleModule> | null = null;
	#mounted: FloatingToggleHandle | null = null;
	#latest: FloatingControlState | null = null;
	#visible = true;
	#generation = 0;
	#disposed = false;
	#bodyWaiter: (() => void) | null = null;

	constructor(options: FloatingControlsOptions = {}) {
		this.#document = options.document ?? globalThis.document;
		this.#loadView = options.loadView ?? loadFloatingToggleView;
		this.#createBridge = options.createBridge ?? createDefaultBridge;
	}

	/** Whether a control is currently mounted. */
	get mounted(): boolean {
		return this.#mounted !== null;
	}

	/**
	 * Apply the latest published state.
	 *
	 * Safe to call for every state event. The call is synchronous for an
	 * already loaded view and generation protected while the view chunk
	 * resolves.
	 */
	update(state: FloatingControlState): void {
		if (this.#disposed) {
			return;
		}

		this.#latest = state;
		this.#generation += 1;
		const generation = this.#generation;

		if (this.#mounted !== null) {
			if (!state.eligible) {
				this.#unmount();
				return;
			}
			this.#mounted.update(stateOf(state));
			return;
		}

		if (!state.eligible) {
			return;
		}

		if (this.#document.body === null) {
			this.#awaitBody();
			return;
		}

		void this.#loadAndMount(generation);
	}

	/**
	 * Show or hide the mounted control.
	 *
	 * The desired visibility is remembered for a mount that is still loading,
	 * so a control that mounts during a capture stays hidden.
	 */
	setVisible(visible: boolean): void {
		this.#visible = visible;
		this.#mounted?.setVisible(visible);
	}

	/** Unmount the control and release every listener the manager added. */
	dispose(): void {
		if (this.#disposed) {
			return;
		}
		this.#disposed = true;
		this.#generation += 1;
		this.#removeBodyWaiter();
		this.#unmount();
	}

	async #loadAndMount(generation: number): Promise<void> {
		let module = this.#module;
		if (module === null) {
			try {
				module = await this.#loadModule();
			} catch {
				// A failed lazy load leaves the page usable and allows a later
				// update to retry the import.
				return;
			}
		}

		if (!this.#isCurrent(generation)) {
			return;
		}

		this.#mount(module);
	}

	#loadModule(): Promise<FloatingToggleModule> {
		this.#loading ??= this.#loadView().then(
			(module) => {
				this.#module = module;
				this.#loading = null;
				return module;
			},
			(error: unknown) => {
				this.#loading = null;
				throw error;
			},
		);

		return this.#loading;
	}

	#isCurrent(generation: number): boolean {
		return (
			!this.#disposed &&
			generation === this.#generation &&
			this.#latest !== null &&
			this.#latest.eligible &&
			this.#document.body !== null
		);
	}

	#mount(module: FloatingToggleModule): void {
		const state = this.#latest;
		if (state === null) {
			return;
		}

		let bridge = this.#bridge;
		if (bridge === undefined) {
			bridge = this.#createBridge();
			this.#bridge = bridge;
		}

		const handle = module.mount({
			document: this.#document,
			bridge,
			...stateOf(state),
		});
		handle.setVisible(this.#visible);

		this.#mounted = handle;
	}

	#unmount(): void {
		const mounted = this.#mounted;
		if (mounted === null) {
			return;
		}

		this.#mounted = null;
		mounted.unmount();
	}

	#awaitBody(): void {
		if (this.#bodyWaiter !== null) {
			return;
		}

		const waiter = () => {
			this.#removeBodyWaiter();
			const latest = this.#latest;
			if (latest !== null && !this.#disposed) {
				this.update(latest);
			}
		};

		this.#bodyWaiter = waiter;
		this.#document.addEventListener("DOMContentLoaded", waiter);
	}

	#removeBodyWaiter(): void {
		const waiter = this.#bodyWaiter;
		if (waiter === null) {
			return;
		}
		this.#bodyWaiter = null;
		this.#document.removeEventListener("DOMContentLoaded", waiter);
	}
}
