# Tasks

## 1. Storage pre-write stylesheet notification

- [x] 1.1 Add the pre-write stylesheet listener channel to `RuleStorage` (registration mirroring `subscribe`/`onCommitted` conventions, listener failures isolated like `#notify`) and fire it in `#commit` with the planned stylesheet effects (`{ ruleId, path, css }`, `css: null` for removals) immediately before the rename loop begins; verify a new storage test observes the notification before the stylesheet content changes on disk
- [x] 1.2 Verify `CommittedRuleChanges` consumers are unaffected: the post-commit `subscribe`/`onCommitted` contract (already-committed records, emitted after rules.json, stylesheet, and history are durable) is unchanged and existing storage tests pass: `npx vitest run --project mcp-server storage`

## 2. Failed-commit correction and repair writes

- [x] 2.1 When a commit fails after the pre-write notification fired, emit the same channel with the actual post-rollback disk state for each announced stylesheet (read/stat the restored targets; `null` when the rollback removed the file), and verify with a failure-injection `fileSystem` adapter test that the correction carries the pre-state content
- [x] 2.2 Verify the failed-commit correction leaves no stale suppression: a test where a planned write fails and a genuine external edit then lands on that stylesheet still reports the external edit (watcher-level end-to-end via `markExpected`)
- [x] 2.3 Route `writeStylesheet` repair writes through the same pre-write notification so repair suppression no longer relies on the incidental identical-content match, and verify the existing "does not report a repair write that matches the committed content" watcher test still passes unchanged

## 3. Leader wiring and watcher regression coverage

- [x] 3.1 Move `markExpected` in `openLeaderResources` (leader.ts) from the post-commit subscription to the pre-write stylesheet channel, keeping the post-commit listener out unless another consumer needs it, and verify the failover external-edit test passes: `npx vitest run --project mcp-server failover`
- [x] 3.2 Switch the suppression subscriptions in `watcher.test.ts` ("suppresses internal storage commits and still reports later external edits", "commits a genuine edit as exactly one version and one broadcast") to the pre-write channel, and verify both pass with their existing timing budgets
- [x] 3.3 Add the deterministic race regression test: a delayed `fileSystem` adapter (rename of history/index targets stalls past the stylesheet settle) drives an internal CSS-changing commit mid-commit-window; assert `onExternalEdit` is not called for the internal write and the final committed state is correct — this is the repro shape of the CI failure
- [x] 3.4 Make the one-version test's `onExternalEdit` mutator skip when the edit CSS equals the current rule's CSS (mirroring `RuleService.applyExternalEdit`), and verify the test still commits the genuine external edit as exactly one version and one broadcast
- [x] 3.5 Verify the `cli.test.ts` "wires committed writes so the watcher creates no extra revision" test still passes through the production `openLeaderResources` wiring (the test needs no subscription change): `npx vitest run --project mcp-server cli`

## 4. Integration verification

- [x] 4.1 Run the full mcp-server suite and verify no regressions across watcher, storage, service, server, failover, and cli tests: `npx vitest run --project mcp-server`
- [x] 4.2 Re-run the new deterministic race regression test in a loop (at least 20 iterations) to confirm it is stable under repetition and fails against the pre-fix wiring when temporarily reverted: `npx vitest run --project mcp-server watcher --repeat 20`
