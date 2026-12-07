# Design

## Context

See `proposal.md` for motivation. Today the drag path lives entirely in `packages/extension/src/content/views/FloatingToggle.tsx`: `handlePointerDown`/`handlePointerMove`/`handlePointerEnd` (lines 214-316) write host position imperatively via `applyPosition`, and on release `handlePointerEnd` snaps with `nearestCorner` + `cornerPosition` from `floating-toggle-position.ts`. The only drag feedback is `.surface[data-dragging="true"] { cursor: grabbing }` in `floating-toggle-styles.ts`. The host is reset inline with `all: initial` plus `position: fixed` by `resetFloatingToggleHost` (line 412), which resets `transition` and beats non-important `:host` rules.

Two standing constraints shape the approach: the control must stay inside its isolated Shadow Root so page and redesign styles cannot restyle it (spec: "Page styles cannot alter the floating control"), and no UI code may enter the `document_start` startup bundle — every file this change touches is already in the lazily loaded view module.

## Goals / Non-Goals

**Goals:**

- Make the snap destination knowable before release, with the exact footprint the control will occupy.
- Make the release-to-corner movement visible as cause and effect.
- Keep the drag math as the single source of truth for both the preview and the landing spot.

**Non-Goals:**

- No change to where the control lands (nearest corner) or to click suppression.
- No keyboard repositioning.
- No fix for the pre-existing conflict where a window `resize` during an active drag re-anchors the host; the ghost recomputes on every move, so it stays correct regardless.

## Decisions

1. **Ghost lives inside the existing Shadow Root**, as a sibling of the surface inside `.root`, with `position: fixed` (same viewport coordinate space as the host), `pointer-events: none`, and `aria-hidden`. An alternative — a separate overlay element on the page body — was rejected because it breaks the isolation contract and adds a second host to manage.

2. **High-frequency updates stay imperative.** The drag path already writes `host.style` directly, bypassing React during pointer moves. The ghost follows the same convention: React state controls only ghost visibility (drag active or not); size and position are written through a ref on each move. Re-rendering React per `pointermove` adds churn for no benefit.

3. **A `data-snap-corner` host attribute, written only when the quadrant changes.** It gives jsdom a stable assertion target (jsdom runs no layout or CSS animation), gives the smoke-test fixture a probe, and costs one attribute write per quadrant crossing. `nearestCorner` runs during `handlePointerMove` instead of only on release.

4. **The ghost reuses the release math**: `nearestCorner` on the control's center plus `cornerPosition(target, viewport, elementSizeOf(host))`, and the surface's `--floating-toggle-radius`. The preview therefore cannot disagree with the landing spot, including for the collapsed pill size.

5. **The settle transition is a `:host` stylesheet rule with `!important`, disabled while dragging**: `:host([data-dragging="true"]) { transition: none !important }`. The `!important` is required because `resetFloatingToggleHost` sets `all: initial` inline, which resets `transition` and would otherwise win over `:host` rules. Gating on the existing `data-dragging` attribute avoids a new state flag and guarantees the control never lags behind the pointer.

6. **Dimming and ghost visuals are stylesheet-only**: the surface mirrors the host `data-dragging` value so `.surface[data-dragging="true"]` gains reduced opacity (~0.6); the ghost uses a solid accent-tinted ring, an opaque accent-tinted surface fill, the surface border radius, and a ~100ms fade-in with `--floating-toggle-ease`. The accent tint keeps the preview visible over dark pages, where a neutral `--floating-toggle-line` border disappeared.

7. **The hint is a `title` attribute on the surface**: `Drag to move. It snaps to the nearest corner.` One attribute, no new UI surface, and it doubles as the accessible description. A first-drag tooltip component was rejected as extra state and code for marginal benefit.

## Risks / Trade-offs

- [Animating `left`/`top` triggers style recalculation] → the element is one small fixed-position host; the transition is limited to `left` and `top`; cost is negligible.
- [jsdom cannot verify the animation or the ghost visuals] → unit tests assert the attribute lifecycle, the ghost element's existence and coordinates, and the stylesheet text; the verify-redesign-anything smoke run confirms the visuals in a real browser.
- [Ghost and control overlap when the control is already at the marked corner] → both use the same corner math, so overlap means "you are already there", which is still correct feedback; the dimmed surface keeps the ghost readable.
- [Page-level `data-snap-corner` probing could fight future drag features] → the attribute is removed on every drag end, so no stale state survives a cancelled drag.

## Migration Plan

Additive presentation only; no storage, API, or behavior migration. Rollback is a single revert of the change.
