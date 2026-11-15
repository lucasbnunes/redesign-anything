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
