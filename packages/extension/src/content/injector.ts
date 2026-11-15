import type { StyleRule } from "@redesign-anything/shared";

/**
 * The attribute that marks a style element as owned by this extension.
 *
 * The value is the rule ID, so convergence can recognize extension-owned
 * elements again after a reload or after the host page reorders the DOM.
 */
export const REDESIGN_ID_ATTRIBUTE = "data-redesign-id";

/** A selector for every extension-owned style element. */
export const OWNED_STYLE_SELECTOR = `style[${REDESIGN_ID_ATTRIBUTE}]`;

/**
 * Event name that asks the floating widget to hide for a capture.
 *
 * The event is dispatched on the page DOM event target. A page without the
 * Slice 4 widget has no listener, which is not an error.
 */
export const CAPTURE_START_EVENT = "redesign-anything:capture-start";

/**
 * Event name that asks the floating widget to become visible again.
 */
export const CAPTURE_END_EVENT = "redesign-anything:capture-end";

/** Receives capture visibility changes; `visible` is false during capture. */
export type WidgetCaptureVisibilityHook = (visible: boolean) => void;

/** Removes one registered widget capture hook. */
export interface WidgetCaptureHookRegistration {
	dispose(): void;
}

/**
 * The optional floating-widget capture boundary.
 *
 * Registration is no-op safe: the widget may be absent, and a hook that
 * throws must not fail a capture. Events are dispatched on the shared page
 * DOM event target so an isolated widget can subscribe without importing
 * this module's state.
 */
export class WidgetCaptureHooks {
	readonly #target: EventTarget;
	readonly #hooks = new Set<WidgetCaptureVisibilityHook>();

	constructor(target: EventTarget) {
		this.#target = target;
	}

	/** The number of registered hooks. */
	get size(): number {
		return this.#hooks.size;
	}

	/**
	 * Register a hook and return its disposer.
	 *
	 * Registering the same function twice keeps a single subscription.
	 */
	register(hook: WidgetCaptureVisibilityHook): WidgetCaptureHookRegistration {
		this.#hooks.add(hook);
		let active = true;
		return {
			dispose: () => {
				if (!active) {
					return;
				}
				active = false;
				this.#hooks.delete(hook);
			},
		};
	}

	/**
	 * Announce a capture visibility change.
	 *
	 * The page event is dispatched first, then registered hooks run. Both are
	 * best effort: a listener or hook failure cannot abort a capture.
	 */
	setVisible(visible: boolean): void {
		const name = visible ? CAPTURE_END_EVENT : CAPTURE_START_EVENT;
		try {
			const EventConstructor =
				typeof CustomEvent === "function" ? CustomEvent : Event;
			this.#target.dispatchEvent(new EventConstructor(name));
		} catch {
			// A hostile page listener must not break capture preparation.
		}

		for (const hook of Array.from(this.#hooks)) {
			try {
				hook(visible);
			} catch {
				// A broken widget hook is ignored; the remaining hooks still run.
			}
		}
	}
}

/**
 * An opaque, independently releasable capture-suppression token.
 *
 * A token never touches durable pause state, storage, cache, or rule content.
 * Each call to {@link StyleInjector.beginCaptureSuppression} creates a new
 * token, and presentation stays suppressed while any token is active.
 */
export interface CaptureSuppressionToken {
	readonly id: symbol;
}

/**
 * A generation-protected handle for one in-flight reconciliation.
 *
 * `generation` identifies the request that created the token; `url` is the
 * document URL that request was computed for. The injector rejects a token
 * whose generation is no longer current, so an older asynchronous result can
 * never overwrite a newer one.
 */
export interface ReconciliationToken {
	generation: number;
	url: string;
}

/**
 * The single owner of injected CSS state.
 *
 * One instance owns the current rule list, the pause state, the URL and
 * generation of the latest reconciliation, and the map of rule IDs to the
 * style elements it created. Every source of state (synchronous cache
 * restoration, authoritative storage reconciliation, and later mutation or
 * navigation recovery) funnels through {@link converge}, which makes the DOM
 * match this state exactly and idempotently.
 */
export class StyleInjector {
	readonly #document: Document;

	#rules: readonly StyleRule[] = [];
	#paused = false;
	#url: string;
	#generation = 0;

	/** Rule ID to the single style element that currently represents it. */
	#elements = new Map<string, HTMLStyleElement>();

	/** Active capture-suppression tokens; presentation is off while non-empty. */
	#captureTokens = new Set<symbol>();

	constructor(document: Document, initialUrl: string) {
		this.#document = document;
		this.#url = initialUrl;
	}

	/** The rules that should currently be attached, in cascade order. */
	get currentRules(): readonly StyleRule[] {
		return this.#rules;
	}

	/** Whether the current origin is paused. */
	get paused(): boolean {
		return this.#paused;
	}

	/** The URL of the latest committed state. */
	get url(): string {
		return this.#url;
	}

	/** The generation of the latest reconciliation request. */
	get generation(): number {
		return this.#generation;
	}

	/**
	 * Whether extension-owned presentation is temporarily suppressed.
	 *
	 * This is independent of {@link paused}: suppression lasts only while a
	 * capture token is active and never changes the durable pause state or the
	 * rule CSS.
	 */
	get captureSuppressed(): boolean {
		return this.#captureTokens.size > 0;
	}

	/**
	 * Begin a temporary capture suppression.
	 *
	 * Attached style elements stay in place and keep their CSS, but their
	 * sheets are disabled so the page renders without redesign presentation.
	 * Newly inserted or reattached elements are suppressed by {@link converge}.
	 */
	beginCaptureSuppression(): CaptureSuppressionToken {
		const token = { id: Symbol("capture-suppression") };
		this.#captureTokens.add(token.id);
		this.converge();
		return token;
	}

	/**
	 * Release one capture suppression token.
	 *
	 * Remaining tokens keep presentation suppressed, so two overlapping
	 * captures cannot re-enable styles for each other.
	 *
	 * @returns `true` when the token was active and has now been released.
	 */
	releaseCaptureSuppression(token: CaptureSuppressionToken): boolean {
		if (!this.#captureTokens.delete(token.id)) {
			return false;
		}
		this.converge();
		return true;
	}

	/**
	 * Apply the synchronous startup state restored from the origin cache.
	 *
	 * This state is provisional and has no generation of its own; the first
	 * authoritative reconciliation receives generation 1.
	 */
	applyStartup(
		rules: readonly StyleRule[],
		paused: boolean,
		url: string,
	): void {
		this.#rules = rules;
		this.#paused = paused;
		this.#url = url;
		this.converge();
	}

	/**
	 * Start a reconciliation and return its generation-protected token.
	 *
	 * Every call increments the generation, so a result from an earlier call
	 * that resolves later is discarded by {@link commit}.
	 */
	beginReconciliation(url: string): ReconciliationToken {
		this.#generation += 1;
		return { generation: this.#generation, url };
	}

	/**
	 * Commit an authoritative reconciliation result when it is still current.
	 *
	 * @returns `true` when the token matched the latest generation and the
	 * state was applied; `false` when a newer reconciliation superseded it.
	 */
	commit(
		token: ReconciliationToken,
		rules: readonly StyleRule[],
		paused: boolean,
	): boolean {
		if (token.generation !== this.#generation) {
			return false;
		}

		this.#rules = rules;
		this.#paused = paused;
		this.#url = token.url;
		this.converge();
		return true;
	}

	/**
	 * Make the DOM match the current state exactly.
	 *
	 * The routine is idempotent:
	 *
	 * 1. Detached elements are forgotten before the scan.
	 * 2. Every element carrying {@link REDESIGN_ID_ATTRIBUTE} is inspected;
	 *    stale IDs and duplicate elements are removed.
	 * 3. Each desired rule reuses its adopted element, ensures its ID
	 *    attribute, and writes CSS text only when the text differs.
	 * 4. Elements are appended in cascade order only when the last children
	 *    of `document.documentElement` do not already match that order.
	 *
	 * A missing document root is not an error: the state stays computed and a
	 * later call attaches it once the root exists.
	 */
	converge(): void {
		const root = this.#document.documentElement;
		if (root === null) {
			return;
		}

		// Forget elements that a host replacement or removal detached.
		for (const [id, element] of this.#elements) {
			if (element.parentNode !== root) {
				this.#elements.delete(id);
			}
		}

		const desired = this.#paused ? [] : this.#rules;
		const suppressed = this.#captureTokens.size > 0;
		const desiredById = new Map<string, StyleRule>();
		for (const rule of desired) {
			desiredById.set(rule.id, rule);
		}

		// Remove stale extension-owned elements and duplicates. A duplicate is
		// any second element for the same desired rule ID. When the owned map
		// already names an element in this root, that element wins.
		const adopted = new Map<string, HTMLStyleElement>();
		for (const node of Array.from(
			root.querySelectorAll(OWNED_STYLE_SELECTOR),
		)) {
			const element = node as HTMLStyleElement;
			const id = element.getAttribute(REDESIGN_ID_ATTRIBUTE);

			if (id === null || !desiredById.has(id)) {
				element.remove();
				continue;
			}

			const owned = this.#elements.get(id);
			if (adopted.has(id) || (owned !== undefined && owned !== element)) {
				element.remove();
				continue;
			}

			adopted.set(id, element);
		}

		const nextElements = new Map<string, HTMLStyleElement>();
		const ordered: HTMLStyleElement[] = [];

		for (const rule of desired) {
			if (nextElements.has(rule.id)) {
				// A duplicate rule ID cannot own two style elements.
				continue;
			}

			const element =
				adopted.get(rule.id) ??
				this.#elements.get(rule.id) ??
				this.#document.createElement("style");

			if (element.getAttribute(REDESIGN_ID_ATTRIBUTE) !== rule.id) {
				element.setAttribute(REDESIGN_ID_ATTRIBUTE, rule.id);
			}

			if (element.textContent !== rule.css) {
				element.textContent = rule.css;
			}

			// Suppression disables presentation without removing the node or
			// rewriting its CSS, so releasing the token restores the exact same
			// element. A host re-enable is corrected on the next convergence.
			if (element.disabled !== suppressed) {
				element.disabled = suppressed;
			}

			nextElements.set(rule.id, element);
			ordered.push(element);
		}

		this.#elements = nextElements;

		if (!this.#hasTailOrder(root, ordered)) {
			for (const element of ordered) {
				root.appendChild(element);
			}
		}
	}

	/**
	 * Report whether `ordered` is already the exact last child run of `root`.
	 *
	 * Only this comparison decides whether elements are appended, so an
	 * already correct cascade produces no DOM writes at all.
	 */
	#hasTailOrder(root: Element, ordered: readonly HTMLStyleElement[]): boolean {
		const children = root.children;
		const start = children.length - ordered.length;
		if (start < 0) {
			return false;
		}

		for (let index = 0; index < ordered.length; index += 1) {
			if (children[start + index] !== ordered[index]) {
				return false;
			}
		}

		return true;
	}
}
