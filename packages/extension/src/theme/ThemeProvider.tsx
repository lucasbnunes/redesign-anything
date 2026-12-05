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
import {
	applyThemeToElement,
	type ResolvedTheme,
	readColorScheme,
	subscribeToColorScheme,
} from "./color-scheme";

export type { ResolvedTheme } from "./color-scheme";

const ThemeContext = createContext<ResolvedTheme>("light");

function view(): Window | null {
	return typeof window === "undefined" ? null : window;
}

function subscribe(onChange: () => void): () => void {
	return subscribeToColorScheme(view(), onChange);
}

function read(): ResolvedTheme {
	return readColorScheme(view());
}

/** Props for {@link ThemeProvider}. */
export interface ThemeProviderProps {
	children: ReactNode;
}

/** Follow the user's OS color-scheme preference for the whole app. */
export function ThemeProvider({ children }: ThemeProviderProps) {
	const theme = useSyncExternalStore<ResolvedTheme>(
		subscribe,
		read,
		() => "light",
	);

	useLayoutEffect(() => {
		if (typeof document === "undefined") {
			return;
		}
		applyThemeToElement(document.documentElement, theme);
	}, [theme]);

	return (
		<ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>
	);
}

/** Read the concrete theme applied by {@link ThemeProvider}. */
export function useResolvedTheme(): ResolvedTheme {
	return useContext(ThemeContext);
}
