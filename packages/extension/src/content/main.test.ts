import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeStyleCache } from "./cache";
import { OWNED_STYLE_SELECTOR, REDESIGN_ID_ATTRIBUTE } from "./injector";

// The content entry must never pull React or a UI module into its startup
// path. Any import of these modules makes this test fail immediately.
vi.mock("react", () => {
	throw new Error("content startup must not import React");
});
vi.mock("react-dom/client", () => {
	throw new Error("content startup must not import React DOM");
});

const URL = window.location.href;
const ORIGIN = window.location.origin;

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

		// The removed demonstration mount must not return.
		expect(document.querySelector("#crxjs-app")).toBeNull();
		expect(document.querySelector("[data-reactroot]")).toBeNull();
	});
});
