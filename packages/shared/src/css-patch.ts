/**
 * One literal search-and-replace operation in an atomic CSS patch.
 *
 * Both fields are treated as plain text: `search` is never compiled as a
 * regular expression, and `replacement` never expands `$&`, `$1`, or similar
 * replacement patterns.
 */
export interface CssPatch {
	search: string;
	replacement: string;
}

/**
 * The outcome of {@link applyCssPatch}.
 *
 * On failure the patched text is intentionally absent so callers cannot
 * persist a partially applied result.
 */
export type CssPatchResult =
	| { ok: true; css: string }
	| { ok: false; failingIndex: number };

/**
 * Normalize line endings to LF.
 *
 * Converts CRLF pairs and lone CR characters, so patches authored with LF
 * searches apply to stylesheets written on any platform.
 */
export function normalizeCssNewlines(css: string): string {
	return css.replace(/\r\n?/g, "\n");
}

/**
 * Count case-sensitive, literal occurrences of `search` in `text`.
 *
 * An empty search string is not a valid patch target and counts as zero
 * occurrences, because it would otherwise match at every position.
 */
export function countLiteralOccurrences(text: string, search: string): number {
	if (search.length === 0) {
		return 0;
	}

	let count = 0;
	let index = text.indexOf(search);
	while (index !== -1) {
		count += 1;
		index = text.indexOf(search, index + search.length);
	}
	return count;
}

/**
 * Apply ordered CSS search-and-replace patches atomically.
 *
 * The input is normalized to LF line endings first. Each patch is then
 * applied to the current text only when its search string occurs exactly
 * once. If any patch matches zero or multiple times, the whole operation
 * fails with its zero-based `failingIndex` and no text is returned.
 *
 * The input string and patch list are never mutated.
 */
export function applyCssPatch(
	css: string,
	patches: readonly CssPatch[],
): CssPatchResult {
	let text = normalizeCssNewlines(css);

	for (const [index, patch] of patches.entries()) {
		if (countLiteralOccurrences(text, patch.search) !== 1) {
			return { ok: false, failingIndex: index };
		}

		const start = text.indexOf(patch.search);
		text =
			text.slice(0, start) +
			patch.replacement +
			text.slice(start + patch.search.length);
	}

	return { ok: true, css: text };
}
