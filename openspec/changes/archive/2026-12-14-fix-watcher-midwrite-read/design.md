# Design

## Context

See proposal.md for the failure, its reproduction, and why the fix belongs in the implementation rather than the tests.

Current settle path (`packages/mcp-server/src/watcher.ts`): chokidar emits `add`/`change`/`unlink` immediately; `#schedule` restarts a per-path debounce; `#settle` then performs a single `readFile`, normalizes, compares against the expected-content and in-memory rule guards, and reports the result via `onExternalEdit`. Nothing distinguishes a file that is still being rewritten from a file whose save has finished: an in-place save (truncate-then-write) can be observed at the empty/partial instant, and that observation is committed downstream by `RuleService.applyExternalEdit` (empty CSS passes `StyleRuleSchema`, `'' !== previous.css`).

Production wiring is `openLeaderResources` (`leader.ts`): watcher edits flow into `service.applyExternalEdit`, and storage writes stylesheets atomically (temp + rename), so internal writes never truncate. The only truncating writers are external in-place saves — exactly what the watcher exists to serve.

## Goals / Non-Goals

**Goals:**

- A mid-rewrite observation never reaches `onExternalEdit`, for empty *and* partial content.
- Once an in-place save finishes, the final content commits as exactly one version (no extra revision from the rewrite burst).
- Existing watcher behavior for deletes, identical-content events, expected internal writes, and unknown rule IDs is unchanged.
- Existing test timing budgets (200-300 ms post-event waits, 40-50 ms debounces) still hold.

**Non-Goals:**

- Changing `StyleRuleSchema.css` (e.g. `minLength(1)`) — see proposal Out of scope.
- Repairing a stylesheet that an external process left empty (no re-write of committed CSS to disk; the rule simply keeps its committed CSS, matching the spec scenario "Stylesheet settles as empty").
- Making stability detection perfect: any watcher-level heuristic can be beaten by a sufficiently slow writer; the design reduces the window to a residual, not to zero.

## Decisions

### 1. Stability at the event layer: chokidar `awaitWriteFinish`

Enable `awaitWriteFinish` on the watcher's chokidar instance with thresholds derived from the existing per-instance `debounceMs`:

- `stabilityThreshold = debounceMs` (test instances: 40 ms; production default: 200 ms)
- `pollInterval = max(10, debounceMs / 2)`

A `change` event then fires only after the file's size has held steady for `stabilityThreshold` across `pollInterval` polls, so `#settle` reads a finished file. Chokidar's own machinery (size-stability polling, used widely by bundler tooling) replaces hand-rolled confirmation logic.

*Alternatives considered:*

- **Two-read confirmation inside `#settle`** (read, wait, re-read, commit only if identical): also handles partial reads, but reimplements what chokidar already does, keeps the first read racing the writer, and adds bespoke per-path state.
- **Empty-content guard only**: fixes the observed `''` failure but not partial reads of larger stylesheets rewritten in place.
- **Default `awaitWriteFinish` values** (2000 ms): would break every watcher test's timing budgets; hence scaling from `debounceMs`.

The chokidar default of `awaitWriteFinish` on `add` during initial scans does not matter here (`ignoreInitial: true`), and `unlink` is not subject to write-finish waiting, so delete reporting is unaffected.

### 2. Empty-read guard inside `#settle`

If the settled read returns empty content, reschedule the settle once (one extra debounce window) instead of reporting. If the next read is still empty, drop the event silently — the rule keeps its committed CSS; the next genuine write produces a new event and a fresh settle.

*Alternatives considered:*

- **Commit the empty content** (status quo): the defect being fixed.
- **Treat empty as deletion**: surprising semantics; deletion has its own explicit flow and repair (`onExternalDelete` rewrites the stylesheet).

The reschedule exists because `awaitWriteFinish` proves *size stability*, not *writer completion*: an interrupted writer can leave the file at size 0, and an overloaded machine can still delay the final write past the stability window (the exact CI collapse). One bounded retry closes the common window; the drop ensures empty never commits.

### 3. Defensive guard in `RuleService.applyExternalEdit`

After normalization, empty CSS returns without committing (mirroring the identical-content no-op path). This makes "empty content never becomes a rule update" true at the commit boundary regardless of the watcher, so any future event source (or a residual watcher race under extreme load) fails safe: no version, no revision, no broadcast, no empty stylesheet written back over user content.

### 4. Test coverage from the deterministic repro shape

Add a watcher test that reproduces the mid-rewrite state exactly: open the stylesheet with `'w'` (truncates now), hold the handle while the debounce settles, then write the real content and close. Assert no edit is reported while the file is empty mid-rewrite, and exactly one edit with the final content after completion. Extend the existing "collapses duplicate events" test to assert the committed `css` value, closing the hole where a corrupted commit could pass a count-only assertion.

## Risks / Trade-offs

- [Very slow writers (> stability threshold + one reschedule) can still commit stable-but-partial content] → Accepted residual; identical to any polling-based watcher heuristic, and bounded by the empty-content guard for the dominant truncate-first pattern. The service guard bounds the worst case to "a revision with partial CSS", never an empty rule.
- [Event latency grows by ~1.5-2x debounceMs] → Worst case ~80-100 ms in tests, ~300-400 ms in production; production already tolerates a 200 ms debounce. Test budgets keep ≥100 ms margin; the task list includes re-checking each existing wait.
- [`stop()` with an in-flight write-finish timer] → Chokidar cancels pending timers on close; `stop()` already awaits watcher close and pending settles, so no new cleanup is required, but a task verifies it.
- [Extra stat polling per event] → Negligible: per-path, per-edit, in a directory with a handful of files.

## Migration Plan

No persistence, API, or on-disk format changes. Deploy and rollback are a normal server release/revert; no data migration is involved.
