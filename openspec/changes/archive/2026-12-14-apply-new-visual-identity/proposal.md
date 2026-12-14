# Proposal

## Why

The design team delivered a new visual identity anchored on the shipped logo mark (coral `#FF7A66`, lavender `#A98BEF`, ink `#20202A`), previewed in `docs/design-system/` but not yet applied. The extension's surfaces (Popup, Side Panel, in-page floating control, CSS editor) still render the old neutral theme, so the product's own interface does not express its brand. The preview was approved for implementation.

## What Changes

- Swap the values in `packages/extension/src/theme/tokens.css` to the new brand palette for every existing semantic variable, in both light and dark blocks. The file keeps its current shape: HeroUI-named variables, literal values, self-contained selector lists (`:root`/`:host` variants). `theme/tokens.css` becomes the sole source of truth for the theme; `docs/design-system/` is a preview artifact and will be deleted after verification.
- Theme the existing HeroUI components (Button, Switch, Spinner) by supplying brand values to their token inputs only. HeroUI's own derived states (hover, soft, disabled opacity, motion, radius scale) stay exactly as the library computes them. One deliberate derivation override: `--accent-soft-foreground` (secondary button text) uses ink/lavender-50 for AA contrast, because the derived value measures 3.61:1 in light mode.
- Add a small set of app-level tokens consumed by hand-rolled surfaces: selected-tab underline, rule-card active/matched borders and fills, matched badge, and the redesign-state indicators (coral = active/redesigned, muted lavender = original/paused).
- Update hand-rolled markup in the Side Panel and Popup: coral underline on the selected view tab, lavender focus rings on hand-rolled controls, coral border on enabled rule cards, and the brand mark in the surface headers using the theme-appropriate monochrome logo variant (assets already shipped in `packages/extension/public/`).
- Restyle the in-page floating toggle inside its Shadow Root: indicator dot uses the redesign-state semantics (coral when the origin is redesigned, muted lavender when paused) instead of connection colors, the action button follows the secondary lavender surface, and the expanded radius becomes 16px (the current `calc(var(--radius) * 3)` multiplier must change to `*2` because `--radius` grows from `0.25rem` to `8px`).
- Replace the CSS editor's GitHub CodeMirror themes with a brand light/dark syntax theme built with `@uiw/codemirror-themes` `createTheme` (dependency already installed), mapped onto the brand palette; the existing light/dark theme-switching compartment is unchanged.
- No new primitive components are introduced anywhere; HeroUI components are themed, not replaced.

## Capabilities

### New Capabilities

- `extension-visual-theme`: One shared brand theme across every extension surface (Popup, Side Panel, floating control, CSS editor) in light and dark, and the brand semantics of the redesign-state indicator (coral = redesigned, muted lavender = original page), kept distinct from connection-status colors.

### Modified Capabilities

- `extension-identity`: gains a requirement that the Popup and Side Panel headers display the brand mark, using the variant that stays legible in the active theme.

## Impact

- `packages/extension/src/theme/tokens.css` — value swap, one derivation override, new app-level tokens.
- `packages/extension/src/sidepanel/App.tsx`, `packages/extension/src/popup/App.tsx` — header mark, tab underline, focus rings, rule-card states.
- `packages/extension/src/content/views/floating-toggle-styles.ts` — indicator semantics, radius multiplier.
- `packages/extension/src/sidepanel/CssCodeEditor.tsx` plus one new CodeMirror theme module — brand syntax themes replace `@uiw/codemirror-theme-github` usage.
- `docs/design-system/` — deleted after Chrome verification (it is a preview artifact, not a source of truth).
- No API, storage, manifest, or dependency changes; the `@uiw/codemirror-theme-github` dependency becomes unused and is removed.
