# Tasks

## 1. Watcher write-stability handling

- [x] 1.1 Enable chokidar `awaitWriteFinish` in `StylesheetWatcher.start()` with `stabilityThreshold = debounceMs` and `pollInterval = max(10, debounceMs / 2)`, per design.md decision 1, and verify the existing watcher suite passes with unchanged timing budgets: `npx vitest run --project mcp-server watcher`
- [x] 1.2 Add the empty-read guard in `#settle`: an empty settled read reschedules one extra debounce window; a second empty read drops the event without reporting, per design.md decision 2, and verify no existing watcher test regresses

## 2. Service-level empty-CSS guard

- [x] 2.1 Make `RuleService.applyExternalEdit` return without committing when the normalized CSS is empty, mirroring the identical-content no-op path, and verify with a new service test that empty CSS produces no version, revision, broadcast, or stylesheet write

## 3. Watcher regression coverage for mid-rewrite saves

- [x] 3.1 Add a watcher test that reproduces the deterministic mid-rewrite shape: open the stylesheet with `'w'` (truncate), hold the handle past the debounce, then write the final content and close — assert no edit is reported while the file is empty mid-rewrite, and exactly one edit carrying the final content commits after completion
- [x] 3.2 Extend the "collapses duplicate events into one callback" test to also assert the committed `css` content on the callback, closing the count-only silent-pass hole, and verify the extended test passes
- [x] 3.3 Confirm `watcher.stop()` cleans up cleanly with an in-flight write-finish timer (stop while a stability poll is pending does not hang or throw), verified by a test that stops the watcher immediately after a mid-rewrite write burst

## 4. Integration verification

- [x] 4.1 Run the full mcp-server project suite and verify the external-edit paths in `server.test.ts` ("commits external stylesheet edits through the rule service") and `failover.test.ts` (leader-restart external edit) pass within their existing waits: `npx vitest run --project mcp-server`
- [x] 4.2 Re-run the reproduction script shape from the diagnosis (in-place truncate held mid-rewrite, then complete) against the fixed watcher — the temporary harness at `C:\Users\lucas\AppData\Local\Temp\opencode\repro-midwrite.mjs` can be re-bundled — and verify it now reports no empty edit and exactly one final edit
