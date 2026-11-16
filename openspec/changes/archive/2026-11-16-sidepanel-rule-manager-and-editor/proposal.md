# Proposal

## Why

Rules can only be created, edited, or rolled back through an MCP agent today; the Side Panel still renders the CRXJS scaffold, so users have no direct way to manage redesigns without an agent session. Slice 5 delivers the full Side Panel rule manager, live CSS editor, and revision rollback defined in PLAN.md §8.3, completing the last planned user-facing surface.

## What Changes

- Replace the Side Panel scaffold with a real rule manager: all non-deleted rules grouped by domain/pattern, active-tab matching rules highlighted, and the list refreshing while the panel stays open as storage or the active tab changes.
- Add create, edit, enable/disable, and delete controls. Enable/disable reuses the existing `set_rule_enabled` operation; create/edit/delete become new validated user-control operations that write `chrome.storage.local.rules` with advancing version/timestamp metadata (delete writes a tombstone), so changes hot-reload open pages immediately, work offline, and synchronize to a connected or later leader through the existing sync path.
- Add a live CSS editor with instant active-tab preview and explicit Save. Typing publishes an ephemeral preview (new `cssPreviews` storage entry) that the content injector overlays onto the targeted eligible rule; previews never enter the zero-FOUC cache, never synchronize, and are discarded on Save, discard, or when the underlying rule changes. Save commits one rule version and one CSS revision.
- Add a Revision History dropdown (up to 20 entries from stored revision metadata) and an Undo button. Rollback is connected-only: the background forwards the request to the leader's existing validated `/rpc` `revert_rule` operation, which restores the snapshot as a new version and broadcasts it back. While offline, history metadata remains visible but revert/undo is disabled with an explicit connect-to-server message.
- Restyle the Side Panel with the established HeroUI v3 + Tailwind approach used by the Popup (`@import "@heroui/styles"`), replacing the scaffold CSS.
- Extend the `verify-redesign-anything` skill: replace the "Slice 5 future work" section with real Side Panel management, editor-preview, and rollback procedures and evidence.

## Capabilities

### New Capabilities

- `sidepanel-rule-management`: the Side Panel user surface — grouped rule list with active-tab highlighting, create/edit/enable/disable/delete controls with offline-first synchronizable mutations, live CSS editor with ephemeral preview and explicit Save, and connected-only revision history rollback.

### Modified Capabilities

- `css-rule-injection`: the injector gains an ephemeral preview overlay — while a preview exists for an eligible matching rule, its CSS replaces the committed CSS in the injected style element; previews are excluded from the startup cache and from synchronization, and committed storage rules remain authoritative.

## Impact

- `packages/extension`: `src/sidepanel/*` (new app, adapter, state controller, editor, styles), `src/user-control/*` (new operations in contract, controller, dispatcher, client; sender rules unchanged for extension pages), `src/content/*` (preview overlay in reconciliation and storage-change handling), `src/background/*` (revert forwarding to the leader `/rpc`, connection-gated).
- `packages/shared`: schema for the ephemeral preview entry; no RPC protocol or sync-message changes.
- `packages/mcp-server`: no changes — revert reuses the existing `/rpc` `revert_rule` operation, already origin-gated for `chrome-extension://` callers.
- Popup, floating control, manifest permissions: unchanged (all required permissions already declared).
- Tests: new sidepanel unit/integration tests following the popup harness pattern (`.test.ts`, structural Chrome fakes, happy-dom); user-control and content-injector test extensions.
- `.agents/skills/verify-redesign-anything`: `features/extension-popup-sidepanel.md`, `features/README.md`, `SKILL.md` updated with Slice 5 procedures.
