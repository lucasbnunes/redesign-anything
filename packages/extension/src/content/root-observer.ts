/**
 * Watches the document for DOM changes that can disturb the injected cascade.
 *
 * The observer follows the current document element even when the host page
 * replaces it. Every reported change runs the supplied callback, which is the
 * same idempotent convergence routine used by startup, storage, and navigation
 * paths.
 */
export type RootChangeListener = () => void;

/**
 * A self-rebinding observer for the document root.
 *
 * Two observation targets are required:
 *
 * - `document` with `childList` detects the initial creation of the root and
 *   any later replacement of `document.documentElement`.
 * - The current root with `childList` and `subtree` detects host removals of
 *   extension styles and host stylesheet additions anywhere in the document.
 *
 * Rebinding disconnects every previous observation so the old root cannot
 * deliver changes after replacement.
 */
export class DocumentRootObserver {
	readonly #document: Document;
	readonly #onChange: RootChangeListener;
	readonly #observer: MutationObserver;
	#root: Element | null = null;

	constructor(
		document: Document,
		Observer: typeof MutationObserver,
		onChange: RootChangeListener,
	) {
		this.#document = document;
		this.#onChange = onChange;
		this.#observer = new Observer(() => {
			this.#handleMutations();
		});
	}

	/** The root currently being observed, or `null` while it does not exist. */
	get root(): Element | null {
		return this.#root;
	}

	/**
	 * Observe the document and, when available, its current root.
	 *
	 * The caller is responsible for the initial convergence; this method only
	 * establishes the observation targets.
	 */
	start(): void {
		this.#bind(this.#document.documentElement);
	}

	/** Stop observing and forget the bound root. Safe to call repeatedly. */
	disconnect(): void {
		this.#observer.disconnect();
		this.#root = null;
	}

	#bind(root: Element | null): void {
		this.#observer.disconnect();
		this.#root = root;

		this.#observer.observe(this.#document, { childList: true });

		if (root !== null) {
			this.#observer.observe(root, { childList: true, subtree: true });
		}
	}

	#handleMutations(): void {
		const root = this.#document.documentElement;
		if (root !== this.#root) {
			this.#bind(root);
		}

		this.#onChange();
	}
}
