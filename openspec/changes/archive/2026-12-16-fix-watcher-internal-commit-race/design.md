# Design

## Context

See proposal.md - Why for the CI failure and the TOCTOU gap. Current state that shapes this design:

- `RuleStorage.applyMutation` commits via `#commit` (storage.ts:785-841): stage temp files, rename stylesheet first, then history, then `rules.json`, swap the in-memory map, and only then `#notify` listeners with `CommittedRuleChanges`. The stylesheet rename is the first moment new CSS is visible to chokidar; `markExpected` currently happens in the post-commit listener, so there is a guaranteed window where the file says "new", memory says "old", and `#expected` is empty.
- `StylesheetWatcher.#settle` (watcher.ts:170-239) suppresses a settled read via, in order: `#expected` entry match, deleted-rule guard, identical-content match against the in-memory rule. With chokidar v4 `awaitWriteFinish` (threshold = debounceMs), the settle for an internal write lands ~85 ms after the rename with the 40 ms test debounce (~400 ms with the 200 ms production default). The commit tail (two more renames, swap, notify) normally finishes in ~1-2 ms, but any event-loop stall in that tail flips the order: expired timers run before pending rename completions, so the settle wins and reports the internal commit.
- The production wiring (`openLeaderResources`, leader.ts:100-104) uses the same post-commit subscription for `markExpected`; `RuleService.applyExternalEdit`'s identical-CSS guard (service.ts:584) absorbs a false report as a no-op mutation only because the storage queue serializes behind the originating commit. Two watcher tests observe the callback directly and fail without that guard.

## Goals / Non-Goals

**Goals:**

- Suppression of internal stylesheet writes is established **before** the write is observable on disk - no timing assumption remains.
- A failed commit cannot poison suppression for later genuine external edits.
- The failing test (`watcher.test.ts:148`) and the same-defect test (`watcher.test.ts:224`, unconditional mutator) stop being sensitive to event-loop stalls, deterministically.
- `CommittedRuleChanges` semantics stay untouched: it remains the post-durability signal for sync/broadcast consumers.

**Non-Goals:**

- Changing debounce or `awaitWriteFinish` timing (the fix removes the race the timings were papering over).
- Touching the storage commit/rollback mechanics beyond adding notifications around them.
- Hardening `server.test.ts` / `failover.test.ts`: their assertions observe committed outcomes, which the service guard already protects; the defect is fixed at the source instead.

## Decisions

### 1. Pre-write stylesheet notification in storage

`RuleStorage` gains a second listener channel, invoked inside `#commit` immediately **before** the rename loop begins, carrying the planned stylesheet effects with the same shape as `CommittedStylesheet` (`{ ruleId, path, css }`, `css: null` for planned removals). Surface: a `subscribeStylesheetPlans(listener)` registration - naming to match the existing `subscribe`/`onCommitted` conventions.

Why before the rename loop rather than after each stylesheet rename: the map write is synchronous, so firing before any rename guarantees the mark exists with zero observable gap; firing between renames still leaves a (microsecond) window and depends on the loop not being interrupted. The mark content (`planned css`) is fully known before any I/O.

Why a separate channel rather than extending `CommittedRuleChanges`: the existing contract's doc explicitly promises "already committed records" emitted "only after rules.json, the stylesheet, and history snapshots are on disk" (storage.ts:70-73). Pre-write records violate that promise; sync and broadcast consumers must never see them. A separate channel keeps each contract honest.

*Alternatives considered:*

- **Swap the in-memory map before the stylesheet rename**: violates the rollback invariant "memory changes only after the whole commit succeeds" and breaks the failed-mutation observability guarantee.
- **Watcher-side second confirmation (reschedule the settle once before reporting)**: another heuristic ladder; provably beatable by a bigger stall - the same class of fix that already failed once.
- **Service-level only (make all callbacks idempotent like `applyExternalEdit`)**: hides the symptom; the watcher still emits false externals, and direct-observer tests still flake.

### 2. Correction notification on failed commits

If the commit fails after the pre-write notification fired (staging or rename failure), the storage emits the same channel with the **restored** stylesheet state for every planned stylesheet effect that had been announced: the pre-state content if the target still exists after rollback, `null` if the rollback removed it. The listener re-marks expected accordingly. `#restore` is best-effort, so the correction reports the actual post-rollback disk state rather than assuming it: read each affected stylesheet (or stat for existence) before notifying.

This keeps the suppression map exact without requiring transactional filesystem writes, and bounds the harm of a stale mark to nothing: a genuine external edit following a failed commit is compared against the corrected expectation.

*Alternative considered:* expiring marks after N ms - reintroduces a timing assumption in a different place; rejected.

### 3. Wiring: subscribe pre-write, keep post-commit for durability consumers

`openLeaderResources` moves its `markExpected` loop from the `storage.subscribe` listener to the pre-write listener. Nothing else in the leader uses the post-commit stylesheets list today; `RuleService.onCommitted` and `LeaderExtensionSync` keep consuming `CommittedRuleChanges`. Tests that wire suppression themselves (`watcher.test.ts:165-169`, `watcher.test.ts:257-261`) switch subscriptions the same way; `cli.test.ts:148` relies on `openLeaderResources` and needs no subscription change.

### 4. Regression coverage from the deterministic repro shape

The race is deterministic when the commit tail is stalled past the settle. Two layers of coverage:

- **Race regression test**: inject a filesystem adapter (the `fileSystem` option already exists for failure-injection tests, storage.ts:30-40) whose `rename` for the history/index targets delays long enough for the stylesheet settle to fire mid-commit; assert `onExternalEdit` is not called for the internal commit and that the final post-commit state is correct.
- **Defense-in-depth in the one-version test**: make `watcher.test.ts:224`'s `onExternalEdit` mutator skip when `edit.css` equals the current rule's CSS, mirroring `applyExternalEdit`. The test then asserts the one-version contract even if a spurious callback ever reaches it again, and it keeps testing the genuine-edit path through the same code.

The existing failing test (`watcher.test.ts:148`) keeps its bare spy and its 300 ms silence window - with the pre-write mark it passes deterministically because suppression no longer depends on the commit tail.

## Risks / Trade-offs

- [A listener that throws in the pre-write channel could block the commit] → Same isolation rule as `#notify`: listener failures are caught and logged-to-nothing; suppression marking must be infallible by construction (a plain map write).
- [A crash between the pre-write notification and the rename leaves a stale mark] → The mark equals the css the mutation was about to commit; after a process crash the watcher is gone too (same process). On restart the watcher is rebuilt with an empty expected map, so the staleness cannot outlive the process that created it.
- [Two mutations to the same rule queued back-to-back] → The single-writer queue serializes commits, so pre-write notifications are also serialized; the watcher's per-path single expected entry always reflects the in-flight commit.
- [`writeStylesheet` repair writes bypass the pre-write channel if left untouched] → Route `writeStylesheet` through the same pre-write notification so repair writes are suppressed by construction, not by the incidental identical-content match (its current safety).

## Migration Plan

No on-disk format, API, RPC, or protocol changes. Deploy and rollback are a normal server release/revert. The pre-write listener is additive at the storage layer; callers that do not subscribe to it receive no expected-write marks, while the post-commit `subscribe`/`onCommitted` channel remains durability-only.
