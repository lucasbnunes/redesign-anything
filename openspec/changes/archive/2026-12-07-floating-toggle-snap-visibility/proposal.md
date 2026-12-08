# Proposal

## Why

The floating toggle can be dragged, but on release it snaps to the nearest viewport corner. Nothing during the drag shows this rule: the only feedback is a cursor change from `grab` to `grabbing`. The user learns the snap rule only when the control jumps away from where they dropped it. If the snapped corner covers an important part of the page, the user has no way to see that before releasing.

## What Changes

- While a drag is active, show a ghost placeholder at the corner where the control will land. The ghost has the same size and border radius as the control, so it shows the exact footprint the snapped position will cover.
- The ghost follows the pointer's quadrant: when the drag crosses the viewport midline, the ghost moves to the new corner.
- Dim the control while it is dragged, so the ghost reads as the destination.
- Animate the settle: on release, the control flies from the drop point to the ghost's corner instead of teleporting. The transition is disabled while the pointer still holds the control.
- Add a `title` hint on the control surface that states the snap rule before the first drag.
- The snap behavior itself does not change: release still lands on the nearest corner, and a drag still never toggles pause.

## Capabilities

### New Capabilities

(None)

### Modified Capabilities

- `in-page-redesign-controls`: A drag gains a visible snap-target preview, a visible settle movement, and a pre-drag text hint. The requirement "Dragging selects an on-screen corner" keeps its placement rule unchanged; the new behavior is added as new requirements in the same capability.

## Impact

- `packages/extension/src/content/views/FloatingToggle.tsx` — drag handlers compute the snap target during the move, render and position the ghost, write a `data-snap-corner` host attribute, and clean up on release; the surface gains a `title`.
- `packages/extension/src/content/views/floating-toggle-styles.ts` — ghost styles, drag dimming, host transition rules.
- `packages/extension/src/content/floating-toggle.test.ts` — new drag-preview tests; existing snap and click-suppression assertions stay valid.
- `.agents/skills/verify-redesign-anything/fixtures/page.html` — smoke probes extended with the snap-corner state.
