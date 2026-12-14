# Design

## Context

The brand values live in `docs/design-system/tokens.css` (Phase 1 preview, to be deleted after implementation). The production theme is `packages/extension/src/theme/tokens.css`: two theme blocks (light/dark) with full `:root`/`:host` selector lists and literal `oklch()` values. It is imported unlayered after `@heroui/styles`, so it wins the cascade over HeroUI's default theme. The floating control imports the same file as inline text into its Shadow Root (`floating-toggle-styles.ts`, `?raw` import), so the file must stay self-contained — no var() indirection that depends on a primitive block, and every block must keep the `:host` variants.

HeroUI v3 components consume semantic CSS variables directly (`button--primary` reads `--accent`/`--accent-foreground`; the checked Switch track reads `--accent` with an ink `--accent-foreground` thumb) and derive their hover/soft/disabled states via `color-mix` from those anchors. Only Button, Switch, and Spinner are HeroUI in this codebase; tabs, rule cards, alerts, fields, and the floating control are hand-rolled but read the same variables through Tailwind v4 utilities that HeroUI's `@theme` maps onto them.

## Goals / Non-Goals

**Goals:**

- Translate the preview values into the existing `theme/tokens.css` variable names, in the file's current shape. That file becomes the sole source of truth.
- Theme HeroUI by supplying brand anchor values only; keep every library-derived behavior (hover steps, soft colors, disabled opacity, motion curves, radius scale) exactly as HeroUI computes it.
- Give the hand-rolled surfaces the brand metaphor through a small additive set of app-level tokens.
- Keep the floating control fully self-contained in its Shadow Root.

**Non-Goals:**

- Porting the preview's three-layer token architecture (primitive scales, `--brand-*`, `--button-*`, `--switch-*` component tokens) into the app. Those names die with the docs; nothing in the app reads them.
- Overriding any HeroUI derivation except the single documented exception below.
- Replacing or restyling any HeroUI component with custom primitives.
- Touching the CodeMirror editor behavior (compartments, keymaps, accessibility semantics) — only its syntax theme changes.

## Decisions

1. **Values copied as literals, not architecture.** New hex values land directly in the existing variable names, both theme blocks. No primitive scale ships, so no `:root`-only block can break the Shadow Root, and no preview-only name (`--ease-out`, `--radius-sm`, `--button-*`) can collide with HeroUI's own `@theme` variables. Alternative (port the layered file) rejected: it reintroduces the Shadow-Root gap and name collisions for zero runtime benefit.

2. **Derivation wins.** HeroUI computes `--accent-hover`, `--default-hover`, `--danger-hover`, all `-*-soft` colors, disabled opacity (0.5), and its easing curves from the anchors. We do not override any of them. Consequence recorded for posterity: the primary button hover derives to `#E67161` (coral inked 10%), not the preview's lighter coral-400 — accepted, since the goal is a branded HeroUI, not a pixel-clone of the preview. The Switch OFF track follows `--default` (lavender-100 light / lavender-900 dark) rather than the preview's ink track; this strengthens the metaphor (OFF = original page = lavender).

3. **One documented derivation override: `--accent-soft-foreground`.** The derived secondary-button text measures 3.61:1 on the lavender-100 secondary background in light mode — below AA for 14px text (dark passes at 4.74:1). We set `--accent-soft-foreground` to ink-900 (light) / lavender-50 (dark). Only the secondary Button variant consumes this variable in this app, so the blast radius is exactly the intended component. A comment in `theme/tokens.css` states the measured ratios, because the contrast tables in the preview docs will be deleted.

4. **Anchor inputs stay direct brand values:** `--accent: #FF7A66` with `--accent-foreground: ink-900` in both themes (white on coral is 2.55:1; ink is 6.32:1 — this also makes the checked Switch thumb ink for free). Dark `--danger-foreground` is ink-950 (white on danger-500 is 3.76:1; ink-950 is 4.92:1). `--focus` is lavender-600 (light) / lavender-400 (dark). `--background` dark is the logo tile `#20202A`.

5. **Additive app tokens** (new names, defined per theme in `theme/tokens.css`, consumed only by hand-rolled markup): `--tab-underline` (coral-600 light / coral-500 dark), `--card-active-border` (coral border for enabled rule cards; outranks the matched border), `--card-matched-bg` / `--card-matched-border` (lavender tint/border), `--badge-matched-bg` / `--badge-matched-fg` (lavender badge, ink text), `--indicator-active` / `--indicator-paused` (coral / muted lavender-400 light, lavender-600 dark).

6. **Radius rescale through HeroUI's derived scale.** `--radius` goes 0.25rem → 8px. HeroUI's `@theme` then derives `rounded-lg` = 8px (buttons), `rounded-xl` = 12px (rule cards), `rounded-2xl` = 16px — matching the design intent with no per-component radius overrides. The floating control's expanded radius currently computes `calc(var(--radius) * 3)`; the multiplier changes to `*2` so it stays 16px.

7. **Floating toggle indicator semantics swap.** `floating-toggle-styles.ts` aliases `--floating-toggle-accent: var(--success)` and uses `--warning` for the paused dot; they become `var(--indicator-active)` / `var(--indicator-paused)`. Connection colors (success/warning) remain reserved for the connection dots in the Popup and Side Panel headers. The action button keeps reading `--default` (now the lavender secondary surface). The widget stays self-contained; no HeroUI or Tailwind CSS enters host pages.

8. **Header mark via resolved theme.** Headers render an `<img>` whose `src` is `monochrome-dark.svg` in light and `monochrome-light.svg` in dark, chosen with the existing `useResolvedTheme()` hook — the same signal the CodeMirror theme compartment already uses. The mark is `aria-hidden`; titles and status labels are unchanged. Both SVGs are already shipped in `packages/extension/public/`.

9. **CodeMirror brand theme, same plumbing.** A new module (e.g. `sidepanel/editor-theme.ts`) builds light and dark themes with `createTheme` from `@uiw/codemirror-themes` (already a dependency); `CssCodeEditor.tsx`'s `editorTheme()` returns those instead of `githubLight`/`githubDark`, keeping the theme compartment untouched. Provisional syntax mapping (brand anchors only): backgrounds `--field-background` (white / ink-950); comments ink-400; selectors lavender-700 light / lavender-300 dark; properties foreground; values coral-700 light / coral-400 dark; strings success-600/500; line numbers ink-300/ink-500. `@uiw/codemirror-theme-github` is removed from dependencies once nothing imports it.

10. **Docs deletion, verification-gated.** `docs/design-system/` is deleted only after the surfaces are verified in Chrome in both color schemes. The rationale that lived in the preview README survives as short comments at the point of use in `theme/tokens.css`, plus this document.

## Risks / Trade-offs

- [Derived hovers/softs differ from the approved preview (e.g. hover `#E67161` vs preview coral-400)] → Accepted by decision 2; the preview was explicitly not the contract, `theme/tokens.css` is. If the design team later insists on exact steps, each is a one-line variable override.
- [`--radius` rescale ripples into every `rounded-*` utility across the app (4px→8px base)] → Intended by the design; the Chrome verification pass covers all surfaces.
- [Switch OFF track reads `--default`, coupling it to the secondary-button surface] → Deliberate (decision 2); if a neutral track is ever wanted, a `.switch { --switch-control-bg: ... }` component-hook override exists without touching primitives.
- [CodeMirror palette is provisional and needs design sign-off] → It is the last task; if sign-off contests the mapping, that task alone splits into a follow-up change without holding the core rebrand.
- [Floating toggle loses its green "active" dot, which some users may read as status] → Color is always redundant with the existing label and title text; the metaphor (coral = redesigned) is the system's core rule and applies everywhere.

## Migration Plan

Single change, visual only — no storage, API, manifest, or dependency behavior changes (one dependency removed: `@uiw/codemirror-theme-github`). Rollback is reverting the commit. Verify in Chrome: Popup and Side Panel in both color schemes, editor open with CSS visible, rule cards in all four enabled/matched states, floating control active and paused on a host page, keyboard focus traversal on tabs and buttons.

## Open Questions

- Final sign-off on the provisional CodeMirror syntax mapping (decision 9). Deferrable: it changes token *values* at most, not the approach or task breakdown.
