/**
 * Shared color-scheme resolution for extension surfaces.
 *
 * The Side Panel and Popup apply the resolved value to the document element.
 * The in-page floating control applies the same value to its shadow host, so
 * both surfaces follow the same `prefers-color-scheme` signal and select the
 * same theme tokens.
 */

/** The concrete theme applied to an element. */
export type ResolvedTheme = "light" | "dark";

const PREFERS_DARK_MEDIA = "(prefers-color-scheme: dark)";

/** Read the OS color-scheme media query for one view, when it is available. */
function colorSchemeQuery(
	view: Window | null | undefined,
): MediaQueryList | null {
	if (view === null || view === undefined) {
		return null;
	}
	if (typeof view.matchMedia !== "function") {
		return null;
	}
	return view.matchMedia(PREFERS_DARK_MEDIA);
}

/** Resolve the current OS color-scheme preference, defaulting to light. */
export function readColorScheme(
	view: Window | null | undefined,
): ResolvedTheme {
	return colorSchemeQuery(view)?.matches === true ? "dark" : "light";
}

/** Subscribe to OS color-scheme changes for one view. */
export function subscribeToColorScheme(
	view: Window | null | undefined,
	onChange: () => void,
): () => void {
	const query = colorSchemeQuery(view);
	if (query === null) {
		return () => undefined;
	}
	query.addEventListener("change", onChange);
	return () => {
		query.removeEventListener("change", onChange);
	};
}

/** Apply a resolved theme to a document root or a shadow host. */
export function applyThemeToElement(
	element: HTMLElement,
	theme: ResolvedTheme,
): void {
	element.classList.toggle("dark", theme === "dark");
	element.classList.toggle("light", theme === "light");
	element.setAttribute("data-theme", theme);
}
