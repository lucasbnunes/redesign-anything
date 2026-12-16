/**
 * The lazily loaded floating toggle.
 *
 * The module owns two things: a small React control with Pause/Resume and
 * collapse state, and the mount adapter that creates one extension-owned host
 * with an open Shadow Root. All widget styles live inside that shadow root as
 * inline text, and the host itself is reset inline so page and redesign CSS
 * cannot restyle, reposition, or stack over the control.
 *
 * This file is imported only through a dynamic import from the lifecycle
 * manager. The content entry never imports it statically, and the startup path
 * stays free of React.
 */
import {
	type MouseEvent as ReactMouseEvent,
	type PointerEvent as ReactPointerEvent,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { createRoot } from "react-dom/client";
import iconLogo from "../../../public/icons/icon.svg";
import iconCoreLogo from "../../../public/icons/icon-core.svg";
import {
	applyThemeToElement,
	readColorScheme,
	subscribeToColorScheme,
} from "../../theme/color-scheme";
import {
	FLOATING_TOGGLE_HOST_ATTRIBUTE,
	type FloatingToggleBridge,
	type FloatingToggleHandle,
	type FloatingToggleMountOptions,
	type FloatingToggleState,
} from "./floating-toggle-contract";
import {
	type Corner,
	clampPosition,
	cornerPosition,
	nearestCorner,
	type Position,
	type Size,
} from "./floating-toggle-position";
import { FLOATING_TOGGLE_STYLES } from "./floating-toggle-styles";

/** Movement in pixels that turns a pointer press into a drag. */
export const DRAG_ACTIVATION_THRESHOLD_PX = 4;

/** The maximum z-index a document supports. */
export const FLOATING_TOGGLE_Z_INDEX = "2147483647";

/** The bounded message shown when a pause or resume write fails. */
export const FLOATING_TOGGLE_ERROR_MESSAGE =
	"The change could not be saved. Try again.";

interface DragState {
	startX: number;
	startY: number;
	baseLeft: number;
	baseTop: number;
	lastLeft: number;
	lastTop: number;
	moved: boolean;
	snapCorner: Corner | null;
	pointerId: number | undefined;
}

/** Props the mount adapter renders into the shadow root. */
export interface FloatingToggleProps {
	host: HTMLElement;
	origin: string;
	paused: boolean;
	bridge: FloatingToggleBridge;
}

function viewportSize(view: Window | null): Size {
	return {
		width: view?.innerWidth ?? 0,
		height: view?.innerHeight ?? 0,
	};
}

function elementSizeOf(host: HTMLElement): Size {
	const rect = host.getBoundingClientRect();
	return { width: rect.width, height: rect.height };
}

/**
 * Read the host position previously written by the component.
 *
 * The values are always pixels, but a first drag can happen before the
 * placement effect wrote them, so the measured rectangle is the fallback.
 */
function hostPosition(host: HTMLElement): Position {
	const rect = host.getBoundingClientRect();
	const left = Number.parseFloat(host.style.getPropertyValue("left"));
	const top = Number.parseFloat(host.style.getPropertyValue("top"));

	return {
		left: Number.isFinite(left) ? left : rect.left,
		top: Number.isFinite(top) ? top : rect.top,
	};
}

function isPointerCaptureSupported(
	element: Element,
	method: "releasePointerCapture" | "setPointerCapture",
): element is Element & {
	setPointerCapture(pointerId: number): void;
	releasePointerCapture(pointerId: number): void;
} {
	return (
		typeof (element as unknown as Record<string, unknown>)[method] ===
		"function"
	);
}

function applyPosition(host: HTMLElement, position: Position): void {
	host.style.setProperty("left", `${position.left}px`, "important");
	host.style.setProperty("top", `${position.top}px`, "important");
}

/**
 * The floating control.
 *
 * The authoritative paused state arrives through props from the lifecycle
 * manager and never through an optimistic local write. Expanded/collapsed
 * state, the selected corner, and pending/error feedback live only in this
 * component for the current document.
 */
export function FloatingToggle({
	host,
	origin,
	paused,
	bridge,
}: FloatingToggleProps) {
	const [collapsed, setCollapsed] = useState(true);
	const [corner, setCorner] = useState<Corner>("bottom-right");
	const [size, setSize] = useState<Size>({ width: 0, height: 0 });
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [dragging, setDragging] = useState(false);
	const dragRef = useRef<DragState | null>(null);
	const ghostRef = useRef<HTMLDivElement | null>(null);
	const suppressClickRef = useRef(false);

	// Adjust derived UI state when an authoritative refresh changes the pause
	// state, so a stale error never survives a corrected snapshot.
	const [seenPaused, setSeenPaused] = useState(paused);
	if (seenPaused !== paused) {
		setSeenPaused(paused);
		setError(null);
	}

	const view = host.ownerDocument.defaultView;

	const place = useCallback(
		(targetCorner: Corner) => {
			applyPosition(
				host,
				cornerPosition(targetCorner, viewportSize(view), elementSizeOf(host)),
			);
		},
		[host, view],
	);

	// The ghost preview is positioned outside React so a pointer move costs one
	// style write per quadrant crossing, never a re-render.
	const placeGhost = useCallback(
		(targetCorner: Corner) => {
			const ghost = ghostRef.current;
			if (ghost === null) {
				return;
			}
			const elementSize = elementSizeOf(host);
			const position = cornerPosition(
				targetCorner,
				viewportSize(host.ownerDocument.defaultView),
				elementSize,
			);
			ghost.style.setProperty("left", `${position.left}px`);
			ghost.style.setProperty("top", `${position.top}px`);
			ghost.style.setProperty("width", `${elementSize.width}px`);
			ghost.style.setProperty("height", `${elementSize.height}px`);
		},
		[host],
	);

	// The ghost only mounts after the drag state renders, so the first move
	// records its target and this effect positions the freshly mounted node.
	useEffect(() => {
		if (!dragging) {
			return;
		}
		const drag = dragRef.current;
		if (drag !== null && drag.snapCorner !== null) {
			placeGhost(drag.snapCorner);
		}
	}, [dragging, placeGhost]);

	useEffect(() => {
		host.setAttribute("data-corner", corner);
	}, [host, corner]);

	// Collapse changes the control's measured size, so the corner offset is
	// recomputed after the surface re-renders.
	useEffect(() => {
		host.setAttribute("data-collapsed", String(collapsed));
		const measured = elementSizeOf(host);
		setSize((current) =>
			current.width === measured.width && current.height === measured.height
				? current
				: measured,
		);
	}, [host, collapsed]);

	useEffect(() => {
		applyPosition(host, cornerPosition(corner, viewportSize(view), size));
	}, [host, corner, size, view]);

	useEffect(() => {
		if (view === null) {
			return;
		}

		const onResize = () => {
			applyPosition(host, cornerPosition(corner, viewportSize(view), size));
		};
		view.addEventListener("resize", onResize);
		return () => {
			view.removeEventListener("resize", onResize);
		};
	}, [host, corner, size, view]);

	const handleTogglePause = useCallback(async () => {
		if (pending) {
			return;
		}

		setPending(true);
		setError(null);

		// The authoritative paused state is not rewritten here: the storage
		// listener feeds the committed value back through the lifecycle manager.
		const response = await bridge.setOriginPaused(origin, !paused);
		if (!response.ok) {
			setError(FLOATING_TOGGLE_ERROR_MESSAGE);
		}
		setPending(false);
	}, [bridge, origin, paused, pending]);

	const handlePointerDown = useCallback(
		(event: ReactPointerEvent<HTMLDivElement>) => {
			if (event.button !== 0) {
				return;
			}

			// A new press always re-enables activation so a drag released
			// outside the control cannot suppress a later click.
			suppressClickRef.current = false;
			const position = hostPosition(host);
			dragRef.current = {
				startX: event.clientX,
				startY: event.clientY,
				baseLeft: position.left,
				baseTop: position.top,
				lastLeft: position.left,
				lastTop: position.top,
				moved: false,
				snapCorner: null,
				pointerId:
					typeof event.pointerId === "number" ? event.pointerId : undefined,
			};
		},
		[host],
	);

	const handlePointerMove = useCallback(
		(event: ReactPointerEvent<HTMLDivElement>) => {
			const drag = dragRef.current;
			if (drag === null) {
				return;
			}

			const deltaX = event.clientX - drag.startX;
			const deltaY = event.clientY - drag.startY;

			if (!drag.moved) {
				if (Math.hypot(deltaX, deltaY) < DRAG_ACTIVATION_THRESHOLD_PX) {
					return;
				}
				drag.moved = true;
				host.setAttribute("data-dragging", "true");
				setDragging(true);
				if (
					drag.pointerId !== undefined &&
					isPointerCaptureSupported(event.currentTarget, "setPointerCapture")
				) {
					try {
						event.currentTarget.setPointerCapture(drag.pointerId);
					} catch {
						// Pointer capture is a convenience; the move handler still works.
					}
				}
			}

			const elementSize = elementSizeOf(host);
			const viewport = viewportSize(host.ownerDocument.defaultView);
			const position = clampPosition(
				{ left: drag.baseLeft + deltaX, top: drag.baseTop + deltaY },
				viewport,
				elementSize,
			);
			drag.lastLeft = position.left;
			drag.lastTop = position.top;
			applyPosition(host, position);

			// The preview uses the same release math, so the ghost cannot mark a
			// different corner from the one the control lands in. The attribute
			// is written only when the quadrant changes, keeping the move cheap.
			const target = nearestCorner(
				position.left + elementSize.width / 2,
				position.top + elementSize.height / 2,
				viewport,
			);
			if (target !== drag.snapCorner) {
				drag.snapCorner = target;
				host.setAttribute("data-snap-corner", target);
				placeGhost(target);
			}
		},
		[host, placeGhost],
	);

	const handlePointerEnd = useCallback(
		(event: ReactPointerEvent<HTMLDivElement>) => {
			const drag = dragRef.current;
			dragRef.current = null;
			host.setAttribute("data-dragging", "false");
			host.removeAttribute("data-snap-corner");
			setDragging(false);

			if (drag !== null && drag.pointerId !== undefined) {
				if (
					isPointerCaptureSupported(
						event.currentTarget,
						"releasePointerCapture",
					)
				) {
					try {
						event.currentTarget.releasePointerCapture(drag.pointerId);
					} catch {
						// The capture may already be gone after a cancelled pointer.
					}
				}
			}

			if (drag === null || !drag.moved) {
				return;
			}

			// Only the activation produced by this drag is suppressed.
			suppressClickRef.current = true;
			const size = elementSizeOf(host);
			const target = nearestCorner(
				drag.lastLeft + size.width / 2,
				drag.lastTop + size.height / 2,
				viewportSize(host.ownerDocument.defaultView),
			);
			setCorner(target);
			place(target);
		},
		[host, place],
	);

	const handleClickCapture = useCallback(
		(event: ReactMouseEvent<HTMLDivElement>) => {
			if (!suppressClickRef.current) {
				return;
			}
			suppressClickRef.current = false;
			event.preventDefault();
			event.stopPropagation();
		},
		[],
	);

	return (
		<div className="root">
			{dragging ? (
				<div ref={ghostRef} className="ghost" aria-hidden="true" />
			) : null}
			<div
				className={collapsed ? "surface surface--collapsed" : "surface"}
				data-paused={paused ? "true" : "false"}
				data-pending={pending ? "true" : "false"}
				data-dragging={dragging ? "true" : "false"}
				title="Drag to move. It snaps to the nearest corner."
				aria-busy={pending}
				onPointerDown={handlePointerDown}
				onPointerMove={handlePointerMove}
				onPointerUp={handlePointerEnd}
				onPointerCancel={handlePointerEnd}
				onClickCapture={handleClickCapture}
			>
				{collapsed ? (
					<button
						type="button"
						className="pill"
						aria-label="Expand redesign control"
						onClick={() => {
							setCollapsed(false);
						}}
					>
						<img
							className="pill-logo"
							src={paused ? iconCoreLogo : iconLogo}
							alt=""
							aria-hidden="true"
							draggable={false}
						/>
					</button>
				) : (
					<>
						<span className="indicator" aria-hidden="true" />
						<span className="label">Redesign</span>
						<button
							type="button"
							className="action"
							disabled={pending}
							onClick={() => {
								void handleTogglePause();
							}}
						>
							{paused ? "Resume redesign" : "Pause redesign"}
						</button>
						<button
							type="button"
							className="collapse"
							aria-label="Collapse redesign control"
							onClick={() => {
								setCollapsed(true);
							}}
						>
							<svg
								viewBox="0 0 16 16"
								fill="none"
								aria-hidden="true"
								focusable="false"
							>
								<path
									d="M4 8h8"
									stroke="currentColor"
									strokeWidth="1.5"
									strokeLinecap="round"
								/>
							</svg>
						</button>
					</>
				)}
			</div>
			{error === null ? null : (
				<p className="error" role="alert">
					{error}
				</p>
			)}
		</div>
	);
}

/**
 * Reset the extension-owned host element.
 *
 * `all: initial` removes page inheritance and every later declaration is also
 * important, so page rules with ordinary specificity cannot move, restyle, or
 * stack over the control.
 */
export function resetFloatingToggleHost(host: HTMLElement): void {
	host.setAttribute(FLOATING_TOGGLE_HOST_ATTRIBUTE, "");
	host.setAttribute("data-capture-hidden", "false");
	host.style.setProperty("all", "initial", "important");
	host.style.setProperty("position", "fixed", "important");
	host.style.setProperty("display", "block", "important");
	host.style.setProperty("z-index", FLOATING_TOGGLE_Z_INDEX, "important");
	host.style.setProperty("left", "0px", "important");
	host.style.setProperty("top", "0px", "important");
	host.style.setProperty("margin", "0", "important");
	host.style.setProperty("padding", "0", "important");
	host.style.setProperty("border", "0", "important");
	host.style.setProperty("background", "transparent", "important");
	host.style.setProperty("visibility", "visible", "important");
}

/**
 * Mount one floating control into a document body.
 *
 * The host and its shadow root are created once. Updates re-render the same
 * React root so collapsed state and the selected corner survive authoritative
 * refreshes.
 */
export function mountFloatingToggle(
	options: FloatingToggleMountOptions,
): FloatingToggleHandle {
	const document = options.document;
	const body = document.body;
	if (body === null) {
		throw new Error("The floating toggle needs a document body");
	}

	const host = document.createElement("div");
	resetFloatingToggleHost(host);

	const view = document.defaultView;
	const applyTheme = (): void => {
		applyThemeToElement(host, readColorScheme(view));
	};
	applyTheme();
	const stopTheme = subscribeToColorScheme(view, applyTheme);

	const shadow = host.attachShadow({ mode: "open" });
	const style = document.createElement("style");
	style.textContent = FLOATING_TOGGLE_STYLES;
	shadow.appendChild(style);

	const container = document.createElement("div");
	container.setAttribute("data-floating-toggle-root", "");
	shadow.appendChild(container);

	body.appendChild(host);

	const root = createRoot(container);
	let state: FloatingToggleState = {
		origin: options.origin,
		paused: options.paused,
	};
	let unmounted = false;

	const render = (): void => {
		root.render(
			<FloatingToggle
				host={host}
				origin={state.origin}
				paused={state.paused}
				bridge={options.bridge}
			/>,
		);
	};

	render();

	return {
		host,
		update(next: FloatingToggleState): void {
			if (unmounted) {
				return;
			}
			state = { origin: next.origin, paused: next.paused };
			render();
		},
		setVisible(visible: boolean): void {
			if (unmounted) {
				return;
			}
			host.style.setProperty(
				"visibility",
				visible ? "visible" : "hidden",
				"important",
			);
			host.setAttribute("data-capture-hidden", String(!visible));
		},
		unmount(): void {
			if (unmounted) {
				return;
			}
			unmounted = true;
			stopTheme();
			root.unmount();
			host.remove();
		},
	};
}
