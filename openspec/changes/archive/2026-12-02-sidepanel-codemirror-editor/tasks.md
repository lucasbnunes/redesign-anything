# Tasks

## 1. Dependencies

- [x] 1.1 Add the CodeMirror dependencies to `packages/extension/package.json` (`@codemirror/state`, `@codemirror/view`, `@codemirror/language`, `@codemirror/commands`, `@codemirror/search`, `@codemirror/autocomplete`, `@codemirror/lang-css`, `@uiw/codemirror-themes`) and verify `npm install` and `npm run typecheck` both succeed

## 2. CSS editor component

- [x] 2.1 Spike the `happy-dom` compatibility risk from design.md: render a minimal CodeMirror `EditorView` inside the existing extension vitest project, dispatch a document change, and read the document back; verify the spike test passes, or record the chosen fallback (measurement stubs or state-level coverage) in the change notes
- [x] 2.2 Create `packages/extension/src/sidepanel/CssCodeEditor.tsx` with the D2 sync pattern (compare before dispatch, ignore self-dispatched updates) and the D3 extension set (line numbers, history, indent-on-input, bracket matching, close-brackets, active-line highlight, line wrapping, search panel, `css()` grammar, `githubLight`, standard keymaps), and verify the spike test still passes against the wrapper
- [x] 2.3 Add component tests for the wrapper contract: the content carries the CSS label as accessible name, `onChange` fires on user edits, an external `value` change rewrites the document exactly once, and `readOnly` blocks edits; verify the component test file passes

## 3. Form integration and test port

- [x] 3.1 Replace the CSS `<textarea>` in `packages/extension/src/sidepanel/Editor.tsx` with `CssCodeEditor` (wired to `draft.css` and `onDraftChange`, labelled `RULE_CSS_LABEL`, read-only while saving or reverting, min-height styling per design) and update the `App.test.ts` harness helpers to query the `aria-label="CSS"` editing surface and drive it through a test driver over `EditorView`; verify the full extension vitest project passes
- [x] 3.2 Add App-level regression coverage for the real session-replacement paths from design.md (switching to another rule while editing and the post-save session replacement update the editor document exactly once with no update loop) and for the paths that must not touch the document (revert and undo keep the draft, discard closes the editor); verify the new tests pass

## 4. End-to-end and bundle verification

- [x] 4.1 Verify real editor behavior in the built Side Panel with Playwright: typing inserts bracket pairs automatically, line numbers render, and Ctrl+F opens the in-editor search and steps through matches; verify the check passes (promote it to a kept test if E2E infrastructure exists, otherwise run it through the playwright tooling)
- [x] 4.2 Run the extension `npm run build`, confirm `scripts/check-build.mjs` passes, and record the Side Panel chunk and release zip size growth; verify the growth is on the order assumed in design.md (~100-200 KB gzipped) and that no other entry changed size

## Workflow follow-up

- Review the change, then archive it once the review requirements are satisfied.
- Verify the archived result after archiving.
