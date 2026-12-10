# Tasks

## 1. Locale-aware revision timestamp module

- [x] 1.1 Create `packages/extension/src/sidepanel/lib/revision-time.ts` exporting `formatRevisionTimestamp(createdAt, options?)` that builds a memoized `Intl.DateTimeFormat` with `dateStyle: "medium"` and `timeStyle: "short"`, defaulting `locale` to `undefined` and `timeZone` to the system zone, and falls back to `String(createdAt)` for a non-finite timestamp; verify with `npm run typecheck --workspace @redesign-anything/extension`.
- [x] 1.2 Move `revisionOptionLabel` into the same module, composing `Version N · timestamp · summary` and skipping an empty/whitespace summary; verify the module exports compile and are the ones imported by the editor in task 2.
- [x] 1.3 Add `packages/extension/src/sidepanel/test/revision-time.test.ts` pinning `locale: "en-US", timeZone: "UTC"` (for example `Nov 14, 2023, 12:30 PM`), pinning `locale: "pt-BR", timeZone: "America/Sao_Paulo"` for the same instant to prove the UTC→local shift without a `UTC` suffix, covering a summary present/absent/blank, and covering the non-finite fallback; verify the new test file passes with `npm run test --workspace @redesign-anything/extension`.

## 2. Panel rendering and integration tests

- [x] 2.1 Replace the fixed UTC formatter and the `MONTH_LABELS` table in `packages/extension/src/sidepanel/Editor.tsx` with imports from `lib/revision-time.ts`, leaving `revisionHistory` and the select markup otherwise unchanged; verify the panel still renders revision options via the existing edit-rule flow.
- [x] 2.2 Update the `revision history and rollback` cases in `packages/extension/src/sidepanel/test/App.test.ts` so expected timestamps derive from `Intl.DateTimeFormat` with the documented options for the running locale/timezone instead of hard-coded UTC strings, while still asserting version, summary, newest-first order, and the empty/offline states; verify the extension test suite passes.
- [x] 2.3 Confirm no other surface renders revision timestamps (search the extension sources for `createdAt`/`UTC`) and record in the change review that only the Side Panel revision select is affected.

## 3. Repository verification

- [x] 3.1 Run `npm test` from the repository root and verify the shared, mcp-server, and extension projects pass with the new and updated tests.
- [x] 3.2 Run `npm run typecheck` and `npm run check` and verify both complete without new diagnostics or formatting changes outside the files this change lists.
- [x] 3.3 Run `openspec validate "format-revision-time-as-local" --strict` and verify the change reports valid with no warnings.

## Workflow follow-up

- Sync the modified `sidepanel-rule-management` requirement into the main spec, then archive the change after review.
