# Proposal

## Why

Rules already synchronize and hot-reload in the browser, but users cannot quickly pause a redesign or inspect and control matching rules without an MCP agent. Slice 4 adds the in-page quick toggle and toolbar Popup needed for direct, local control while preserving the existing offline and synchronization behavior.

## What Changes

- Add a lazily loaded floating toggle on HTTP(S) pages with matching enabled rules, rendered in an isolated Shadow Root so host-page and redesign CSS cannot affect the control.
- Support single-click origin pause and resume through `pausedOrigins`, dragging between screen corners, collapse to a minimal pill, same-document route updates, and automatic hiding and restoration during screenshot capture.
- Replace the scaffold Popup with MCP connection status, a manual reconnect control, a per-origin master toggle, and enable/disable switches for every non-deleted rule matching the active tab.
- Add an **Open in Side Panel** action for the active tab and clear unavailable or empty states when no eligible tab or matching rules exist.
- Route rule toggles through the existing extension storage and synchronization path so changes apply immediately, remain available offline, and propagate to the MCP leader without adding CSS revisions.
- Add component and integration tests and extend the real-browser verification workflow for the floating toggle, Popup controls, offline behavior, synchronization, and screenshot cleanup.

## Capabilities

### New Capabilities
- `in-page-redesign-controls`: Lazy, isolated in-page controls for origin pause/resume, browser-safe placement, route-aware visibility, and screenshot suppression.
- `extension-popup-controls`: Active-tab connection, origin, and matching-rule controls with manual reconnection and side-panel access.

### Modified Capabilities

None. Existing CSS injection, synchronization, and screenshot requirements already define the storage updates and capture-hook behavior these interfaces use.

## Impact

The change affects `packages/extension/src/content`, the Popup under `packages/extension/src/popup`, background status and browser-action adapters, and associated extension tests. It also affects `.agents/skills/verify-redesign-anything` fixtures, helpers, and feature procedures. React 19 and HeroUI are already installed; no new runtime dependency, MCP tool, persisted rule format, or protocol-version change is required. The content-script startup path must remain free of top-level React imports.
