# Proposal

## Why

The extension can inject locally stored CSS, but agents have no supported way to manage those rules or deliver edits to open tabs. Slice 2 adds the MCP rule server, durable storage, multi-process coordination, and bidirectional synchronization needed for an end-to-end agent-to-browser redesign workflow while preserving offline injection.

## What Changes

- Add shared synchronization, atomic CSS patching, and validated WebSocket/RPC message contracts.
- Add an MCP stdio server with rule management tools for listing, reading, creating, updating, patching, toggling, deleting, and reverting CSS rules.
- Persist rules, active stylesheets, tombstones, and up to 20 CSS revisions under a configurable data directory; detect external stylesheet edits without reacting to redundant writes.
- Coordinate concurrent MCP processes through a leader/follower localhost HTTP and WebSocket bridge with active failover and localhost origin restrictions.
- Add the extension background WebSocket client, bidirectional timestamp/tombstone synchronization, keep-alive and reconnection behavior, and immediate propagation of synchronized changes to open pages.
- Keep existing cached injection, URL matching, cascade ordering, and origin-pause behavior unchanged.

## Capabilities

### New Capabilities

- `mcp-rule-management`: Defines the MCP tools and transactional behavior used by agents to inspect and mutate style rules and their revision history.
- `rule-persistence`: Defines configurable on-disk rule storage, bounded CSS history, and safe external stylesheet edit detection.
- `rule-synchronization`: Defines deterministic timestamp/tombstone reconciliation and connected or offline extension synchronization behavior.
- `mcp-server-coordination`: Defines leader election, follower RPC forwarding, active failover, and localhost HTTP/WebSocket security for concurrent MCP processes.

### Modified Capabilities

None. Existing injection and matching requirements already cover storage-driven hot reload and active-rule selection; this change adds the systems that produce those storage updates.

## Impact

- **Shared:** New `sync.ts`, `css-patch.ts`, RPC schemas, exports, dependencies, and unit tests in `packages/shared`.
- **MCP server:** Replaces the placeholder entry point with the CLI, MCP tool server, persistence, watcher, and bridge modules; adds runtime and test dependencies in `packages/mcp-server`.
- **Extension:** Adds the MV3 background service worker and synchronization/reconnection tests; uses the existing manifest permissions and storage-driven injection pipeline.
- **External interfaces:** Introduces MCP tool contracts, localhost endpoints on `127.0.0.1:43120`, WebSocket message schemas, and the `~/.redesign-anything/` on-disk format.
