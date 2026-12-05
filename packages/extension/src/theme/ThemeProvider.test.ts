/**
 * Theme provider contract tests.
 *
 * The provider follows the OS color-scheme preference because there is no
 * theme switcher yet. These tests drive the preference directly and check the
 * document class, the data attribute, and the reactive update.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThemeProvider, useResolvedTheme } from "./ThemeProvider";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

interface MediaQueryHarness {
	setMatches(matches: boolean): void;
}

let originalMatchMedia: typeof window.matchMedia;
let root: Root | null = null;
let container: HTMLElement | null = null;

function installMediaQuery(initialMatches: boolean): MediaQueryHarness {
	let listener: (() => void) | null = null;
	const media = {
		matches: initialMatches,
		media: "(prefers-color-scheme: dark)",
		onchange: null,
		addEventListener: (_type: string, next: () => void) => {
			listener = next;
		},
		removeEventListener: () => {
			listener = null;
		},
		addListener: () => undefined,
		removeListener: () => undefined,
		dispatchEvent: () => true,
	};

	window.matchMedia = (() => media) as unknown as typeof window.matchMedia;

	return {
		setMatches(matches: boolean): void {
			media.matches = matches;
			listener?.();
		},
	};
}

function themeProbe() {
	return createElement(ThemeProbe);
}

function ThemeProbe() {
	const theme = useResolvedTheme();
	return createElement("span", { "data-theme-probe": theme }, theme);
}

async function mount(): Promise<void> {
	container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
	await act(async () => {
		root?.render(createElement(ThemeProvider, null, themeProbe()));
	});
}

beforeEach(() => {
	originalMatchMedia = window.matchMedia;
	document.documentElement.classList.remove("light", "dark");
	document.documentElement.removeAttribute("data-theme");
});

afterEach(async () => {
	if (root !== null) {
		await act(async () => {
			root?.unmount();
		});
		root = null;
	}
	container?.remove();
	container = null;
	window.matchMedia = originalMatchMedia;
	document.documentElement.classList.remove("light", "dark");
	document.documentElement.removeAttribute("data-theme");
});

describe("ThemeProvider", () => {
	it("applies the dark theme when the user prefers dark", async () => {
		installMediaQuery(true);

		await mount();

		expect(document.documentElement.classList.contains("dark")).toBe(true);
		expect(document.documentElement.classList.contains("light")).toBe(false);
		expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
		expect(container?.textContent).toBe("dark");
	});

	it("follows preference changes while mounted", async () => {
		const media = installMediaQuery(true);

		await mount();

		await act(async () => {
			media.setMatches(false);
		});

		expect(document.documentElement.classList.contains("light")).toBe(true);
		expect(document.documentElement.classList.contains("dark")).toBe(false);
		expect(document.documentElement.getAttribute("data-theme")).toBe("light");
		expect(container?.textContent).toBe("light");
	});
});
