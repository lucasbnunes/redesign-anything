/**
 * Pure placement math for the floating control.
 *
 * Coordinates are viewport pixels with the origin at the top left. Keeping
 * this module free of DOM access lets the pointer handlers stay small and the
 * corner and clamp rules deterministic.
 */

/** The viewport corner the control settles into. */
export type Corner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

/** The distance between the control and a viewport edge when snapped. */
export const FLOATING_TOGGLE_MARGIN = 16;

/** A viewport or element rectangle size. */
export interface Size {
	width: number;
	height: number;
}

/** A host position in viewport pixels. */
export interface Position {
	left: number;
	top: number;
}

function clampCoordinate(value: number, maximum: number): number {
	if (!Number.isFinite(value) || maximum <= 0) {
		return 0;
	}
	return Math.min(Math.max(value, 0), maximum);
}

/**
 * Move a position fully inside the viewport.
 *
 * A control larger than the viewport is pinned to the top-left edge, which is
 * the only position that keeps its interactive start reachable.
 */
export function clampPosition(
	position: Position,
	viewport: Size,
	element: Size,
): Position {
	return {
		left: clampCoordinate(position.left, viewport.width - element.width),
		top: clampCoordinate(position.top, viewport.height - element.height),
	};
}

/**
 * The position of a control snapped to one corner.
 *
 * The margin is applied first and the result is clamped, so a small viewport
 * still keeps the complete control inside its bounds.
 */
export function cornerPosition(
	corner: Corner,
	viewport: Size,
	element: Size,
): Position {
	const left = corner.endsWith("right")
		? viewport.width - element.width - FLOATING_TOGGLE_MARGIN
		: FLOATING_TOGGLE_MARGIN;
	const top = corner.startsWith("bottom")
		? viewport.height - element.height - FLOATING_TOGGLE_MARGIN
		: FLOATING_TOGGLE_MARGIN;

	return clampPosition({ left, top }, viewport, element);
}

/**
 * The corner nearest to a control centre.
 *
 * The viewport is split at its middle, so the result is the nearest corner of
 * the quadrant that contains the centre.
 */
export function nearestCorner(
	centerX: number,
	centerY: number,
	viewport: Size,
): Corner {
	const onRight = centerX > viewport.width / 2;
	const onBottom = centerY > viewport.height / 2;

	if (onBottom) {
		return onRight ? "bottom-right" : "bottom-left";
	}
	return onRight ? "top-right" : "top-left";
}
