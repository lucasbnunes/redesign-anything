# Proposal

## Why

A merge-to-main CI run failed `packages/mcp-server/test/watcher.test.ts:234` (`expected '' to be 'body { color: navy; }'`) at version 2 — a stylesheet read caught **mid-rewrite** was committed as a genuine external edit. The trigger is a rare timing collapse (a loaded CI runner lets the debounced read land while a truncate-then-write save is in progress), but the defect is real and production-shared: `StylesheetWatcher.#settle` trusts a single post-debounce `readFile`, and every downstream layer (`StyleRuleSchema.css` with no length constraint, `RuleService.applyExternalEdit`, storage commit) accepts the empty result, durably committing an empty rule, overwriting the user's stylesheet with `''`, and broadcasting it. The race was reproduced deterministically against the real watcher: truncating a watched file and holding it mid-rewrite makes the watcher commit `css: ''` as a new version.

## What Changes

- The watcher settles on **stable** stylesheet content only: a filesystem event for a file still being rewritten (content changing under the watcher) defers the settle instead of committing what happens to be readable at that instant.
- A settle that reads **empty** content treats it as a write in progress and reschedules; empty stylesheet content is never reported as a genuine external edit.
- `RuleService.applyExternalEdit` ignores empty CSS defensively, so no other empty-content source can create a revision.
- The watcher test that asserts only the callback count ("collapses duplicate events") also asserts the committed content, closing a hole where the race could produce a silent pass with corrupted content.
- Non-atomic (truncate-then-write) external saves — which some editors and tools perform — become a supported, safe editing mode.

Out of scope: constraining `StyleRuleSchema.css` itself (e.g. `minLength(1)`), which would change validation for every producer and consumer of the shared schema (MCP upserts, sidepanel, RPC transfer); the guards above make it unnecessary for this fix.

## Capabilities

### New Capabilities

_None._

### Modified Capabilities

- `rule-persistence`: the "External stylesheet edits become rule updates" requirement gains stability and non-empty guarantees — the server commits only settled, non-empty content, and never turns a mid-rewrite read into a rule version.

## Impact

- `packages/mcp-server/src/watcher.ts` — `#settle` gains empty-read rescheduling; the chokidar watch gains write-stability handling.
- `packages/mcp-server/src/service.ts` — `applyExternalEdit` empty-CSS guard.
- Tests: `packages/mcp-server/test/watcher.test.ts` (new mid-rewrite scenario, content assertion in the collapse test), plus timing budgets of `server.test.ts` and `failover.test.ts` external-edit waits.
- No API, schema, RPC, or on-disk format changes; the MCP tool surface and synchronization broadcast are unchanged.
