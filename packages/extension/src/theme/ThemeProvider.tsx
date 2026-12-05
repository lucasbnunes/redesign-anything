/**
 * Applies the extension interface theme from the user's OS preference.
 *
 * HeroUI themes are CSS-driven: the `dark` class and `data-theme` attribute on
 * the document element select the dark variables. There is no theme switcher
 * yet, so this provider has no stored preference and always follows
 * `prefers-color-scheme`. The context exposes the resolved value to components
 * that cannot read CSS variables directly, such as the CodeMirror theme
 * selector.
 */
import {
	createContext,
	type ReactNode,
	useContext,
	useLayoutEffect,
	useSyncExternalStore,
} from "react";

/** The concrete theme applied to the document. */
export type ResolvedTheme = "light" | "dark";

const PREFERS_DARK_MEDIA = "(prefers-color-scheme: dark)";

const ThemeContext = createContext<ResolvedTheme>("light");

function colorSchemeQuery(): MediaQueryList | null {
	if (
		typeof window === "undefined" ||
		typeof window.matchMedia !== "function"
	) {
		return null;
	}
	return window.matchMedia(PREFERS_DARK_MEDIA);
}

function subscribeToColorScheme(onChange: () => void): () => void {
	const query = colorSchemeQuery();
	if (query === null) {
		return () => undefined;
	}
	query.addEventListener("change", onChange);
	return () => {
		query.removeEventListener("change", onChange);
	};
}

function readColorScheme(): ResolvedTheme {
	return colorSchemeQuery()?.matches === true ? "dark" : "light";
}

function applyTheme(theme: ResolvedTheme): void {
	if (typeof document === "undefined") {
		return;
	}
	const root = document.documentElement;
	root.classList.toggle("dark", theme === "dark");
	root.classList.toggle("light", theme === "light");
	root.setAttribute("data-theme", theme);
}

/** Props for {@link ThemeProvider}. */
export interface ThemeProviderProps {
	children: ReactNode;
}

/** Follow the user's OS color-scheme preference for the whole app. */
export function ThemeProvider({ children }: ThemeProviderProps) {
	const theme = useSyncExternalStore<ResolvedTheme>(
		subscribeToColorScheme,
		readColorScheme,
		() => "light",
	);

	useLayoutEffect(() => {
		applyTheme(theme);
	}, [theme]);

	return (
		<ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>
	);
}

/** Read the concrete theme applied by {@link ThemeProvider}. */
export function useResolvedTheme(): ResolvedTheme {
	return useContext(ThemeContext);
}
