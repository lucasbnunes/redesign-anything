import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeStyleCache } from "./cache";
import { OWNED_STYLE_SELECTOR, REDESIGN_ID_ATTRIBUTE } from "./injector";

// The content entry must never pull React or a UI module into its startup
// path. Any static import of these modules makes this test fail immediately,
// because the mocked module throws while the entry is evaluated. The floating
// view may only be reached through a later dynamic import.
const uiImports = vi.hoisted(() => ({ attempts: 0 }));

vi.mock("react", () => {
	uiImports.attempts += 1;
	throw new Error("content startup must not import React");
});
vi.mock("react-dom/client", () => {
	uiImports.attempts += 1;
	throw new Error("content startup must not import React DOM");
});

const URL = window.location.href;
const ORIGIN = window.location.origin;
const HOST_SELECTOR = "[data-redesign-anything-floating-toggle]";

function chromeMock(): void {
	const storage = {
		local: {
			get() {
				// Stay pending so the test observes the synchronous cache state.
				return new Promise<Record<string, unknown>>(() => {});
			},
		},
		onChanged: {
			addListener() {},
			removeListener() {},
		},
	};
	Object.defineProperty(globalThis, "chrome", {
		configurable: true,
		value: { storage },
	});
}

beforeEach(() => {
	vi.resetModules();
	uiImports.attempts = 0;
	window.localStorage.clear();
	document.documentElement.replaceChildren();
	chromeMock();
});

afterEach(() => {
	Reflect.deleteProperty(globalThis, "chrome");
});

describe("content main entry", () => {
	it("starts the injector without importing UI code or mounting a view", async () => {
		writeStyleCache(
			[
				{
					id: "rule-cached",
					name: "Cached rule",
					urlPattern: URL,
					patternType: "exact",
					css: "body { color: teal; }",
					enabled: true,
					version: 1,
					updatedAt: 1_700_000_000_000,
					revisions: [{ version: 1, createdAt: 1_700_000_000_000 }],
				},
			],
			false,
			{ storage: window.localStorage, origin: ORIGIN, url: URL },
		);

		await import("./main");

		const styles = Array.from(
			document.documentElement.querySelectorAll<HTMLStyleElement>(
				OWNED_STYLE_SELECTOR,
			),
		);
		expect(styles).toHaveLength(1);
		expect(styles[0]?.getAttribute(REDESIGN_ID_ATTRIBUTE)).toBe("rule-cached");
		expect(styles[0]?.textContent).toBe("body { color: teal; }");

		// The removed demonstration mount must not return. The eligible cached
		// rule registers a body waiter, but no UI code is imported and no control
		// is mounted before the document body exists.
		expect(document.querySelector("#crxjs-app")).toBeNull();
		expect(document.querySelector("[data-reactroot]")).toBeNull();
		expect(document.querySelector(HOST_SELECTOR)).toBeNull();
		expect(uiImports.attempts).toBe(0);
	});
});
