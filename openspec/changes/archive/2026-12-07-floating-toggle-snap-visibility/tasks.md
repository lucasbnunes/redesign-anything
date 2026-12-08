# Tasks

## 1. Snap-target state and ghost element

- [x] 1.1 In `handlePointerMove` (`packages/extension/src/content/views/FloatingToggle.tsx`), once a drag is active, compute the target corner with `nearestCorner` from the control's center and write `data-snap-corner` on the host only when the quadrant changes; verify a new test in `packages/extension/src/content/floating-toggle.test.ts` drags across the viewport midline and asserts the attribute matches the new quadrant
- [x] 1.2 Render a `.ghost` element inside the shadow `.root` while a drag is active; size it from `elementSizeOf(host)` and position it imperatively (ref, direct style writes) at `cornerPosition(target, viewport, size)`, with `aria-hidden="true"`; verify a test asserts the ghost exists during a drag and its `left`/`top` equal the expected corner coordinates for a 1000x800 viewport
- [x] 1.3 Remove the ghost and the `data-snap-corner` attribute in `handlePointerEnd` (both release and cancel paths); verify tests assert the ghost is absent and the attribute is cleared after release, and that the existing corner-snap assertions still pass

## 2. Drag and settle visuals

- [x] 2.1 Add `.ghost` styles in `packages/extension/src/content/views/floating-toggle-styles.ts`: `position: fixed`, `pointer-events: none`, dashed 1px border with `--floating-toggle-line`, faint translucent fill, the surface border radius, and a ~100ms fade-in with `--floating-toggle-ease`; verify a test asserts the stylesheet text contains the `pointer-events: none` rule for `.ghost`
- [x] 2.2 Extend `.surface[data-dragging="true"]` with reduced opacity (~0.6) so the ghost reads as the destination; verify the floating-toggle test suite passes
- [x] 2.3 Add the settle transition rules: `:host { transition: left 160ms var(--floating-toggle-ease), top 160ms var(--floating-toggle-ease) !important; }` and `:host([data-dragging="true"]) { transition: none !important; }`; the `!important` is required because the host reset sets `all: initial` inline; verify a test asserts both rules exist in the stylesheet text and the pointer still positions the host instantly during a drag

## 3. Pre-drag hint

- [x] 3.1 Add `title="Drag to move. It snaps to the nearest corner."` to the surface element in `FloatingToggle.tsx`; verify a test asserts the surface exposes this hint text before any drag

## 4. Integration checks

- [x] 4.1 Run `npm run typecheck`, `npm run check`, and `npm run test` at the repository root and verify all pass with no regressions
- [x] 4.2 Extend `.agents/skills/verify-redesign-anything/fixtures/page.html` smoke probes with the `data-snap-corner` state and the ghost element, then run the verify-redesign-anything skill and confirm in a real browser: ghost appears after the drag threshold, switches corners at the viewport midline, dims during the drag, settles animated on release, and no ghost or attribute remains after release

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied.
- Verify the archived result.
