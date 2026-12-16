# Tasks

## 1. Minimized default and logo pill

- [x] 1.1 In `FloatingToggle.tsx`, initialize the collapsed state to minimized (`true`) and verify the existing `data-collapsed` effect and corner placement run unchanged on first mount (host carries `data-collapsed="true"` in the mounting test).
- [x] 1.2 In the collapsed branch of `FloatingToggle.tsx`, replace the `.indicator` span with a decorative `<img>` importing the canonical SVG files (no duplicated path data): when not paused, `packages/extension/public/icons/icon.svg` (tight-crop master icon, coral `#FF7A66` outer silhouette + lavender `#A98BEF` inner frame); when paused, `packages/extension/public/icons/icon-core.svg` — the dedicated core-only export in the same directory, same 99.26 canvas size with the core centered and no coral silhouette, so the core keeps the same size in both variants; verify via the component tests in group 2 that each variant resolves to the expected imported asset and no `.indicator` element.
- [x] 1.3 In `floating-toggle-styles.ts`, remove the `.pill .indicator` sizing rule and add pill logo sizing (logo rendered ~24px, centered in the 32px pill button); leave `.indicator`, `.surface[data-paused="true"] .indicator`, the `--floating-toggle-accent`/`--floating-toggle-paused` aliases, and `.surface--collapsed` unchanged, and verify the pill rule is gone and the expanded indicator rules remain by grepping the generated stylesheet text in tests.

## 2. Tests for the new default and both logo variants

- [x] 2.1 Update `floating-toggle.test.ts` helpers/flows that assumed an expanded default (pause-action, dragging, snap-preview, and capture tests that look up "Pause redesign" or assert expanded geometry at mount) to expand the control first or re-derive geometry from the minimized footprint, and verify the full floating-toggle suite passes (`npm run test --workspace @redesign-anything/extension` scoped to the file, or the workspace test command).
- [x] 2.2 Add coverage that a fresh mount starts minimized (`data-collapsed="true"`, "Expand redesign control" present, no Pause/Resume action), that an authoritative paused refresh preserves the minimized presentation, and that no storage/localStorage write occurs from presentation changes; verify the new tests pass.
- [x] 2.3 Add coverage for the minimized logo variants: active shows both brand fills (asserted on the imported `icon.svg`) and no `.indicator` in the pill; paused shows only the lavender core (no coral, same 99.26 canvas size, asserted on `icon-core.svg`) and no `.indicator`; a paused-state update while minimized swaps the imported asset without expanding; and the expanded control still shows the `.indicator` dot in both pause states; verify the new tests pass.
- [x] 2.4 Rework the existing "keeps collapse state in memory" test for the new default direction (starts collapsed, expands, collapses again, refresh preserves presentation, still zero storage writes), and verify it passes.

## 3. Verification and docs

- [x] 3.1 Run the extension workspace checks (`npm run typecheck` and `npm run test` in `packages/extension`, plus the build's bundle check via `npm run build`) and verify all pass with no changes to pause/resume, drag, snap-preview, or capture behavior.
- [x] 3.2 Update `.agents/skills/verify-redesign-anything/` docs/fixtures whose steps drive the floating control by its expanded button names at mount (e.g. clicking "Pause redesign" directly, expected control lists) to expand the minimized control first, and verify by grepping the skill docs for expanded-only assumptions that remain.
- [x] 3.3 Load the built extension in a real browser on a page with a matching rule and visually verify the minimized default in both color schemes and both pause states (full logo active, core-only paused, expanded dot retained), adjusting the pill logo size from task 1.3 if the core variant is illegible; record the check outcome in the change's verification notes or PR description.

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied.
- Verify the archived result.
