# Tasks

## 1. Page-matching rule selector

- [x] 1.1 Add `selectPageRules(rules, tab)` to `packages/extension/src/sidepanel/lib/sidepanel-state.ts` and refactor `selectHighlightedRuleIds` to map it to IDs; verify with `npx vitest run --config vitest.config.ts --project extension packages/extension/src/sidepanel/test/sidepanel-state.test.ts`
- [x] 1.2 Extend `sidepanel-state.test.ts` for eligible, unavailable, disabled, tombstoned, and cascade-ordered page rules; verify the same filtered test command passes
- [x] 1.3 Confirm existing highlighting still passes by running `npx vitest run --config vitest.config.ts --project extension packages/extension/src/sidepanel/test/App.test.ts`

## 2. This page / All rules navigation

- [x] 2.1 Add `RuleListView` state, exported tab label constants, and the labelled tablist with roving tabindex and Left/Right/Home/End behavior in `App.tsx`; verify `npm run typecheck --workspace @redesign-anything/extension` passes
- [x] 2.2 Render This page from `groupRules(selectPageRules(...))` with origin, matching-rule count, no-match empty state, and unavailable-context message; render All rules from the existing groups; verify the targeted App test below covers each state
- [x] 2.3 Add `App.test.ts` coverage for default view, tab selection and ARIA state, page filtering including disabled rules, counts, no-match and unavailable states, and preserving the selected view across storage refresh and active-tab change; verify with `npx vitest run --config vitest.config.ts --project extension packages/extension/src/sidepanel/test/App.test.ts`

## 3. Editor navigation and unsaved-draft confirmation

- [x] 3.1 Add a pure draft-dirty helper for existing rules and create drafts; verify with a colocated unit test run through `npx vitest run --config vitest.config.ts --project extension packages/extension/src/sidepanel/test/`
- [x] 3.2 Add the guarded navigation path in `App.tsx` (immediate clean leave, pending confirmation for dirty drafts, confirm discards preview and leaves, cancel preserves everything) and an inline labelled confirmation with `Leave without saving` and `Keep editing` actions; verify typecheck passes
- [x] 3.3 Add the labelled `Back to rules` action to `Editor.tsx` and route it through the same guard as the view tabs; verify a clean Back closes the editor and a dirty Back opens the confirmation without a bridge call
- [x] 3.4 Add `App.test.ts` coverage for clean Back, dirty Back, cancel preserving draft and preview, confirm removing the preview and returning, and the tab bar honoring the same guard; verify with `npx vitest run --config vitest.config.ts --project extension packages/extension/src/sidepanel/test/App.test.ts`

## 4. Integration verification and documentation

- [x] 4.1 Update `.agents/skills/verify-redesign-anything/features/extension-popup-sidepanel.md` with the This page / All rules steps, expected labels, and the unsaved-draft confirmation procedure; verify every quoted label matches the exported constants and the rendered UI
- [x] 4.2 Run `npm test --workspace @redesign-anything/extension` and `npm run typecheck --workspace @redesign-anything/extension`; verify both exit successfully with no skipped navigation tests
- [x] 4.3 Run `npm run check --workspace @redesign-anything/extension` and confirm the changed side-panel files are formatted and lint-clean

## Workflow follow-up

- Archive the change after review and verification pass.
