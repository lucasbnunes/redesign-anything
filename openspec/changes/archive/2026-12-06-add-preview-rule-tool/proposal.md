# Proposal

## Why

MCP agents have no tool to see how candidate CSS looks on a live page without committing it. To see a result, they call `upsert_rule`, which advances the rule version and records a CSS revision on every attempt. Iteration therefore pollutes the bounded revision history (20 entries), pushes unvetted CSS into committed storage and synchronization, and makes later `revert_rule` calls the only way back.

The extension already has an ephemeral preview mechanism for the Side Panel CSS editor: preview entries in `chrome.storage.local` overlay a rule's committed CSS on matching open pages, with a base-version guard and no effect on stored rules, revisions, or synchronization. Only the MCP path to this mechanism is missing.

## What Changes

- Add a `preview_rule` MCP tool over stdio. Given an existing rule ID and CSS, it sets an ephemeral preview that matching open pages apply in place of the committed CSS. A clear action removes the preview and restores the committed CSS. The stored rule, its version, and its revision history do not change.
- The preview records the rule's current committed version as its base version, so the existing injector guard ignores stale previews after the rule is updated.
- The leader delivers preview set/clear requests to connected extension clients as a new validated WebSocket message; the extension background writes or removes the `cssPreviews` storage entry. The leader does not persist preview content, and previews do not enter handshake reconciliation or extension-to-leader uploads.
- Followers forward `preview_rule` to the leader's `/rpc` endpoint like every other rule operation.
- The tool returns a structured error when the rule is unknown or deleted, or when no extension client is connected to show the preview.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `mcp-rule-management`: The stdio tool list gains `preview_rule`, and a new requirement defines preview set/clear semantics: validated inputs, base-version recording, no version or revision changes, and structured errors for unknown rules and missing extension connections.
- `rule-synchronization`: The validated WebSocket message contract gains a leader-to-extension preview update, with transport semantics that keep previews ephemeral: the leader does not persist them, the background writes or removes only the `cssPreviews` entry, and preview content never enters handshake summaries or extension-to-leader synchronization.

## Impact

- `packages/shared/src/rpc.ts`: new `preview_rule` RPC operation and leader-to-extension preview message schema.
- `packages/mcp-server/src/server.ts`, `packages/mcp-server/src/application.ts`, `packages/mcp-server/src/service.ts`: tool registration, param schema, dispatch, follower forwarding, and preview delivery to extension clients.
- `packages/mcp-server/src/extension-sync.ts`: preview message send alongside `rule-update` broadcasts.
- `packages/extension/src/background/sync-controller.ts`: handle the preview message and write or remove the `cssPreviews` entry.
- Tests: `packages/mcp-server/test/server.test.ts` (tool list and result contract), `packages/shared/test/rpc.test.ts` (operation and message validation), `packages/extension/src/background/sync-controller.test.ts` (message handling and preview-key isolation), plus service and forwarding tests.
- No change to the injector (`packages/extension/src/content/`): the existing preview overlay, staleness guard, and cache exclusion already meet the `css-rule-injection` requirements.
