import { act } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	failureResponse,
	type RecordingBridge,
	recordingBridge,
	successResponse,
} from "./test/floating-control-fakes";
import {
	DRAG_ACTIVATION_THRESHOLD_PX,
	FLOATING_TOGGLE_ERROR_MESSAGE,
	FLOATING_TOGGLE_Z_INDEX,
	mountFloatingToggle,
} from "./views/FloatingToggle";
import {
	FLOATING_TOGGLE_HOST_SELECTOR,
	type FloatingToggleHandle,
} from "./views/floating-toggle-contract";
import iconCoreLogo from "../../public/icons/icon-core.svg";
import iconCoreLogoRaw from "../../public/icons/icon-core.svg?raw";
import iconLogo from "../../public/icons/icon.svg";
import iconLogoRaw from "../../public/icons/icon.svg?raw";

const ORIGIN = "https://example.test";

function setActEnvironment(): void {
	(
		globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
	).IS_REACT_ACT_ENVIRONMENT = true;
}

setActEnvironment();

function setViewport(width: number, height: number): void {
	Object.defineProperty(window, "innerWidth", {
		configurable: true,
		value: width,
	});
	Object.defineProperty(window, "innerHeight", {
		configurable: true,
		value: height,
	});
}

interface MediaQueryHarness {
	setMatches(matches: boolean): void;
	restore(): void;
}

function installMediaQuery(initialMatches: boolean): MediaQueryHarness {
	const original = window.matchMedia;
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
		restore(): void {
			window.matchMedia = original;
		},
	};
}

interface Mounted {
	handle: FloatingToggleHandle;
	shadow: ShadowRoot;
	bridge: RecordingBridge;
}

let mounted: Mounted | null = null;

async function mount(
	options: { origin?: string; paused?: boolean; bridge?: RecordingBridge } = {},
): Promise<Mounted> {
	const bridge =
		options.bridge ??
		recordingBridge(async (origin, paused) => successResponse(origin, paused));
	const origin = options.origin ?? ORIGIN;
	let handle!: FloatingToggleHandle;

	await act(async () => {
		handle = mountFloatingToggle({
			document,
			origin,
			paused: options.paused ?? false,
			bridge: bridge.bridge,
		});
	});

	const shadow = handle.host.shadowRoot;
	if (shadow === null) {
		throw new Error("expected an open shadow root");
	}

	mounted = { handle, shadow, bridge };
	return mounted;
}

function surface(shadow: ShadowRoot): HTMLElement {
	const element = shadow.querySelector<HTMLElement>(".surface");
	if (element === null) {
		throw new Error("expected the control surface");
	}
	return element;
}

function buttonByName(shadow: ShadowRoot, name: string): HTMLButtonElement {
	const buttons = Array.from(shadow.querySelectorAll("button"));
	const button = buttons.find(
		(candidate) =>
			candidate.getAttribute("aria-label") === name ||
			candidate.textContent?.trim() === name,
	);
	if (button === undefined) {
		throw new Error(`expected a button named ${name}`);
	}
	return button;
}

async function activate(element: HTMLElement): Promise<void> {
	await act(async () => {
		element.dispatchEvent(
			new MouseEvent("click", { bubbles: true, cancelable: true }),
		);
		await Promise.resolve();
		await Promise.resolve();
	});
}

async function update(
	handle: FloatingToggleHandle,
	paused: boolean,
): Promise<void> {
	await act(async () => {
		handle.update({ origin: ORIGIN, paused });
	});
}

async function expandControl(shadow: ShadowRoot): Promise<void> {
	await activate(buttonByName(shadow, "Expand redesign control"));
}

function pillLogo(shadow: ShadowRoot): HTMLImageElement {
	const logo = shadow.querySelector<HTMLImageElement>(".pill img.pill-logo");
	if (logo === null) {
		throw new Error("expected the minimized pill logo");
	}
	return logo;
}

function pillLogoSrc(shadow: ShadowRoot): string | null {
	return pillLogo(shadow).getAttribute("src");
}

async function pointer(
	shadow: ShadowRoot,
	type: "pointerdown" | "pointermove" | "pointerup",
	x: number,
	y: number,
): Promise<void> {
	await act(async () => {
		surface(shadow).dispatchEvent(
			new MouseEvent(type, {
				bubbles: true,
				cancelable: true,
				button: 0,
				buttons: type === "pointerup" ? 0 : 1,
				clientX: x,
				clientY: y,
			}),
		);
	});
}

async function drag(
	shadow: ShadowRoot,
	from: { x: number; y: number },
	to: { x: number; y: number },
): Promise<void> {
	await pointer(shadow, "pointerdown", from.x, from.y);
	await pointer(shadow, "pointermove", to.x, to.y);
	await pointer(shadow, "pointerup", to.x, to.y);
}

function hostStyle(handle: FloatingToggleHandle, property: string): string {
	return handle.host.style.getPropertyValue(property);
}

beforeEach(() => {
	window.localStorage.clear();
	document.head.replaceChildren();
	document.body.replaceChildren();
	setViewport(1000, 800);
});

afterEach(async () => {
	const current = mounted;
	mounted = null;
	if (current !== null) {
		await act(async () => {
			current.handle.unmount();
		});
	}
});

describe("floating toggle isolation", () => {
	it("renders in an open, isolated shadow root with a reset fixed host", async () => {
		const { handle, shadow } = await mount();

		expect(handle.host.shadowRoot).toBe(shadow);
		expect(handle.host.parentElement).toBe(document.body);
		expect(document.querySelector(FLOATING_TOGGLE_HOST_SELECTOR)).toBe(
			handle.host,
		);

		// The stylesheet is inline text inside the shadow root only.
		const style = shadow.querySelector("style");
		expect(style?.textContent).toContain(":host");
		expect(document.head.querySelector("style")).toBeNull();
		expect(document.body.querySelector("style")).toBeNull();

		// Interactive visuals stay scoped to the shadow tree.
		expect(shadow.querySelector(".surface")).not.toBeNull();
		expect(document.querySelector(".surface")).toBeNull();
		expect(document.querySelector(".pill")).toBeNull();

		// The host is reset inline at maximum stacking priority.
		expect(hostStyle(handle, "all")).toBe("initial");
		expect(hostStyle(handle, "position")).toBe("fixed");
		expect(hostStyle(handle, "display")).toBe("block");
		expect(hostStyle(handle, "z-index")).toBe(FLOATING_TOGGLE_Z_INDEX);
		expect(handle.host.style.getPropertyPriority("z-index")).toBe("important");
		expect(handle.host.style.getPropertyPriority("all")).toBe("important");
		expect(handle.host.getAttribute("data-capture-hidden")).toBe("false");
	});

	it("uses the shared theme tokens and follows the OS color scheme", async () => {
		const media = installMediaQuery(false);

		try {
			const { handle, shadow } = await mount();
			const style = shadow.querySelector("style");

			expect(style?.textContent).toContain(
				"--floating-toggle-surface: var(--surface)",
			);
			expect(style?.textContent).toContain(
				"--floating-toggle-ink: var(--foreground)",
			);
			expect(style?.textContent).toContain("--surface: #ffffff");
			expect(style?.textContent).toContain(
				"--floating-toggle-accent: var(--indicator-active)",
			);
			expect(style?.textContent).toContain(
				"--floating-toggle-paused: var(--indicator-paused)",
			);
			expect(style?.textContent).toContain(
				"--floating-toggle-radius: calc(var(--radius) * 2)",
			);
			expect(style?.textContent).not.toContain("--floating-toggle-warning");
			expect(style?.textContent).not.toContain("var(--success)");
			expect(style?.textContent).not.toContain("var(--warning)");
			expect(handle.host.classList.contains("light")).toBe(true);
			expect(handle.host.getAttribute("data-theme")).toBe("light");

			media.setMatches(true);

			expect(handle.host.classList.contains("dark")).toBe(true);
			expect(handle.host.classList.contains("light")).toBe(false);
			expect(handle.host.getAttribute("data-theme")).toBe("dark");
		} finally {
			media.restore();
		}
	});
});

describe("floating toggle pause action", () => {
	it("sends the exact origin and shows a pending state without optimistically flipping", async () => {
		const origin = "https://example.test:8443";
		let resolveRequest!: (response: ReturnType<typeof successResponse>) => void;
		const bridge = recordingBridge(
			() =>
				new Promise<ReturnType<typeof successResponse>>((resolve) => {
					resolveRequest = resolve;
				}),
		);
		const { shadow } = await mount({ origin, bridge });
		await expandControl(shadow);

		const action = buttonByName(shadow, "Pause redesign");
		await act(async () => {
			action.dispatchEvent(
				new MouseEvent("click", { bubbles: true, cancelable: true }),
			);
		});

		expect(bridge.calls).toEqual([{ origin, paused: true }]);
		expect(action.disabled).toBe(true);
		expect(surface(shadow).getAttribute("data-pending")).toBe("true");
		expect(surface(shadow).getAttribute("aria-busy")).toBe("true");
		// The label still reflects the authoritative state.
		expect(buttonByName(shadow, "Pause redesign")).toBe(action);

		await act(async () => {
			resolveRequest(successResponse(origin, true));
			await Promise.resolve();
		});

		expect(action.disabled).toBe(false);
		expect(buttonByName(shadow, "Pause redesign")).toBe(action);
	});

	it("follows the authoritative paused state fed by the lifecycle manager", async () => {
		const { shadow, handle } = await mount({ paused: false });
		await expandControl(shadow);
		const action = buttonByName(shadow, "Pause redesign");

		await activate(action);
		expect(buttonByName(shadow, "Pause redesign")).toBe(action);

		await update(handle, true);
		const resume = buttonByName(shadow, "Resume redesign");
		expect(hostStyle(handle, "left")).not.toBe("");

		await activate(resume);
		expect(mounted?.bridge.calls).toEqual([
			{ origin: ORIGIN, paused: true },
			{ origin: ORIGIN, paused: false },
		]);
	});

	it("shows a bounded error and leaves the ready state for a corrected refresh", async () => {
		const bridge = recordingBridge(async () =>
			failureResponse("STORAGE_WRITE_FAILED", "The write failed"),
		);
		const { shadow, handle } = await mount({ bridge });
		await expandControl(shadow);

		await activate(buttonByName(shadow, "Pause redesign"));

		const alert = shadow.querySelector('[role="alert"]');
		expect(alert?.textContent).toBe(FLOATING_TOGGLE_ERROR_MESSAGE);
		expect(buttonByName(shadow, "Pause redesign")).toBeDefined();
		expect(bridge.calls).toEqual([{ origin: ORIGIN, paused: true }]);

		// A corrected authoritative refresh clears the stale error.
		await update(handle, true);
		expect(shadow.querySelector('[role="alert"]')).toBeNull();
		expect(buttonByName(shadow, "Resume redesign")).toBeDefined();
	});
});

describe("floating toggle dragging", () => {
	it("snaps to every nearest corner and never activates pause", async () => {
		const { shadow, handle, bridge } = await mount();
		await expandControl(shadow);

		expect(handle.host.getAttribute("data-corner")).toBe("bottom-right");
		expect(hostStyle(handle, "left")).toBe("984px");
		expect(hostStyle(handle, "top")).toBe("784px");

		await drag(shadow, { x: 984, y: 784 }, { x: 20, y: 20 });
		expect(handle.host.getAttribute("data-corner")).toBe("top-left");
		expect(hostStyle(handle, "left")).toBe("16px");
		expect(hostStyle(handle, "top")).toBe("16px");

		await drag(shadow, { x: 16, y: 16 }, { x: 980, y: 780 });
		expect(handle.host.getAttribute("data-corner")).toBe("bottom-right");
		expect(hostStyle(handle, "left")).toBe("984px");
		expect(hostStyle(handle, "top")).toBe("784px");

		await drag(shadow, { x: 984, y: 784 }, { x: 20, y: 780 });
		expect(handle.host.getAttribute("data-corner")).toBe("bottom-left");
		expect(hostStyle(handle, "left")).toBe("16px");
		expect(hostStyle(handle, "top")).toBe("784px");

		await drag(shadow, { x: 16, y: 784 }, { x: 980, y: 20 });
		expect(handle.host.getAttribute("data-corner")).toBe("top-right");
		expect(hostStyle(handle, "left")).toBe("984px");
		expect(hostStyle(handle, "top")).toBe("16px");

		expect(bridge.calls).toHaveLength(0);
	});

	it("clamps inside a small viewport and follows resize", async () => {
		setViewport(180, 120);
		const { shadow, handle } = await mount();
		await expandControl(shadow);

		expect(hostStyle(handle, "left")).toBe("164px");
		expect(hostStyle(handle, "top")).toBe("104px");

		await drag(shadow, { x: 160, y: 100 }, { x: 900, y: 900 });
		expect(Number.parseFloat(hostStyle(handle, "left"))).toBeLessThanOrEqual(
			180,
		);
		expect(Number.parseFloat(hostStyle(handle, "top"))).toBeLessThanOrEqual(
			120,
		);

		await act(async () => {
			setViewport(120, 90);
			window.dispatchEvent(new Event("resize"));
		});

		expect(hostStyle(handle, "left")).toBe("104px");
		expect(hostStyle(handle, "top")).toBe("74px");
		expect(Number.parseFloat(hostStyle(handle, "left"))).toBeGreaterThanOrEqual(
			0,
		);
		expect(Number.parseFloat(hostStyle(handle, "top"))).toBeGreaterThanOrEqual(
			0,
		);
	});

	it("distinguishes a small press from a completed drag", async () => {
		const { shadow, bridge } = await mount();
		await expandControl(shadow);
		const action = buttonByName(shadow, "Pause redesign");

		await pointer(shadow, "pointerdown", 400, 400);
		await pointer(
			shadow,
			"pointermove",
			400 + DRAG_ACTIVATION_THRESHOLD_PX - 1,
			400,
		);
		await pointer(shadow, "pointerup", 400, 400);
		await activate(action);
		expect(bridge.calls).toHaveLength(1);

		await drag(shadow, { x: 400, y: 400 }, { x: 460, y: 460 });
		await activate(action);
		expect(bridge.calls).toHaveLength(1);

		// The suppression applies only to the activation after the drag.
		await activate(action);
		expect(bridge.calls).toHaveLength(2);
	});

	it("keeps buttons keyboard operable", async () => {
		const { shadow, bridge } = await mount();
		await expandControl(shadow);
		const action = buttonByName(shadow, "Pause redesign");

		expect(action.tagName).toBe("BUTTON");

		const enter = new KeyboardEvent("keydown", {
			key: "Enter",
			bubbles: true,
			cancelable: true,
		});
		const space = new KeyboardEvent("keydown", {
			key: " ",
			bubbles: true,
			cancelable: true,
		});
		await act(async () => {
			action.dispatchEvent(enter);
			action.dispatchEvent(space);
		});

		expect(enter.defaultPrevented).toBe(false);
		expect(space.defaultPrevented).toBe(false);

		action.focus();

		await activate(action);
		expect(bridge.calls).toEqual([{ origin: ORIGIN, paused: true }]);
	});
});

describe("floating toggle snap preview", () => {
	it("marks the target corner and moves it when the drag crosses a midline", async () => {
		const { shadow, handle } = await mount();
		await expandControl(shadow);

		expect(handle.host.hasAttribute("data-snap-corner")).toBe(false);

		await pointer(shadow, "pointerdown", 984, 784);
		await pointer(shadow, "pointermove", 20, 20);
		expect(handle.host.getAttribute("data-snap-corner")).toBe("top-left");

		await pointer(shadow, "pointermove", 980, 780);
		expect(handle.host.getAttribute("data-snap-corner")).toBe("bottom-right");

		await pointer(shadow, "pointerup", 980, 780);
		expect(handle.host.hasAttribute("data-snap-corner")).toBe(false);
	});

	it("shows a non-interactive ghost at the landing corner while dragging", async () => {
		const { shadow, handle } = await mount();
		await expandControl(shadow);

		expect(shadow.querySelector(".ghost")).toBeNull();

		await pointer(shadow, "pointerdown", 984, 784);
		await pointer(shadow, "pointermove", 20, 20);

		// The pointer still moves the host instantly during the drag.
		expect(hostStyle(handle, "left")).toBe("20px");
		expect(hostStyle(handle, "top")).toBe("20px");

		const ghost = shadow.querySelector<HTMLElement>(".ghost");
		expect(ghost).not.toBeNull();
		expect(surface(shadow).getAttribute("data-dragging")).toBe("true");
		expect(ghost?.getAttribute("aria-hidden")).toBe("true");
		expect(ghost?.style.getPropertyValue("left")).toBe("16px");
		expect(ghost?.style.getPropertyValue("top")).toBe("16px");

		await pointer(shadow, "pointermove", 980, 780);
		expect(ghost?.style.getPropertyValue("left")).toBe("984px");
		expect(ghost?.style.getPropertyValue("top")).toBe("784px");

		await pointer(shadow, "pointerup", 980, 780);
		expect(shadow.querySelector(".ghost")).toBeNull();
		expect(surface(shadow).getAttribute("data-dragging")).toBe("false");
		expect(handle.host.hasAttribute("data-snap-corner")).toBe(false);
	});

	it("shows no ghost for a press below the drag threshold", async () => {
		const { shadow } = await mount();

		await pointer(shadow, "pointerdown", 400, 400);
		await pointer(
			shadow,
			"pointermove",
			400 + DRAG_ACTIVATION_THRESHOLD_PX - 1,
			400,
		);
		expect(shadow.querySelector(".ghost")).toBeNull();

		await pointer(shadow, "pointerup", 400, 400);
		expect(shadow.querySelector(".ghost")).toBeNull();
	});

	it("states the snap rule on the surface before dragging", async () => {
		const { shadow } = await mount();

		expect(surface(shadow).getAttribute("title")).toBe(
			"Drag to move. It snaps to the nearest corner.",
		);
	});

	it("styles the ghost, dims the drag source, and animates the settle", async () => {
		const { shadow } = await mount();
		const css = shadow.querySelector("style")?.textContent ?? "";
		const ghostRule = /\.ghost\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";

		expect(ghostRule).toContain("pointer-events: none");
		expect(ghostRule).toContain("var(--floating-toggle-accent)");
		expect(ghostRule).toContain("background: color-mix(");
		expect(ghostRule).not.toContain("box-shadow");
		expect(ghostRule).toContain("border-radius: var(--floating-toggle-radius)");
		expect(css).toMatch(
			/\.surface\[data-dragging="true"\]\s*\{[^}]*opacity:\s*0\.6/,
		);
		expect(css).toContain(
			"transition: left 160ms var(--floating-toggle-ease), top 160ms var(--floating-toggle-ease) !important;",
		);
		expect(css).toMatch(
			/:host\(\[data-dragging="true"\]\)\s*\{[^}]*transition:\s*none !important/,
		);
	});
});

describe("floating toggle minimized default", () => {
	it("starts minimized on a fresh mount", async () => {
		const { shadow, handle } = await mount();

		expect(handle.host.getAttribute("data-collapsed")).toBe("true");
		expect(buttonByName(shadow, "Expand redesign control")).toBeDefined();
		expect(shadow.querySelector(".action")).toBeNull();
		expect(
			shadow.querySelector('[aria-label="Pause redesign"]'),
		).toBeNull();
		expect(
			Array.from(shadow.querySelectorAll("button")).some(
				(candidate) =>
					candidate.textContent?.trim() === "Pause redesign" ||
					candidate.textContent?.trim() === "Resume redesign",
			),
		).toBe(false);
	});

	it("preserves the minimized presentation across an authoritative paused refresh without storage writes", async () => {
		const { shadow, handle, bridge } = await mount({ paused: false });

		await update(handle, true);

		expect(handle.host.getAttribute("data-collapsed")).toBe("true");
		expect(buttonByName(shadow, "Expand redesign control")).toBeDefined();
		expect(shadow.querySelector(".action")).toBeNull();
		expect(bridge.calls).toHaveLength(0);
		expect(window.localStorage.length).toBe(0);
	});
});

describe("floating toggle minimized logo", () => {
	it("shows the full logo and no indicator dot when minimized and active", async () => {
		const { shadow } = await mount({ paused: false });

		expect(pillLogoSrc(shadow)).toBe(iconLogo);
		expect(iconLogoRaw).toContain('viewBox="12.86 9.98 99.26 99.26"');
		expect(iconLogoRaw).toContain('fill="#FF7A66"');
		expect(iconLogoRaw).toContain('fill="#A98BEF"');
		expect(pillLogo(shadow).getAttribute("draggable")).toBe("false");
		expect(shadow.querySelector(".pill .indicator")).toBeNull();
		expect(shadow.querySelector(".indicator")).toBeNull();
	});

	it("shows only the lavender core and no indicator dot when minimized and paused", async () => {
		const { shadow } = await mount({ paused: true });

		expect(pillLogoSrc(shadow)).toBe(iconCoreLogo);
		expect(pillLogoSrc(shadow)).not.toBe(iconLogo);
		// Same 99.26 canvas size as the full icon, with the core centered in
		// it and no coral silhouette.
		expect(iconCoreLogoRaw).toContain('viewBox="0 0 99.26 99.26"');
		expect(iconCoreLogoRaw).toContain('fill="#A98BEF"');
		expect(iconCoreLogoRaw).not.toContain("#FF7A66");
		expect(shadow.querySelector(".pill .indicator")).toBeNull();
		expect(shadow.querySelector(".indicator")).toBeNull();
	});

	it("swaps the minimized logo variant on a paused-state update without expanding", async () => {
		const { shadow, handle } = await mount({ paused: false });
		expect(pillLogoSrc(shadow)).toBe(iconLogo);

		await update(handle, true);

		expect(handle.host.getAttribute("data-collapsed")).toBe("true");
		expect(buttonByName(shadow, "Expand redesign control")).toBeDefined();
		expect(pillLogoSrc(shadow)).toBe(iconCoreLogo);

		await update(handle, false);

		expect(handle.host.getAttribute("data-collapsed")).toBe("true");
		expect(pillLogoSrc(shadow)).toBe(iconLogo);
	});

	it("keeps the indicator dot, and no pill logo, in the expanded control in both pause states", async () => {
		const { shadow, handle } = await mount({ paused: false });
		await expandControl(shadow);

		expect(shadow.querySelector(".surface .indicator")).not.toBeNull();
		expect(shadow.querySelector(".pill-logo")).toBeNull();
		expect(buttonByName(shadow, "Pause redesign")).toBeDefined();

		await update(handle, true);

		expect(shadow.querySelector(".surface .indicator")).not.toBeNull();
		expect(shadow.querySelector(".pill-logo")).toBeNull();
		expect(buttonByName(shadow, "Resume redesign")).toBeDefined();
	});

	it("sizes the pill logo and leaves the expanded indicator rules unchanged in the stylesheet", async () => {
		const { shadow } = await mount();
		const css = shadow.querySelector("style")?.textContent ?? "";

		expect(css).not.toContain(".pill .indicator");
		expect(css).toMatch(
			/\.pill \.pill-logo\s*\{[^}]*width:\s*24px[^}]*height:\s*24px/,
		);
		expect(css).toMatch(/^\.indicator\s*\{/m);
		expect(css).toContain('.surface[data-paused="true"] .indicator');
		expect(css).toContain("--floating-toggle-accent: var(--indicator-active)");
		expect(css).toContain("--floating-toggle-paused: var(--indicator-paused)");
		expect(css).toContain(".surface--collapsed");
	});
});

describe("floating toggle collapse", () => {
	it("keeps collapse state in memory without storage writes", async () => {
		const { shadow, handle, bridge } = await mount();

		// The control starts collapsed; expanding is the first transition.
		expect(handle.host.getAttribute("data-collapsed")).toBe("true");
		expect(buttonByName(shadow, "Expand redesign control")).toBeDefined();

		await expandControl(shadow);

		expect(handle.host.getAttribute("data-collapsed")).toBe("false");
		expect(buttonByName(shadow, "Pause redesign")).toBeDefined();

		await activate(buttonByName(shadow, "Collapse redesign control"));

		expect(handle.host.getAttribute("data-collapsed")).toBe("true");
		expect(buttonByName(shadow, "Expand redesign control")).toBeDefined();
		expect(shadow.querySelector(".action")).toBeNull();

		// Authoritative refreshes preserve the current-document presentation.
		await update(handle, true);
		expect(handle.host.getAttribute("data-collapsed")).toBe("true");
		expect(buttonByName(shadow, "Expand redesign control")).toBeDefined();

		await activate(buttonByName(shadow, "Expand redesign control"));

		expect(handle.host.getAttribute("data-collapsed")).toBe("false");
		expect(buttonByName(shadow, "Resume redesign")).toBeDefined();
		expect(bridge.calls).toHaveLength(0);
		expect(window.localStorage.length).toBe(0);
	});
});

describe("floating toggle capture visibility", () => {
	it("hides and restores the host synchronously outside React", async () => {
		const { handle } = await mount();

		handle.setVisible(false);
		expect(hostStyle(handle, "visibility")).toBe("hidden");
		expect(handle.host.style.getPropertyPriority("visibility")).toBe(
			"important",
		);
		expect(handle.host.getAttribute("data-capture-hidden")).toBe("true");

		handle.setVisible(true);
		expect(hostStyle(handle, "visibility")).toBe("visible");
		expect(handle.host.getAttribute("data-capture-hidden")).toBe("false");
	});

	it("cannot resurrect an unmounted control", async () => {
		const { handle } = await mount();
		await act(async () => {
			handle.unmount();
		});

		handle.setVisible(true);
		expect(document.querySelector(FLOATING_TOGGLE_HOST_SELECTOR)).toBeNull();
	});
});

describe("test cleanup", () => {
	it("unmounts the mounted control", async () => {
		const { handle } = await mount();
		await act(async () => {
			handle.unmount();
		});
		expect(document.querySelector(FLOATING_TOGGLE_HOST_SELECTOR)).toBeNull();
		mounted = null;
	});
});
