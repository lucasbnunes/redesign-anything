# Design

## Context

The rule CSS field is a controlled `<textarea>` in `Editor.tsx` (currently `RULE_CSS_LABEL`, `rows={8}`, mono font). `App` owns the draft: `Editor.tsx` calls `onDraftChange({...draft, ...patch})` on every field change, and `App` streams the draft CSS into the ephemeral preview after a quiet period (App.tsx). The DOM test harness (`App.test.ts`) queries `textarea[aria-label="CSS"]`, sets `.value`, and dispatches input events. The Side Panel is a dedicated Vite entry using React 19, Tailwind 4, and HeroUI, tested under `happy-dom`. The extension manifest sets no custom CSP, so extension pages run the MV3 default (`script-src 'self'`), which rules out CDN-loaded editors and WebAssembly without a CSP change.

See proposal.md for motivation and scope.

## Goals / Non-Goals

**Goals:**

- A CodeMirror 6 CSS editor inside the existing rule form, with: CSS highlighting, line numbers, auto-indent, bracket matching and auto-close, active-line highlight, soft wrapping, undo/redo, and in-editor search.
- GitHub Light theme via a maintained theme package, consistent with the light panel.
- The existing draft, ephemeral-preview, save, discard, and unsaved-draft-guard flows continue to work unchanged.
- The CSS field keeps an accessible name so label-based queries and assistive technology still reach it.
- The Side Panel DOM test suite keeps covering CSS editing without a real browser.

**Non-Goals:**

- CSS validation, linting, or property autocomplete.
- Dark theme support.
- Any change to revision history, persistence, synchronization, or background behavior.
- Editors for other fields (name, pattern) — they stay plain inputs.

## Decisions

### D1: CodeMirror 6 with handpicked modules, not the meta package

Install the granular packages: `@codemirror/state`, `@codemirror/view`, `@codemirror/language`, `@codemirror/commands`, `@codemirror/search`, `@codemirror/autocomplete` (for `closeBrackets`), `@codemirror/lang-css`, plus `@uiw/codemirror-theme-github` (for `githubLight`). Do not install the `codemirror` meta package: it glues in every core extension (search, lint, autocomplete UI, all commands) and roughly doubles the shipped size for features this form does not use. Alternatives rejected: Monaco (multi-MB payload, web workers, CSP friction; see proposal), Ace (stale React wrapper, fragile under `happy-dom`), Lexical + shiki (would make this repo own the editor semantics), plain textarea + shiki (capped below the required editing aids).

### D2: One thin in-repo React wrapper, no wrapper dependency

Create `src/sidepanel/CssCodeEditor.tsx` that owns a single `EditorView` in a ref and exposes a controlled-style interface: `value`, `onChange(next: string)`, `ariaLabel`, `readOnly`. Avoid `@uiw/react-codemirror` and similar wrappers: their API surface is larger than needed and adds a dependency whose maintenance is outside our control. The wrapper is small enough to own.

Sync pattern (avoids feedback loops): an `updateListener` emits `onChange` only when the transaction is not the wrapper's own external-sync dispatch; incoming `value` props are compared with `view.state.doc.toString()` and dispatched only when they differ. This keeps `App`'s real session replacements working: opening another rule while an editor is open replaces the draft (`App.openEditor`), and a successful save replaces the session with `ruleDraftFrom(committed)` — whose CSS equals the just-committed draft, so the comparison makes it a no-op. Revert and undo do not rewrite the draft (the restored CSS reaches pages through synchronization, not the open editor), an external change only moves `baselineVersion` while the draft is kept, and discard closes the editor entirely.

### D3: Extension set and theme

```text
EditorState.create extensions:
  lineNumbers()              gutter
  history()                  undo/redo
  indentOnInput()            keep indentation on newline (lang-css drives it)
  bracketMatching()          pair highlight
  closeBrackets()            pair auto-close
  highlightActiveLine()      cursor line marker
  EditorView.lineWrapping    soft wrap for narrow panel
  css()                      @codemirror/lang-css grammar + indentation
  search({ top: true })      in-editor find panel
  githubLight                @uiw/codemirror-theme-github
keymap.of(defaultKeymap, historyKeymap, searchKeymap, indentWithTab)
```

`indentOnInput` and `css()` come from the language package; do not hand-roll indentation. The search panel and its keymap come from `@codemirror/search` (Ctrl+F / Cmd+F as standard). `githubLight` from `@uiw/codemirror-theme-github` rather than a hand-written theme: the user approved a theme dependency, and a maintained mapping of the GitHub palette avoids drifting token colors.

### D4: Accessibility and disabled state

Set the CSS label as the content's accessible name through `EditorView.contentAttributes` (`aria-label={RULE_CSS_LABEL}` on `.cm-content`), so the existing label-based queries and screen readers keep one labeled editing surface. When `isSaving || isReverting` is true, the wrapper switches the view to read-only (`EditorState.readOnly` + `EditorView.editable`) instead of a DOM `disabled` attribute, matching how the form disables every other field.

### D5: Test strategy — driver over the view, plus one E2E check

The harness in `App.test.ts` changes from `textarea[aria-label="CSS"]` + `.value` to:

- Query: the element carrying `aria-label="CSS"` (`.cm-content`), which is a standard `role="textbox"` element.
- Read/write: a thin test driver that reaches the `EditorView` from the DOM node (`EditorView.findFromDOM`) and sets the document with `view.dispatch` or `EditorState` transactions, then asserts the resulting draft state through existing spies (preview writes, storage commits).

Typing behavior itself (keystroke routing, bracket auto-close as you type, search keymap) is verified in one Playwright E2E check against the built panel, not in `happy-dom`. This split keeps the fast DOM suite for form logic and puts real editor interaction where a real layout engine exists.

### D6: Bundle scope

Only the Side Panel entry imports CodeMirror. No dynamic import is planned: the editor is the panel's core interaction and lazy-loading it would flash the plain form on every open. Expected growth is on the order of 100-200 KB gzipped; `vite build` output and the release zip are checked after implementation.

Measured at implementation against the prior commit (`8ccf68e`):

| Output | Before | After | Growth |
| --- | --- | --- | --- |
| Side Panel JS | 25.29 kB / 7.79 kB gzip | 395.22 kB / 130.95 kB gzip | +369.93 kB raw / +123.16 kB gzip |
| Release zip | 288,921 B | 410,355 B | +121,434 B |
| Popup JS | 9.19 kB / 3.33 kB gzip | 9.19 kB / 3.33 kB gzip | 0 |
| Other entry chunks | unchanged hashes and sizes | unchanged hashes and sizes | 0 |

Both entry CSS files grew by 446 B (about 0.08 kB gzip) because the shared Tailwind layer now includes the editor's utility classes. The gzip growth is inside the 100-200 kB assumption, and `scripts/check-build.mjs` passes.

## Risks / Trade-offs

- [CodeMirror 6 needs real DOM measurement (rects, client sizes) that `happy-dom` stubs with zeros] → Spike task first: run the wrapper in the existing `happy-dom` suite before porting all tests. Fallbacks if it fails: stub the few measurement APIs the view uses in the test setup, or move the editor component out of `happy-dom` tests and cover it through state-level tests plus the Playwright E2E.
- [Search panel and gutters can overflow the narrow side panel width] → The wrapper constrains width and relies on `lineWrapping`; verify in the E2E check and override search-panel styles with a small theme extension if needed.
- [Session replacement while the editor stays mounted (switching rules through `openEditor`, post-save refresh) could fight the view's update listener] → The D2 sync pattern (compare before dispatch; ignore self-dispatched updates) is the guard; a regression test covers the rule-switch path. Revert, undo, and discard need no guard: the current `App` keeps the draft on revert and undo, and discard closes the editor.
- [Bundle growth on the panel entry] → Accepted by decision; measured after implementation with `vite build` and the zip size check script.
- [`@uiw/codemirror-theme-github` drift from panel colors over time] → Acceptable: GitHub Light is close to the slate palette and the dependency can be replaced by an in-repo theme extension without touching the wrapper's interface.

## Migration Plan

Single change, no storage or message-format impact. Rollback is a revert of the commit; the draft and preview flows are untouched, so no data migration is needed.
