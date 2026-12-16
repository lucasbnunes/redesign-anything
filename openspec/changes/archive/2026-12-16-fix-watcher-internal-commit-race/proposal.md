# Proposal

## Why

A merge-to-main CI run failed `packages/mcp-server/test/watcher.test.ts:185` ("suppresses internal storage commits and still reports later external edits"): the watcher reported storage's own internal commit — `body { color: orange; }` — as a genuine external edit. The cause is a structural ordering gap, not a mid-rewrite read: `RuleStorage.#commit` renames the stylesheet (new content becomes visible to chokidar) before it swaps the in-memory rule map and before the post-commit notification that calls `watcher.markExpected`. During that gap the watcher's settle finds no expected mark and a stale in-memory rule, so any event-loop stall in the commit tail (CI load, GC, threadpool congestion) lets the settle win and misreport the internal write. The 2026-12-14 fix-watcher-midwrite-read change addressed a different observation of this test file (mid-rewrite empty reads) and incidentally narrowed this window via `awaitWriteFinish`, but the gap was never closed — so the flake recurred.

## What Changes

- Storage gains a **pre-write stylesheet notification**: before a commit's renames make new stylesheet content visible on disk, subscribers receive the planned stylesheet effects (`{ ruleId, path, css }`, `css: null` for planned removals) so the watcher can mark them expected ahead of any observable filesystem event.
- The post-commit notification (`CommittedRuleChanges`) is unchanged and remains the durability signal; only the timing of watcher suppression marking moves earlier.
- A commit that fails after the pre-write notification emits a **correction** carrying the restored stylesheet state, so a failed commit cannot leave a stale suppression mark that would swallow one later genuine external edit.
- The production wiring (`openLeaderResources`) and the watcher tests subscribe to the pre-write notification for `markExpected` instead of the post-commit one.
- `watcher.test.ts` "commits a genuine edit as exactly one version and one broadcast" gets a defense-in-depth guard: its `onExternalEdit` mutator mirrors `RuleService.applyExternalEdit`'s identical-CSS no-op, so the test asserts the one-version contract even if a spurious callback ever fires again.
- A regression test reproduces the race deterministically (delaying the commit tail past the watcher's settle) and asserts the internal commit is not reported.

Out of scope: changing the 200 ms debounce, the `awaitWriteFinish` thresholds, or the storage commit/rollback mechanics themselves; widening timing budgets again (the fix removes the timing assumption instead of enlarging it).

## Capabilities

### New Capabilities

_None._

### Modified Capabilities

- `rule-persistence`: the "Internal writes do not cause watcher loops" requirement gains a timing guarantee — internal stylesheet writes SHALL be marked expected before their content becomes observable on the filesystem, and a failed commit SHALL not leave a stale suppression mark. Loop prevention stops relying on the commit tail out-running the watcher settle.

## Impact

- `packages/mcp-server/src/storage.ts` — pre-write stylesheet notification in the commit path, plus a correction notification on post-pre-write commit failure.
- `packages/mcp-server/src/leader.ts` — suppression subscription moves from the post-commit listener to the pre-write listener.
- `packages/mcp-server/test/watcher.test.ts` — suppression tests move to the pre-write notification; new deterministic race regression test; identical-CSS guard in the one-version test's mutator.
- `packages/mcp-server/test/cli.test.ts` — unchanged: the "wires committed writes so the watcher creates no extra revision" test relies on the production `openLeaderResources` wiring rather than its own suppression subscription.
- Production behavior for users is unchanged: external edits still commit after the 200 ms debounce; internal writes still create no extra revision. The change closes a rare race where a spurious watcher callback could reach `RuleService.applyExternalEdit` as a no-op mutation.
