# Proposal

## Why

MCP agents can manage rules and inject CSS, but cannot inspect the resulting live DOM, read computed styles, or see the rendered page. Slice 3 adds the browser feedback needed to diagnose a redesign and compare rendered states without relying on a separate browser automation setup.

## What Changes

- Add shared, validated RPC contracts for browser tabs, DOM inspection, computed styles and geometry, and screenshot requests and responses.
- Expose `list_tabs`, `inspect_dom`, `get_computed_styles`, and `capture_screenshot` as MCP tools, including forwarding through the leader when a call starts in a follower process.
- Add extension-side tab discovery and deterministic target-tab selection, with useful failures when the extension, target tab, or requested content is unavailable.
- Add content-script inspection that returns a pruned DOM representation and computed styles, inline styles, and bounding rectangles for at most 10 matching elements.
- Add serialized screenshot capture with at least 550 ms between captures, temporary target-tab activation, floating-widget hiding, optional redesign suppression, a double-`requestAnimationFrame` paint barrier, and restoration of temporary browser and page state.
- Extend the verification skill and its fixtures, helpers, payloads, and evidence procedure to exercise tab inspection, DOM and style reads, normal and before-redesign screenshots, background-tab restoration, and cleanup of temporary capture state.

## Capabilities

### New Capabilities
- `browser-page-inspection`: Discovery of browser tabs and MCP-driven inspection of live page structure, styles, and geometry.
- `browser-screenshot-capture`: Quota-safe rendered-page capture with temporary page-state controls, deterministic activation, and complete restoration.

### Modified Capabilities
- `mcp-server-coordination`: Extend leader/follower RPC forwarding beyond rule operations so browser inspection and screenshot calls use the leader's extension connection and remain available after failover.

## Impact

The change affects shared RPC schemas and exports, MCP tool registration and leader/follower application routing, the extension background service worker, content-script messaging and inspection modules, and the `verify-redesign-anything` skill. It adds browser RPC traffic but does not change persisted rule formats or existing CSS matching, synchronization, or rule-management behavior.
