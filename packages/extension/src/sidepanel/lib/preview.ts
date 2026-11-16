/**
 * Debounced writer for the ephemeral CSS preview overlay.
 *
 * A preview is never a rule mutation: it writes only the `cssPreviews`
 * storage key, which the content injector overlays while `baseVersion` still
 * equals the committed rule version. Typing therefore cannot rotate revision
 * history or sync anything, and the editor only removes its own entry when the
 * draft stops applying.
 *
 * The writer is React-free so the debounce, the deduplication, and the
 * cancel-before-commit ordering are testable without rendering.
 */
import type { CssPreviewEntry } from "@redesign-anything/shared";
import type { SidePanelChromeAdapter } from "./chrome-adapter";

/** The default quiet period before a draft reaches the page. */
export const DEFAULT_PREVIEW_DEBOUNCE_MS = 200;

/** The adapter surface the writer needs. */
export type PreviewWriterAdapter = Pick<
	SidePanelChromeAdapter,
	"writePreview" | "removePreview"
>;

/** Construction options for {@link PreviewWriter}. */
export interface PreviewWriterOptions {
	adapter: PreviewWriterAdapter;
	/** The quiet period before a scheduled draft is written. */
	delayMs?: number;
}

/** One scheduled draft. */
interface PendingPreview {
	ruleId: string;
	entry: CssPreviewEntry;
}

function isSamePreview(a: PendingPreview, b: PendingPreview): boolean {
	return (
		a.ruleId === b.ruleId &&
		a.entry.baseVersion === b.entry.baseVersion &&
		a.entry.css === b.entry.css
	);
}

/**
 * Coalesce draft changes into one preview write per quiet period.
 *
 * `schedule` restarts the timer on every call, so a burst of keystrokes
 * produces a single storage write. `cancel` drops the scheduled write without
 * touching storage, which is what a commit needs: the preview entry is removed
 * only after the committed record is confirmed, so no trailing write can
 * resurrect a draft against a stale version.
 */
export class PreviewWriter {
	readonly #adapter: PreviewWriterAdapter;
	readonly #delayMs: number;

	#timer: ReturnType<typeof setTimeout> | null = null;
	#pending: PendingPreview | null = null;
	#lastWritten: PendingPreview | null = null;

	constructor(options: PreviewWriterOptions) {
		this.#adapter = options.adapter;
		this.#delayMs = options.delayMs ?? DEFAULT_PREVIEW_DEBOUNCE_MS;
	}

	/**
	 * Schedule one preview write for the draft.
	 *
	 * The write is fire-and-forget: a preview failure restores committed CSS,
	 * so it must never surface as a rule error or block the editor.
	 */
	schedule(ruleId: string, baseVersion: number, css: string): void {
		this.#pending = { ruleId, entry: { css, baseVersion } };
		this.#clearTimer();
		this.#timer = setTimeout(() => {
			this.#timer = null;
			this.#flush();
		}, this.#delayMs);
	}

	/** Drop the scheduled write; a previously written entry stays. */
	cancel(): void {
		this.#clearTimer();
		this.#pending = null;
	}

	/**
	 * Cancel the scheduled write and remove the stored entry.
	 *
	 * Removal is best-effort: a failed write only leaves an entry that the
	 * `baseVersion` guard makes inert as soon as the rule changes.
	 */
	async remove(ruleId: string): Promise<void> {
		this.cancel();
		this.#lastWritten = null;
		try {
			await this.#adapter.removePreview(ruleId);
		} catch {
			// Best-effort: committed CSS is the safe fallback.
		}
	}

	/** Cancel any scheduled write; used when the panel unmounts. */
	dispose(): void {
		this.cancel();
	}

	#flush(): void {
		const next = this.#pending;
		this.#pending = null;
		if (next === null) {
			return;
		}
		// An identical draft is already on the page; writing it again would
		// only emit a storage change for no visual effect.
		if (this.#lastWritten !== null && isSamePreview(this.#lastWritten, next)) {
			return;
		}
		this.#lastWritten = next;
		void this.#adapter
			.writePreview(next.ruleId, next.entry)
			.catch(() => undefined);
	}

	#clearTimer(): void {
		if (this.#timer !== null) {
			clearTimeout(this.#timer);
			this.#timer = null;
		}
	}
}
