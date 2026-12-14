# Tasks

## 1. Theme token swap

- [x] 1.1 Replace every light-block value in `packages/extension/src/theme/tokens.css` with the brand light values from `docs/design-system/tokens.css` (background `#F8F6F9`, foreground/muted/border/separator from ink, surfaces white/lavender-50/lavender-100, `--accent: #FF7A66` with `--accent-foreground` ink-900, `--default` lavender-100, `--focus` lavender-600, field tokens per the preview's semantic table, status hexes per its status table, `--radius`/`--field-radius` 8px) and verify `npm run build` in `packages/extension` succeeds with the Side Panel loading the new light values
- [x] 1.2 Replace every dark-block value the same way (background `#20202A` logo tile, ink surfaces, lavender-900 `--default`, coral `--accent`, lavender-400 `--focus`, ink-950 `--danger-foreground`) and verify the build still succeeds and the dark block contains no leftover oklch values from the old theme
- [x] 1.3 Add the `--accent-soft-foreground` override (ink-900 light / lavender-50 dark) with a comment recording the measured ratios (derived light value 3.61:1 fails AA; overrides pass) and verify the comment and both values are present in the file
- [x] 1.4 Add the additive app tokens (`--tab-underline`, `--card-active-border`, `--card-matched-bg`, `--card-matched-border`, `--badge-matched-bg`, `--badge-matched-fg`, `--indicator-active`, `--indicator-paused`) to both theme blocks with the design.md values, and verify each new name resolves in both blocks (grep for each in the file, exactly two definitions)

## 2. Side Panel and Popup surfaces

- [x] 2.1 Add the brand mark to the Side Panel header: an `aria-hidden` `<img>` beside the title whose `src` switches between `monochrome-dark.svg` (light) and `monochrome-light.svg` (dark) via `useResolvedTheme()`, and verify the Side Panel renders the mark in both schemes
- [x] 2.2 Add the same brand mark to the Popup header and verify the Popup renders the mark in both schemes
- [x] 2.3 Restyle the Side Panel view tabs: selected underline reads `--tab-underline` (replacing `border-foreground`) and keyboard focus uses the lavender focus color (replacing `outline-foreground`), and verify the selected tab shows a coral underline and lavender focus ring in both schemes
- [x] 2.4 Restyle rule cards in the Side Panel list: enabled cards read `--card-active-border`, matched cards read the matched fill/border/badge tokens, active outranks matched on the border, and disabled/matched-off cards stay neutral — verify all four enabled/matched combinations render correctly
- [x] 2.5 Run the extension test suite (`npm run test` in `packages/extension`) and `npm run typecheck`, and verify all existing Side Panel and Popup tests still pass with the restyled markup

## 3. Floating toggle restyle

- [x] 3.1 In `floating-toggle-styles.ts`, change the indicator aliases: `--floating-toggle-accent` reads `--indicator-active` and the paused dot reads `--indicator-paused` (replacing `--success`/`--warning`), and verify the paused and active indicator colors come from the new tokens in both schemes
- [x] 3.2 Change the expanded radius multiplier from `calc(var(--radius) * 3)` to `* 2` and verify the expanded control measures 16px corner radius with `--radius` at 8px
- [x] 3.3 Run the extension test suite and `npm run typecheck`, and verify the floating toggle tests still pass with the restyled stylesheet

## 4. CodeMirror brand theme

- [ ] 4.1 Create `packages/extension/src/sidepanel/editor-theme.ts` exporting brand light and dark themes built with `createTheme` from `@uiw/codemirror-themes` using the provisional syntax mapping in design.md decision 9, and verify `npm run typecheck` passes with the new module
- [ ] 4.2 Replace `githubLight`/`githubDark` in `CssCodeEditor.tsx`'s `editorTheme()` with the brand themes, remove the `@uiw/codemirror-theme-github` dependency from `package.json`, and verify `npm run build` and the extension test suite pass with the dependency removed
- [ ] 4.3 Verify the editor visually in both color schemes: syntax highlighting uses the brand mapping, the background follows the field token, and the theme still switches live with the OS color-scheme

## 5. End-to-end verification and cleanup

- [ ] 5.1 Load the built extension in Chrome and verify every surface in both color schemes: Popup, Side Panel (tabs, all four rule-card states, editor with CSS), and the floating control on a host page in active and paused states
- [ ] 5.2 Verify keyboard accessibility on every themed surface: focus indicators are the lavender ring and never removed, and the header mark is ignored by the accessibility tree
- [ ] 5.3 Delete `docs/design-system/` after 5.1 and 5.2 pass, and verify no source file references it (grep the repo for `design-system`) and `npm run build` still succeeds
- [ ] 5.4 Run the full check suite (`npm run typecheck`, `npm run test`, `npm run check`) at the repo root and verify everything is green

## Workflow follow-up

- Archive the change after review, then verify the archived specs (`extension-visual-theme` new, `extension-identity` modified) read correctly in `openspec list --specs`.
