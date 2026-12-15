# Proposal

## Why

The floating control currently appears expanded on every page that matches a rule, and its minimized pill communicates state only with a small colored dot. Starting minimized makes the control unobtrusive by default, and showing the brand logo in the pill lets the minimized control carry the product identity while still signaling paused vs. active at a glance.

## What Changes

- **BREAKING**: The floating control now starts in its minimized (collapsed pill) presentation instead of expanded, on every mount. Expanding and collapsing manually continue to work as before, and the presentation remains in-memory only (no storage write).
- The minimized pill no longer shows the status dot indicator. It shows the brand logo instead:
  - Redesign active (origin not paused): the full logo — coral outer silhouette with the lavender inner frame ("core").
  - Redesign paused: only the core — the lavender (purple) inner frame alone, with the coral outer silhouette omitted.
- The expanded (maximized) control is unchanged: it keeps its status dot indicator (coral when active, muted lavender when paused) alongside the "Redesign" label, the Pause/Resume action, and the collapse button.
- No change to pause/resume behavior, drag-to-corner, capture hiding, eligibility, or the injector/UI state publishing.

## Capabilities

### New Capabilities
<!-- None: this behavior belongs to existing capabilities. -->

### Modified Capabilities
- `in-page-redesign-controls`: the collapse requirement changes so the floating control starts minimized and the minimized pill presents the logo state instead of the dot indicator.
- `extension-visual-theme`: the redesign-state indicator requirement is scoped to the expanded control's dot; the minimized logo (full vs. core-only) becomes the minimized control's way of communicating active vs. paused, still in brand colors.

## Impact

- `packages/extension/src/content/views/FloatingToggle.tsx` — initial collapsed state; minimized pill renders an `<img>` importing the logo SVG files (full or core-only) instead of the `.indicator` span.
- `packages/extension/src/content/views/floating-toggle-styles.ts` — remove/rescope the pill-specific indicator sizing; add sizing for the logo inside the pill. Expanded indicator styles unchanged.
- `packages/extension/src/content/floating-toggle.test.ts` — tests that assumed an expanded default must expand first; new coverage for the minimized default and both logo variants.
- Logo artwork source: `packages/extension/public/icons/icon.svg` (tight-crop master icon; coral outer `#FF7A66`, lavender inner `#A98BEF`), plus a new `icon-core.svg` copy beside it with the coral fill transparent. No new dependencies, storage keys, or manifest changes.
- Verification docs/fixtures that drive the floating control by its expanded button names (e.g. `.agents/skills/verify-redesign-anything/`) may need their steps updated to expand the control first.
