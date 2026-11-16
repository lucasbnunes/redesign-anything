/**
 * Generation-protected state controller for the toolbar Popup.
 *
 * The controller owns one snapshot of the active tab and the two relevant
 * storage keys. Every refresh opens a generation, and only the newest
 * generation may commit, so a slow read for a previous tab can never replace
 * a newer activation or navigation context. It contains no React code, which
 * keeps the browser flows testable without rendering.
 */
import {
	compareCascadeOrder,
	matchesUrl,
	type StyleRule,
} from "@redesign-anything/shared";
import type {
	PopupChromeAdapter,
	PopupChromeSnapshot,
	PopupTabContext,
} from "./chrome-adapter";

/** The longest error text the Popup renders. */
export const MAX_POPUP_ERROR_LENGTH = 500;

/** One observable Popup state. */
export type PopupState =
	| { status: "loading" }
	| { status: "error"; message: string }
	| {
			status: "ready";
			tab: PopupTabContext;
			rules: readonly StyleRule[];
			pausedOrigins: readonly string[];
	  };

/** A bound on any displayed error text. */
export function boundPopupMessage(message: string): string {
	const normalized = message.trim();
	if (normalized.length <= MAX_POPUP_ERROR_LENGTH) {
		return normalized;
	}
	return `${normalized.slice(0, MAX_POPUP_ERROR_LENGTH - 1)}…`;
}

/**
 * Select every non-deleted rule matching `url`, in cascade order.
 *
 * Enabled and pause state are deliberately ignored: the Popup lists disabled
 * rules and rules of a paused origin so their switches stay reachable. The
 * shared comparator keeps the order deterministic.
 */
export function selectMatchingRules(
	rules: readonly StyleRule[],
	url: string,
): StyleRule[] {
	return rules
		.filter((rule) => rule.deletedAt === undefined && matchesUrl(rule, url))
		.sort(compareCascadeOrder);
}

/** Whether `origin` is present in the stored pause list. */
export function isOriginPaused(
	pausedOrigins: readonly string[],
	origin: string,
): boolean {
	return pausedOrigins.includes(origin);
}

/** Construction options for {@link PopupStateController}. */
export interface PopupStateControllerOptions {
	adapter: Pick<PopupChromeAdapter, "read" | "subscribe">;
}

/**
 * Own the Popup's authoritative snapshot.
 *
 * `start()` performs the first read and registers the browser
 * subscriptions. `refresh()` is public so an action response can pull the
 * committed state instead of an optimistic copy.
 */
export class PopupStateController {
	readonly #adapter: Pick<PopupChromeAdapter, "read" | "subscribe">;
	readonly #listeners = new Set<() => void>();

	#state: PopupState = { status: "loading" };
	#generation = 0;
	#unsubscribe: (() => void) | null = null;
	#started = false;

	constructor(options: PopupStateControllerOptions) {
		this.#adapter = options.adapter;
	}

	/** The current snapshot; the reference changes only on commit. */
	readonly getSnapshot = (): PopupState => this.#state;

	/** Subscribe to snapshot commits. */
	readonly subscribe = (listener: () => void): (() => void) => {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	};

	/** Start the browser subscriptions and the first read. */
	start(): void {
		if (this.#started) {
			return;
		}
		this.#started = true;
		this.#unsubscribe = this.#adapter.subscribe(() => {
			void this.refresh();
		});
		void this.refresh();
	}

	/**
	 * Read one new snapshot.
	 *
	 * The read is generation protected and never rejects: a failure becomes a
	 * bounded error state, and a stale result is discarded without side
	 * effects.
	 */
	async refresh(): Promise<void> {
		if (!this.#started) {
			return;
		}

		const generation = ++this.#generation;
		let snapshot: PopupChromeSnapshot;
		try {
			snapshot = await this.#adapter.read();
		} catch (error) {
			if (!this.#isCurrent(generation)) {
				return;
			}
			this.#commit({
				status: "error",
				message: boundPopupMessage(
					`The extension could not read the active tab: ${String(error)}`,
				),
			});
			return;
		}

		if (!this.#isCurrent(generation)) {
			return;
		}
		this.#commit({
			status: "ready",
			tab: snapshot.tab,
			rules: snapshot.rules,
			pausedOrigins: snapshot.pausedOrigins,
		});
	}

	/** Remove every browser subscription and invalidate pending reads. */
	dispose(): void {
		this.#started = false;
		this.#generation += 1;
		this.#unsubscribe?.();
		this.#unsubscribe = null;
		this.#listeners.clear();
	}

	#isCurrent(generation: number): boolean {
		return this.#started && generation === this.#generation;
	}

	#commit(state: PopupState): void {
		this.#state = state;
		for (const listener of [...this.#listeners]) {
			listener();
		}
	}
}
