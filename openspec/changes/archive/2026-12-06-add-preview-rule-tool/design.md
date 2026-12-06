# Design

## Context

See proposal.md for motivation. The extension already applies ephemeral CSS previews: `CssPreviewEntry { css, baseVersion }` records keyed by rule ID under the `cssPreviews` key in `chrome.storage.local` (`packages/shared/src/previews.ts`), overlaid by the content-script startup (`overlayCssPreviews` in `packages/extension/src/content/startup.ts`) with a base-version staleness guard, cache exclusion, and storage-change reconciliation. Today only the Side Panel writes that key. The MCP leader cannot write extension storage directly; it reaches the extension through the leader WebSocket (`LeaderExtensionSync` broadcasts, `SyncController` handles `rule-update`). Followers reach the leader through the `/rpc` endpoint with operations enumerated in `packages/shared/src/rpc.ts`.

## Goals / Non-Goals

**Goals:**

- Give MCP agents one tool that sets or clears an ephemeral preview for an existing rule, with no version, revision, or timestamp changes.
- Deliver previews over the existing leader-to-extension WebSocket so open pages reconcile without reloads.
- Work identically from leaders and followers.

**Non-Goals:**

- No changes to the injector, the preview overlay semantics, or the startup cache: the existing `css-rule-injection` behavior is already sufficient.
- No ad-hoc previews without a stored rule (decided: existing rules only).
- No server-side persistence, history, or listing of previews.
- No new coordination semantics; follower forwarding follows the existing rule-operation path.

## Decisions

### D1: Reuse the existing preview entry contract

The tool writes the same `CssPreviewEntry { css, baseVersion }` shape the Side Panel writes, under the same `cssPreviews` key. No new data model, no new storage key, and no injector change.

Alternative considered: a parallel preview channel with its own storage key — rejected because the injector's overlay, staleness guard, cache exclusion, and change reconciliation are all bound to this entry shape; duplicating them adds risk for no benefit.

### D2: Transport is a fire-and-forget leader-to-extension message

Add one message type to the shared sync contract (for example `preview-update`) carrying `{ ruleId, entry | null }` where a null entry means clear. `LeaderExtensionSync` gains a send alongside its `rule-update` broadcast, and `SyncController` handles it by writing or removing only the `cssPreviews` entry through the existing background storage adapter. Content scripts already react to that key's changes.

The leader returns success when at least one extension client is connected and the message was sent; it returns a structured error when none is connected. Beyond that, delivery is best effort, matching `rule-update`.

Alternatives considered:

- The `BrowserBroker` request/response pattern used by `list_tabs` and `capture_screenshot` — rejected. That path exists to correlate one request with exactly one extension response. A preview needs no returned content, and ruling out the request/response correlation avoids making preview latency and failure handling depend on a round trip.
- Storing the preview server-side and letting the extension fetch it — rejected. It would create durable preview state on the server, which the specs explicitly exclude, and would add a fetch protocol for a single message.

### D3: Base version comes from the leader's authoritative store

When setting a preview, the leader records the rule's current committed version from `rules.json` as `baseVersion`. This is the version the agent saw through `get_rule` or `upsert_rule`. If the extension replica's version differs, the existing injector guard ignores the preview and pages show committed CSS — the safe outcome, since the preview was based on CSS the page may no longer have.

Alternative considered: let the extension stamp `baseVersion` from its own replica — rejected because it could apply a preview based on CSS the agent never saw.

### D4: One tool with an explicit clear action

`preview_rule` takes `{ id, css?, clear? }`. Supplying `css` sets or replaces the preview; `clear: true` removes it; exactly one of the two is required. CSS is normalized CRLF to LF with the existing shared helper, matching `patch_rule_css` and `upsert_rule`. Clearing with no active preview succeeds without changes (idempotent).

Alternatives considered: two tools (`preview_rule` plus `clear_preview`) — rejected to keep the lifecycle in one place; `css: ""` as an implicit clear — rejected as ambiguous against a validation error.

### D5: Followers forward; the tool is read-only on the leader store

Add `preview_rule` to `RULE_OPERATIONS`, the RPC dispatch, and the follower application, so a follower forwards it like every other rule operation. On the leader the operation only reads the store (rule exists, not deleted, current version) and then sends the WebSocket message; it never enters `RuleStorage.applyMutation` and never triggers `onCommitted` broadcasts of rule state. Unknown and tombstoned IDs reuse the existing `rule_not_found` and `rule_deleted` error codes; the no-extension case gets its own structured code consistent with the browser broker's missing-connection errors.

## Risks / Trade-offs

- [Socket closes after the tool reports success, so the preview never arrives] → Best-effort delivery, identical to `rule-update` broadcasts. The agent sees no visual change and can retry; the common failure mode (no extension connected at all) is an explicit structured error.
- [Extension replica is behind the leader, so the base-version guard makes the preview inert] → Accepted: the agent sees committed CSS instead of a misleading preview, and the tool response reports the base version so a mismatch is diagnosable. Handshake reconciliation converges replicas early in a session.
- [Side Panel and MCP write the same preview key concurrently] → Last writer wins per rule ID; a stale writer's entry becomes inert through the base-version guard. No cross-writer coordination is added.
- [Multiple extension clients connected] → The message is broadcast to all connected clients, matching `rule-update`; every client shows the same preview.

## Migration Plan

Additive change: one tool, one message type, one handler. No stored data changes, so rollback is reverting the code. Old extension builds ignore the unknown message type, which the validated-message contract already requires them to reject without state changes.
