# Tasks

## 1. Shared foundations

- [x] 1.1 Move the pure revision helpers (`createRuleRevision`, `appendRuleRevision`, `trimRuleRevisions`, `withCssRevision`, `nextRuleTimestamp`) from `packages/mcp-server/src/revisions.ts` into `packages/shared` with a stable export, re-export them from the server module so existing imports keep working; verify all existing shared and mcp-server tests pass unchanged and new shared unit tests cover append/trim/monotonic-timestamp behavior.
- [x] 1.2 Add the ephemeral preview schemas to `packages/shared` (`CssPreviewEntrySchema` = `{ css, baseVersion }` with positive-integer version, plus a bounded `ruleId → entry` record schema for the `cssPreviews` storage key); verify unit tests accept valid entries and reject malformed ones (bad version, non-string CSS, corrupt record).

## 2. User-control rule mutations

- [x] 2.1 Extend `src/user-control/contract.ts` with `upsert_rule` (`{ id?, name, urlPattern, patternType?, css, enabled?, priority? }`) and `delete_rule` (`{ ruleId }`) operations: strict params schemas, tagged success results, and client methods in `src/user-control/client.ts`; verify contract and client unit tests cover validation, requestId correlation, and error mapping for both operations.
- [x] 2.2 Implement `upsert_rule` in `UserControlController` mirroring server semantics: create with generated ID/`urlpattern`/enabled defaults, version 1 and one revision; update preserving identity and omitted fields, version+1 with exactly one `"Updated CSS"` revision only when CSS changed; tombstoned ID → `rule_deleted`; invalid pattern for its type → `invalid_request` before any write; use the shared revision helpers and the existing serialized queue/latest-storage re-read; verify controller unit tests cover create defaults, metadata-only vs CSS saves, revision trimming at 20, tombstone rejection, invalid patterns, and concurrent external updates.
- [x] 2.3 Implement `delete_rule` in `UserControlController`: tombstone with `deletedAt`, version+1, timestamp advance, record retained; missing → `rule_not_found`; repeat delete → idempotent success; verify controller unit tests assert the stored tombstone shape, unchanged unrelated records, and both error paths.
- [x] 2.4 Wire both operations through `createUserControlDispatcher` and the runtime listener; verify dispatch and user-control integration tests cover extension-page senders, structured error responses, and that a committed upsert/delete reaches `chrome.storage.local.rules` through the fake storage.

## 3. Connected-only revert forwarding

- [x] 3.1 Add a flush capability to `SyncController` that resolves once pending local rule uploads have been sent (or reports failure when disconnected); verify sync-controller unit tests cover flush with pending changes, flush when idle, and flush while offline.
- [x] 3.2 Add the `revert_rule` user-control operation (`{ ruleId, version? }`): gate on the connection façade (`bridge_unavailable` with connect-to-server message when offline), flush pending uploads, POST the shared `RpcRequestSchema` payload (`operation: "revert_rule"`) to `http://127.0.0.1:43120/rpc` through an injectable fetch-like transport, validate the reply with the shared RPC response schema, and map leader errors (`revision_not_found`, `no_previous_revision`, …) to bounded user-control errors without local writes; verify contract/controller/dispatch/client tests cover the offline gate, successful forwarding, flush failure, malformed replies, and leader error mapping.

## 4. Content preview overlay

- [x] 4.1 Extend content `startup.ts` to watch and read the `cssPreviews` key alongside `rules`/`pausedOrigins`, validate entries with the shared schema (skipping corrupt ones), and apply the overlay in reconciliation: an eligible rule's style element uses preview CSS only when `baseVersion === rule.version`, at the same cascade position; verify content unit tests cover overlay application, ineligible rules (disabled/tombstoned/non-matching/paused origin), preview update and removal without reload, and the stale-version guard.
- [x] 4.2 Keep previews out of the startup cache and synchronization: cache writes receive committed rules only and `SyncController` continues watching only `rules`; verify tests assert the cache contains committed CSS while a preview is active, a simulated reload restores committed CSS, and a storage change to `cssPreviews` triggers no rule upload.

## 5. Side Panel app foundation and rule list

- [x] 5.1 Build `src/sidepanel/lib/chrome-adapter.ts` (structural chrome interface: active-tab query/activation/URL events, storage get/set/onChanged for `rules`, `pausedOrigins`, `cssPreviews`, preview clearing on panel load) and a React-free `SidePanelStateController` with generation-guarded refresh, domain/pattern grouping, shared-matcher highlighting, and `eligible | unavailable` tab context; verify unit tests with structural fakes cover grouping (single-host patterns vs regex/pattern-string groups), disabled-rule inclusion, tombstone exclusion, tab-change refresh, and external storage refresh.
- [x] 5.2 Replace the scaffold: `main.tsx` as the only real-chrome module wiring adapter + user-control client into `App.tsx`, `index.css` with `@import "@heroui/styles"` and panel sizing, remove scaffold CSS/HelloWorld usage from the sidepanel entry; verify `npm run build` succeeds and the built panel HTML loads the new entry.
- [x] 5.3 Implement the list UI in `App.tsx`: grouped rule rows with name/pattern/enabled state, active-tab highlight, per-rule enable/disable switches using the existing `set_rule_enabled` operation (no optimistic writes), loading/empty/error states with bounded messages and create affordance; verify `sidepanel/test/App.test.ts` (createElement + act, aria-label queries, fakes) covers rendering, switch commits through the bridge, empty state, and error retry.

## 6. Create, edit, delete, and live preview editor

- [x] 6.1 Implement the create/edit form (name, URL pattern, pattern type, CSS, optional priority/enabled) with pre-commit validation feedback and `upsert_rule` commits that re-read latest storage; verify App tests cover valid creation, invalid-pattern and missing-field rejection without bridge calls, metadata-only vs CSS saves, and the external-change notice when storage updates the edited rule.
- [x] 6.2 Implement the CSS editor preview lifecycle: debounced (~200 ms) `cssPreviews` writes with `baseVersion` from the current baseline, Save that commits via `upsert_rule` then removes the preview entry, Discard that removes it, and cleanup on editor close/`pagehide`; verify App tests assert preview writes carry the base version, Save order (commit then remove), Discard/remove paths, and that typing never calls a rule-mutation operation.
- [x] 6.3 Implement the delete confirmation flow calling `delete_rule` only after explicit confirmation; verify App tests cover confirm → tombstone commit and list removal, cancel → no bridge call, and error display on failure.

## 7. Revision history and rollback UI

- [x] 7.1 Implement the revision dropdown (stored metadata, newest first, ≤20, empty state) plus Undo (revert without version) and per-revision revert through the `revert_rule` operation, enabled only while the connection status is connected, with an explicit offline message and bounded error display; verify App tests cover metadata rendering, offline disabled state with message, actions enabling when polled status turns connected, revert/Undo bridge payloads, and leader-error surfacing without local state change.

## 8. End-to-end integration

- [ ] 8.1 Add `sidepanel/test/sidepanel-integration.test.ts` modeled on the popup integration harness (real SyncController + UserControlController + dispatcher + client + two happy-dom content windows, fake WebSocket leader, injectable fake RPC transport): verify create/edit/toggle/delete hot-reload the right pages and upload winners to the leader, preview overlays apply without version bumps and never reach cache or leader, Save produces the server-compatible revision shape, offline edits converge on reconnect handshake, and connected revert forwards to `/rpc` then refreshes pages via the broadcast while offline revert is refused.
- [ ] 8.2 Run `npm run check`, `npm run typecheck`, `npm test`, and `npm run build` from the repository root; verify all shared, mcp-server, and extension projects pass with no Slice 1–4 regressions and the release build contains the new sidepanel entry plus unchanged document-start injection.

## 9. Verification skill update

- [ ] 9.1 Replace the "Slice 5 scope (future work)" section of `.agents/skills/verify-redesign-anything/features/extension-popup-sidepanel.md` with driven procedures and evidence paths for: panel target opens with the real manager, create rule (storage + disk evidence), editor preview (probe change with unchanged version), Save (version/revision/history-file evidence), connected revert and Undo, offline disabled rollback state, delete tombstone (storage + disk), and cleanup; verify every documented selector, command, and expected output matches the implemented UI by executing the procedures.
- [ ] 9.2 Update `features/README.md` and `SKILL.md` so the primary-surface description and feature index present Slice 5 management as implemented; verify no remaining "future work" claim contradicts the new recipes.
- [ ] 9.3 Run the complete `verify-redesign-anything` workflow (doctor, ownership checks, all feature recipes including the new Side Panel procedures) against a rebuilt extension; verify new Slice 5 evidence plus existing injection, sync, inspection, screenshot, widget, and popup checks pass, all temporary state is restored, artifacts stay under the run's evidence directory, and no leader, fixture, browser, or verification rule remains after cleanup.

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied (`openspec-apply-change` completion, then the archive workflow).
- Verify the archived result: main specs gain `sidepanel-rule-management` and the `css-rule-injection` preview requirements.
