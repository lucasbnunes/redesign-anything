# Design

## Context

See proposal.md for motivation and the delta specs for requirements. Current state that shapes the approach:

- `FloatingToggle.tsx` holds presentation in component-local state: `collapsed` starts `false` (expanded) via `useState(false)`. The mount adapter re-renders the same React root on authoritative `{ origin, paused }` updates, so `collapsed` and the selected corner already survive refreshes for the document's lifetime, and an effect on `[host, collapsed]` re-measures the host and writes `data-collapsed`.
- Both presentations render `<span className="indicator">`: the expanded surface (dot + "Redesign" label + Pause/Resume + collapse icon button) and the collapsed `button.pill` (dot only, `aria-label="Expand redesign control"`). The dot is coral (`--indicator-active`) when active and muted lavender (`--indicator-paused`) when paused, switched by `.surface[data-paused="true"] .indicator`.
- The brand logo's full-color artwork (`packages/extension/public/full-color.svg`) is two paths on a `0 0 128 128` canvas: a coral outer silhouette (`#FF7A66`, with the negative-space moat) and a lavender inner frame (`#A98BEF`) — the "core". The inner frame's bounding box is `x 42–86, y 42–86` in that canvas.
- The control renders inside an open Shadow Root on arbitrary host pages with fully inline styles; Popup/Side Panel load the monochrome logo variants via `<img src="/...">` on extension pages, which is not available the same way inside a host-page shadow root.

## Goals / Non-Goals

**Goals:**

- Minimized becomes the initial presentation with the smallest possible change to the existing collapsed-state machinery.
- The minimized pill communicates paused vs. active with the logo (full vs. core-only) at the same visual prominence in both states.
- The expanded presentation, drag/capture behavior, and pause/resume flow remain behaviorally untouched.

**Non-Goals:**

- Persisting the user's expanded/minimized choice across documents or sessions.
- Changing the Popup/Side Panel headers, the monochrome logo variants, theme tokens, or the expanded dot indicator.
- Changing the pill's accessible name or adding the pause state to it (see Decisions).

## Decisions

### 1. Default minimized by initializing existing state to collapsed

Initialize `collapsed` to `true` in `FloatingToggle`. The existing `data-collapsed` effect, size re-measurement on collapse change, corner placement, and drag placeholder (all driven by the measured host size) then work unchanged for the new default footprint.

Alternative considered: persist the presentation choice in extension storage. Rejected — presentation is deliberately in-memory per document today, the delta spec requires preservation only across refreshes within a document, and a persisted preference is a separate product decision with its own sync/cross-surface questions. A fresh mount starting minimized also satisfies the default on every navigation.

### 2. Import the logo SVG files in the pill (no duplicated path data)

Render an `<img>` in the collapsed branch instead of the `.indicator` span, importing the canonical SVG files so the artwork has a single source (Vite inlines these small assets as `data:image/svg+xml` URIs in the lazy toggle chunk, verified in the built bundle, so no web-accessible-resources plumbing is needed in the shadow root). The `<img>` is decorative (`alt=""`, `aria-hidden`) and `draggable={false}` so native image drag cannot fight drag-to-corner:

- Active (`paused === false`): `public/icons/icon.svg` — the tight-crop master icon (mark bbox `12.86 9.98 99.26 99.26`, no padding around the mark), both paths (coral outer silhouette plus lavender inner frame).
- Paused: `public/icons/icon-core.svg` — the dedicated core-only export in the same directory, on the same 99.26 canvas size with the lavender core centered in it and no coral silhouette. The core renders at the same size as the core inside the full icon, centered in the pill.

Fills are the literal brand anchors from the asset (`#FF7A66`, `#A98BEF`), not the `--indicator-*` tokens: this is logo artwork, not the dot indicator, so it stays identical across color schemes (the paused indicator token is a muted per-theme lavender, which would silently recolor the logo).

Superseded during implementation (per product feedback): first an inline copy of `full-color.svg`'s paths, then imported `full-color.svg` plus a tight-cropped `42 42 44 44` core file, then a copy of `icon.svg` with the coral fill transparent. The tight core crop made the paused core fill the pill (heavier than the active logo); the centered core export instead keeps the core at its active-logo size, centered in the pill, at the cost of the core occupying only the middle of the pill when paused.

Alternatives considered:

- `<img src>` pointing at a public URL (`/full-color.svg` or an extension URL): resolves against the host page or needs web-accessible-resources. Rejected — importing the files lets Vite inline them as data URIs instead.
- Tight-cropping the core to fill the pill (its own `42 42 44 44` viewBox): tried first; the paused core then renders much larger/heavier than the same core inside the active logo. Superseded by the shared icon crop above.

### 3. Keep the expanded branch and indicator styles untouched

The expanded surface keeps its `.indicator` span and the `[data-paused]` recoloring exactly as-is; `--floating-toggle-accent` / `--floating-toggle-paused` token aliases stay. Only the pill-specific rules change: drop `.pill .indicator` sizing, add logo sizing inside the 32px pill button (rendered around 24px, centered — exact size confirmed by visual verification). The `.surface--collapsed` circular surface is unchanged.

### 4. Accessible name of the pill is unchanged

The pill keeps `aria-label="Expand redesign control"` and the logo is `aria-hidden`, exactly as the dot was. Pause state in the minimized form remains visual-only, as it was with the dot; the expanded form's Pause/Resume button label remains the text alternative one activation away. Changing the accessible name (e.g. appending "paused") would break the existing name contract relied on by tests and verification flows for no stated requirement.

## Risks / Trade-offs

- [Many existing tests and the verify-skill flows assume the expanded default: they look up "Pause redesign" at mount and assert expanded geometry (e.g. host at 984px/784px).] → Implementation updates the test helpers/flows to expand first where expanded behavior is under test, and adds dedicated minimized-default coverage. Geometry assertions for drag/snap tests that start minimized must be re-derived from the pill footprint.
- [With the shared icon crop, the paused core occupies only the middle of the pill and may read small next to the active full logo.] → Visual verification in both color schemes at the real pill size; adjust rendered size if it reads poorly. The spec only requires core-only vs. full, not identical optical weight.
- [`icon-core.svg` is a separate export from `icon.svg` and could drift if the master icon is revised.] → Tests assert the core file keeps the same 99.26 canvas size and lavender fill, with no coral `#FF7A66`.
- [Error and pending feedback exist only in the expanded form; starting minimized means a failed pause/resume is only visible after expanding.] → Accepted: those states can only be entered from the expanded form, so no feedback is hidden from the action that caused it. No new minimized-form feedback is in scope.

## Migration Plan

No data or storage migration. Rollback is a revert of the initial collapsed state, the pill's logo rendering, and the pill styles; no other surface depends on the minimized default.

## Open Questions

- Exact rendered logo size inside the pill (around 24px) — settled during visual verification in a real browser, within the spec's legibility requirement; does not affect spec or task structure.
