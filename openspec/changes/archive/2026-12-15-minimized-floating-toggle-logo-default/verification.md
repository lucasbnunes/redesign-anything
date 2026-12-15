# Verification notes (task 3.3)

Real-browser visual check with the built extension (normal `43120` build,
rebuilt after an abandoned port-isolation attempt was reverted) on the
verify-skill fixture page `http://127.0.0.1:43121/page.html?tab=a` with a
matching rule seeded through `upsert_rule`
(`f492a461-4efc-4153-be98-db0679bb379c`). Dark scheme is the headless
Chromium default here; light was applied live with CDP
`Emulation.setEmulatedMedia` (`prefers-color-scheme: light`), which switched
the host theme without a reload.

Evidence: `.agents/skills/verify-redesign-anything/evidence/20261214-113940/`
(`minimized-*`, `expanded-*`, `crop-*` files).

| State | Minimized pill | Expanded |
| --- | --- | --- |
| Dark, active | Full logo (viewBox `0 0 128 128`, fills `#FF7A66` + `#A98BEF`, 24px), no indicator | Coral dot `rgb(255, 122, 102)`, "Pause redesign" |
| Dark, paused | Core-only (viewBox `42 42 44 44`, single `#A98BEF` path), no indicator | Muted lavender dot `rgb(143, 107, 225)`, "Resume redesign" |
| Light, active | Full logo, same literal brand fills, legible on light surface | Coral dot `rgb(255, 122, 102)` |
| Light, paused | Core-only lavender frame, legible on light surface | Muted lavender dot `rgb(183, 154, 242)` |

Fresh mount starts minimized (`collapsed: "true"`, 42x42, only
"Expand redesign control") in `minimized-widget-active.json`. Pause/resume
and expand/collapse round-trips were driven with real CDP clicks in both
schemes; pause removed/restored the seeded style tag as expected.

Outcome: **pass, no pill-size adjustment.** At the rendered 24px the
core-only variant reads heavier than the full logo (as anticipated in the
design risks) but its frame shape is clearly legible in both schemes, so
task 1.3's ~24px size is kept.

## Refinement: imported icon assets (same day, supersedes minimized rows above)

Per product feedback the pill no longer inlines copied path data: it imports
`public/icons/icon.svg` (tight crop, no padding) when active and
`public/icons/icon-core.svg` when paused — a copy of `icon.svg` in the same
directory with only the coral path's fill set to `transparent`, so the core
keeps the same size and position in both variants. Vite inlines both as
`data:image/svg+xml` URIs in the lazy chunk (verified in the bundle; no
public-URL reference).

Re-verified in a real browser (fixture page, rule
`89312ec1-f064-4de4-b91a-9dfa9a2c8a71` seeded via `upsert_rule`, dark default
+ CDP light emulation, real clicks for expand/pause/collapse/resume).
Evidence: `.agents/skills/verify-redesign-anything/evidence/20261215-125633/`
(`minimized-icon-*`, `crop-icon-*`).

- Dark/light, active: `<img>` data-URI, viewBox `12.86 9.98 99.26 99.26`,
  coral + lavender present, rendered 24px, no indicator; full tight logo
  clearly legible in both schemes.
- Dark/light, paused: same viewBox and rendered/natural size, coral absent
  (transparent), lavender core at its active-logo size/position, no
  indicator; core frame recognizable in both schemes.
- Expanded dot behavior unchanged from the run above (code untouched).

Outcome: **pass, no pill-size adjustment** at 24px.

## Refinement 2: centered core export (same day)

`icon-core.svg` was re-exported with the lavender core centered on the same
99.26 canvas (`viewBox="0 0 99.26 99.26"`, no coral silhouette), superseding
the transparent-coral copy above. Tests/design/tasks were updated to match
(no `fill="transparent"` assumption; same canvas size + lavender fill asserted).

Re-verified in a real browser (rule `210d9348-fbf1-4344-aad3-eff4862a4ad7`,
dark default + CDP light emulation, real expand/pause/collapse/resume clicks).
Evidence: `.agents/skills/verify-redesign-anything/evidence/20261215-131835/`
(`minimized-core-*`, `crop-core-*`).

- Dark/light, paused minimized: data-URI `<img>`, viewBox `0 0 99.26 99.26`,
  lavender only, rendered 24px, no indicator; crops show the core centered
  in the pill at the same size as the core in the active logo.
- Dark/light, active minimized: unchanged `icon.svg` (coral + lavender),
  clearly legible tight logo in both schemes.
- Expanded dot retained: coral `rgb(255, 122, 102)` active,
  muted lavender `rgb(143, 107, 225)` paused (dark probes this run).

Outcome: **pass, no pill-size adjustment** at 24px.
