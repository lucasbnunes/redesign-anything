# Proposal

## Why

The Side Panel rule editor captures CSS in a plain `<textarea>`. Users write multi-line CSS by hand with no syntax highlighting, no line numbers, no bracket help, and no in-editor search. Reviewing and correcting rule CSS is slow and error-prone. A real code editor for this field improves editing comfort and rule quality.

## What Changes

- Replace the CSS `<textarea>` in the rule editor (`packages/extension/src/sidepanel/Editor.tsx`) with a CodeMirror 6 editor.
- The editor provides these editing aids: CSS syntax highlighting, line numbers, auto-indent on newline, bracket matching and auto-close, active-line highlight, soft line wrapping, undo and redo history, and in-editor search.
- Apply the GitHub Light theme through a theme dependency so the editor matches the light panel interface.
- Keep the existing draft, ephemeral-preview, save, and discard flow unchanged; typing in the editor still previews on matching open pages without committing.
- Keep the CSS field reachable for assistive technology and for label-based test queries by giving the editor content an accessible name.
- Adapt the Side Panel DOM test harness: tests drive the editor through a thin driver over the CodeMirror state instead of typing into a textarea.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `sidepanel-rule-management`: add a requirement that rule CSS is edited in a code editor with specified editing aids, while the existing draft, preview, save, and discard requirements continue to apply without change.

## Impact

- Code: `packages/extension/src/sidepanel/Editor.tsx` (CSS field becomes a CodeMirror component), a new editor module under `src/sidepanel/`, and the test helpers in `packages/extension/src/sidepanel/test/App.test.ts` that query and type into the CSS field.
- Dependencies (extension workspace only): `@codemirror/view`, `@codemirror/state`, `@codemirror/language`, `@codemirror/commands`, `@codemirror/search`, `@codemirror/autocomplete`, `@codemirror/lang-css`, and `@uiw/codemirror-theme-github` for the GitHub Light theme.
- No manifest change, no CSP change, no background or content-script change. The side panel bundle grows by the CodeMirror modules; other entries are unaffected.
