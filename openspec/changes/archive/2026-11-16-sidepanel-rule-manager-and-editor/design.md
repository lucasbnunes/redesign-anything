# Design

## Context

See `proposal.md` for motivation. Current state (verified in code):

- The Side Panel is the CRXJS scaffold (`src/sidepanel/App.tsx`, stock Vite CSS, no chrome access). The manifest already declares `side_panel.default_path` and every needed permission; the Popup opens it via `chrome.sidePanel.open({ tabId })` inside the click gesture.
- The user-control bridge (`chrome.runtime.sendMessage`, contract in `src/user-control/contract.ts`) supports only `connection_status`, `reconnect`, `set_origin_paused`, `set_rule_enabled`. `UserControlController` serializes mutations, re-reads latest storage per turn, and advances `version`/`updatedAt` (`Math.max(now, prev + 1)`); `ChromeUserControlStorage.writeRules` validates every record with `StyleRuleSchema` and writes the whole `rules` key. Extension-page senders (no `sender.tab`) already pass the sender check.
- Any validated write to `chrome.storage.local.rules` hot-reloads open pages (content `startup.ts` → `injector.ts`) and propagates to the leader automatically (`SyncController.#applyLocalChange` uploads records that beat the last known server state; offline edits converge at the next handshake). The leader commits extension winners verbatim and appends a revision when CSS changed (`storage.ts #applyRevisionInvariant`).
- Revision entries carry metadata only. Historical CSS lives in server disk `history/<id>/<version>.css`, readable only inside `RuleStorage.readHistorySnapshot` via `revert_rule`. The leader's `/rpc` endpoint already accepts validated `RpcRequestSchema` POSTs (including `revert_rule`) from `chrome-extension://` origins (`bridge.ts isAllowedOrigin`); no server change is needed to call it.
- Revision helpers (`createRuleRevision`, `appendRuleRevision`, `trimRuleRevisions`, `withCssRevision`, `nextRuleTimestamp`) live in `packages/mcp-server/src/revisions.ts` but are pure functions over shared schemas.
- Popup architecture is the proven template: entry-only chrome contact, structural adapter, React-free state controller with generation-guarded refresh, `useSyncExternalStore`, HeroUI v3 subpath imports + Tailwind via `@import "@heroui/styles"`, no optimistic writes, 1.5 s connection-status polling. Tests are `.test.ts` only, `createElement` + `act`, structural fakes; `popup/test/popup-integration.test.ts` wires real sync + user-control + content scripts against one fake chrome.

User decisions recorded: editor uses **ephemeral preview + explicit Save**; rollback is **connected-only**.

## Goals / Non-Goals

**Goals:**

- Reuse the established storage→sync→hot-reload path for every committed mutation; keep the server and the RPC/sync wire contracts untouched.
- Keep preview state strictly ephemeral: never cached, never synced, never able to masquerade as a committed rule.
- Keep extension-committed revision/version semantics byte-compatible with the server's invariants so either replica can win reconciliation without repair.

**Non-Goals:**

- No code-editor library (syntax highlighting, autocomplete); a plain styled textarea is sufficient.
- No preview of historical CSS content in the revision dropdown (metadata only; materializing old CSS is what revert does).
- No offline revert, no local history replication, no sync-protocol changes.
- No changes to Popup, floating control, manifest, or MCP server behavior.

## Decisions

### 1. New user-control operations for create/edit/delete; reuse `set_rule_enabled`

Add `upsert_rule` and `delete_rule` to `USER_CONTROL_OPERATIONS` with the same request/response discipline (strict Zod params, tagged results, bounded error codes). Params mirror the server's `upsert_rule` shape (`{ id?, name, urlPattern, patternType?, css, enabled?, priority? }`); the form always submits complete field state. Controller semantics mirror the server service so both replicas produce identical records:

- Create: generated unique ID (`crypto.randomUUID`), defaults `urlpattern`/enabled, version 1, one revision.
- Update: preserve identity and omitted fields; CSS unchanged → version+1, no revision; CSS changed → exactly one revision (`"Updated CSS"`); tombstoned ID → `rule_deleted`.
- Delete: tombstone (`deletedAt`, version+1, timestamp advance), record retained for sync; missing → `rule_not_found`, already deleted → idempotent success (matches server).
- Pattern validity is checked before commit (shared matcher compile), failing closed with `invalid_request`.

Alternative: route mutations through the leader `/rpc` like revert. Rejected — it would break offline-first management, which the existing local-write + sync path already provides for free.

### 2. Promote revision helpers to `packages/shared`

Move the pure revision functions from `mcp-server/src/revisions.ts` to `packages/shared` (re-exported from the server module to keep its imports stable). The extension controller must append/trim revisions with exactly the server's semantics (ascending, newest 20, monotonic timestamps); one implementation prevents drift between replicas. Alternative: duplicate the logic extension-side — rejected, divergence risk against `#applyRevisionInvariant`.

### 3. Preview channel: `cssPreviews` storage key overlaid by the injector

New key `chrome.storage.local.cssPreviews`: `Record<ruleId, { css, baseVersion }>`, schema in `packages/shared`. The Side Panel adapter writes it directly (extension page, single editor session, debounced ~200 ms); previews are not rule mutations, so they bypass the user-control queue. Content `startup.ts` watches the third key and reconciliation reads it; for each eligible rule, a preview with `baseVersion === rule.version` replaces the CSS in that rule's style element at the same cascade position. Cache writes (`cache.ts`) continue to receive committed rules only; `SyncController` keeps watching only `rules`, so previews cannot sync.

Lifecycle: the editor removes its entry on Save (after commit), Discard, and editor/panel close (`pagehide`, best-effort); the panel clears all `cssPreviews` on load so an orphaned entry from a killed panel cannot survive into a new session; the `baseVersion` guard makes any survivor inert as soon as the rule changes.

Alternatives: (a) debounced committed writes — rejected, rotates the 20-slot history during typing and syncs every keystroke window; (b) direct runtime messages to content scripts — rejected, does not survive navigation/reload and needs per-tab routing; the storage overlay is uniform, SPA-safe, and offline-safe.

### 4. Connected-only revert via the leader's existing `/rpc`

New user-control operation `revert_rule` (`{ ruleId, version? }`). Handler: gate on the sync connection façade (disconnected → `bridge_unavailable` with a connect-to-server message); flush pending local rule uploads through the SyncController so the leader reverts from the latest state; POST `{ protocolVersion: 1, operation: "revert_rule", params: { id, version? } }` to `http://127.0.0.1:43120/rpc` with an injectable fetch-like transport; validate the reply with the shared RPC response schema. The restored rule reaches storage through the normal `rule-update` broadcast, so the panel and pages refresh through the existing path — the operation result only reports success/failure. Leader error codes (`revision_not_found`, `no_previous_revision`, …) map to bounded user-control errors.

Alternative: a new WebSocket request/response message pair. Rejected — it changes the shared protocol and the server for behavior `/rpc` already serves with validation and origin security. The UI gates on the extension's own leader connection even though `/rpc` might be reachable, per the recorded decision.

### 5. Side Panel app mirrors the Popup architecture

`main.tsx` is the only module touching real chrome; it builds a structural `createSidePanelChromeAdapter` (tabs query/activation/URL events, storage get/set/onChanged for `rules`, `pausedOrigins`, `cssPreviews`) and a `createUserControlClient`, injected into a presentation-only `App.tsx`. A React-free `SidePanelStateController` (generation-guarded `refresh`, `subscribe`/`getSnapshot`, `useSyncExternalStore`) owns list/tab state; connection status polls at the Popup's 1.5 s cadence. Styling: replace scaffold CSS with `@import "@heroui/styles"` + Tailwind utilities, HeroUI v3 subpath components, same accessibility patterns (`role="status"`, `role="alert"`, labeled switches).

Grouping: derive a domain label from the pattern when it parses to a single host (urlpattern/prefix/exact/glob); otherwise group by the raw pattern string (regex). Highlighting uses the shared `matchesUrl` against the resolved active-tab URL, with the Popup's `eligible | unavailable` tab-context model.

Editor: rule detail view with metadata fields, CSS textarea, debounced preview, Save/Discard, revision dropdown (stored metadata, newest first), Undo (revert without version), and a delete confirmation. If storage changes the edited rule while the editor is open, show an external-change notice and refresh the baseline; commits always apply to the latest record (controller re-reads), never restoring stale copies.

### 6. Verification and tests follow existing harnesses

- Unit: new operations in `user-control` contract/controller/dispatch/client tests; shared preview-schema and relocated revision-helper tests; content injector/startup preview-overlay tests (overlay, eligibility, cache exclusion, stale guard, removal).
- Component: `sidepanel/test/App.test.ts` with structural fakes, `createElement` + `act`, aria-label queries, no optimistic writes — the popup test pattern.
- Integration: `sidepanel/test/sidepanel-integration.test.ts` modeled on `popup-integration.test.ts` (real SyncController + UserControlController + dispatcher + client + two happy-dom content windows), with an injectable fake RPC transport for revert and a fake WebSocket leader for broadcast assertions.
- Skill: replace the "Slice 5 future work" section of `features/extension-popup-sidepanel.md` with driven procedures (create → storage/disk evidence; preview → probe without version bump; save → version/revision/history-file evidence; connected revert; offline disabled state; delete tombstone), and update `features/README.md` + `SKILL.md`.

## Risks / Trade-offs

- [Preview leaks into cache or sync] → cache receives committed rules only; sync watches only `rules`; dedicated tests assert both exclusions.
- [Orphaned preview after panel crash] → panel clears `cssPreviews` on load; `baseVersion` guard makes stale entries inert; entries are bounded (one draft per edited rule).
- [Revert races pending local uploads] → flush local changes to the leader before forwarding; on flush failure report an error and change nothing locally.
- [Extension/server revision semantics drift] → single shared helper implementation; integration test asserts an extension-committed CSS edit produces the same revision shape the server invariant expects.
- [`/rpc` reachable while our WebSocket is down (stale or foreign leader)] → revert stays gated on the extension's own connection state; the origin check already blocks web callers.
- [Editor baseline goes stale during a long edit] → external-change notice + baseline refresh; commit re-reads latest storage, matching the Popup's proven concurrency rule.
- [Plain textarea limits editing comfort for large CSS] → acceptable for this slice; a code-editor library is a deliberate non-goal and can be added later without spec changes.

## Migration Plan

1. Land shared helpers/schema first (server re-exports keep behavior identical), then user-control operations, then content overlay, then the Side Panel app, then skill updates.
2. No data migration: `cssPreviews` is an additive storage key; existing `rules`/`pausedOrigins` records are untouched.
3. Rollback: restore the previous extension build. Old code ignores `cssPreviews`; any leftover entries are inert. No server or disk-format change exists to roll back.
