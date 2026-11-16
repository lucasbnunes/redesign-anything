/**
 * UI-free lifecycle manager for the floating control.
 *
 * The manager receives the latest validated raw rules, the pause list, and
 * the current location from content startup. It owns four guarantees:
 *
 * 1. Eligibility is `enabled && deletedAt === undefined && matchesUrl`. The
 *    injector's paused or filtered list is deliberately not used, because an
 *    origin pause must keep Resume available.
 * 2. The view chunk is loaded with one dynamic import per document, and only
 *    after `document.body` exists.
 * 3. A generation token protects every mount, so a late import cannot mount
 *    stale UI after navigation, ineligibility, or disposal.
 * 4. The mounted host is registered with the real capture hooks, and unmount
 *    always disposes that registration.
 *
 * The module has no React import; the view is reachable only through the
 * injected loader (the default being a dynamic import).
 */

import type { StyleRule } from "@redesign-anything/shared";
import { matchesUrl } from "@redesign-anything/shared";
import { createUserControlClient } from "../user-control";
import type {
	WidgetCaptureHookRegistration,
	WidgetCaptureHooks,
} from "./injector";
import type {
	FloatingToggleBridge,
	FloatingToggleHandle,
	FloatingToggleModule,
	FloatingToggleState,
} from "./views/floating-toggle-contract";

/** The current document URL and origin. */
export interface FloatingControlLocation {
	href: string;
	origin: string;
}

/** The authoritative inputs for one evaluation. */
export interface FloatingControlInput {
	/** Every validated stored rule, matching or not. */
	rules: readonly StyleRule[];
	/** The parsed `pausedOrigins` list. */
	pausedOrigins: readonly string[];
	/** The current document location. */
	location: FloatingControlLocation;
}

/** Injectable dependencies for {@link FloatingControls}. */
export interface FloatingControlsOptions {
	/** The document to mount into. Defaults to the global document. */
	document?: Document;
	/** The capture boundary the mounted host registers with. */
	widgetHooks?: WidgetCaptureHooks;
	/** The lazy view loader. Defaults to the dynamic view import. */
	loadView?: () => Promise<FloatingToggleModule>;
	/** The bridge factory used on first mount. */
	createBridge?: () => FloatingToggleBridge;
}

interface MountedControl {
	handle: FloatingToggleHandle;
	registration: WidgetCaptureHookRegistration | undefined;
}

/**
 * Whether at least one rule makes the floating control useful.
 *
 * Pause state is intentionally absent: a paused origin with a matching rule
 * still offers Resume.
 */
export function isFloatingControlEligible(
	rules: readonly StyleRule[],
	url: string,
): boolean {
	return rules.some(
		(rule) =>
			rule.enabled && rule.deletedAt === undefined && matchesUrl(rule, url),
	);
}

function stateOf(input: FloatingControlInput): FloatingToggleState {
	const origin = input.location.origin;
	return {
		origin,
		paused: input.pausedOrigins.includes(origin),
	};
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

/**
 * Own the floating control's presence in one document.
 *
 * Every state source calls {@link FloatingControls.update}; the manager then
 * mounts, re-renders, or unmounts the control to match the latest inputs.
 */
export class FloatingControls {
	readonly #document: Document;
	readonly #widgetHooks: WidgetCaptureHooks | undefined;
	readonly #loadView: () => Promise<FloatingToggleModule>;
	readonly #createBridge: () => FloatingToggleBridge;

	#bridge: FloatingToggleBridge | undefined;
	#module: FloatingToggleModule | null = null;
	#loading: Promise<FloatingToggleModule> | null = null;
	#mounted: MountedControl | null = null;
	#latest: FloatingControlInput | null = null;
	#generation = 0;
	#disposed = false;
	#bodyWaiter: (() => void) | null = null;

	constructor(options: FloatingControlsOptions = {}) {
		this.#document = options.document ?? globalThis.document;
		this.#widgetHooks = options.widgetHooks;
		this.#loadView = options.loadView ?? loadFloatingToggleView;
		this.#createBridge = options.createBridge ?? createDefaultBridge;
	}

	/** Whether a control is currently mounted. */
	get mounted(): boolean {
		return this.#mounted !== null;
	}

	/**
	 * Apply the latest authoritative inputs.
	 *
	 * Safe to call for every reconciliation, relevant storage event, and route
	 * transition. The call is synchronous for an already loaded view and
	 * generation protected while the view chunk resolves.
	 */
	update(input: FloatingControlInput): void {
		if (this.#disposed) {
			return;
		}

		this.#latest = input;
		this.#generation += 1;
		const generation = this.#generation;
		const eligible = isFloatingControlEligible(
			input.rules,
			input.location.href,
		);

		if (this.#mounted !== null) {
			if (!eligible) {
				this.#unmount();
				return;
			}
			this.#mounted.handle.update(stateOf(input));
			return;
		}

		if (!eligible) {
			return;
		}

		if (this.#document.body === null) {
			this.#awaitBody();
			return;
		}

		void this.#loadAndMount(generation);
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
			isFloatingControlEligible(
				this.#latest.rules,
				this.#latest.location.href,
			) &&
			this.#document.body !== null
		);
	}

	#mount(module: FloatingToggleModule): void {
		const input = this.#latest;
		if (input === null) {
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
			...stateOf(input),
		});

		const registration = this.#widgetHooks?.register((visible) => {
			handle.setVisible(visible);
		});

		this.#mounted = { handle, registration };
	}

	#unmount(): void {
		const mounted = this.#mounted;
		if (mounted === null) {
			return;
		}

		this.#mounted = null;
		// The capture registration is disposed before the host can go away, so
		// a later end event can never touch an unmounted control.
		mounted.registration?.dispose();
		mounted.handle.unmount();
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
