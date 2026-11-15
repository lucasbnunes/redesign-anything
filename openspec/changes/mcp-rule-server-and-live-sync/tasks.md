# Tasks

## 1. Workspace and test infrastructure

- [x] 1.1 Add `@redesign-anything/shared`, MCP SDK, `ws`, `chokidar`, and required type dependencies plus server CLI/package entries to the workspace manifests; run `npm install` and verify the lockfile and workspace dependency tree update successfully.
- [x] 1.2 Add the Node `mcp-server` Vitest project and package test script; create and run a trivial discovery smoke test with `npm test --workspace @redesign-anything/mcp-server`, then remove the smoke test after discovery is confirmed.

## 2. Shared rule operations and protocols

- [x] 2.1 Implement and export the atomic CSS patcher in `packages/shared/src/css-patch.ts`; add and pass unit tests for sequential replacements, literal special characters, CRLF normalization, empty patches, and all-or-nothing rejection with the failing index for zero and multiple matches.
- [x] 2.2 Implement and export summary creation, conflict comparison, and bidirectional reconciliation in `sync.ts`; pass unit tests for missing records, both timestamp directions, equal-time version/deletion/canonical ties, tombstone retention, and metadata preservation.
- [x] 2.3 Implement and export versioned WebSocket and HTTP RPC schemas in `rpc.ts`; pass schema tests for every message variant and rejection of malformed messages, invalid rules, unknown operations, and incompatible protocol versions. Run `npm test --workspace @redesign-anything/shared` and `npm run typecheck --workspace @redesign-anything/shared` after this group.

## 3. Durable storage, history, watcher, and CLI

- [x] 3.1 Implement `storage.ts` with the versioned JSON index, encoded per-rule file paths, single-writer queue, staged atomic writes, rollback, and startup recovery; pass temporary-directory tests for restart persistence, tombstones, derived-file repair, malformed records, and injected write failures without broadcast or partial committed state.
- [x] 3.2 Implement CSS revision snapshot creation, lookup, and newest-20 pruning in the storage/rule service; pass tests proving create/update/patch/revert snapshots and metadata remain aligned after more than 20 CSS revisions.
- [x] 3.3 Implement `watcher.ts` with per-file 200 ms debounce, expected-write suppression, exact content comparison, and queued external-edit mutations; pass real-filesystem tests for a genuine external edit, duplicate/identical events, internal writes, deletion, and no duplicate version or broadcast.
- [x] 3.4 Implement `index.ts` argument/environment resolution and executable startup with default, environment, and CLI-selected data directories; pass CLI tests for precedence and startup failures, then verify the built package starts against a temporary `--data-dir` and creates the expected storage layout.

## 4. Rule application service and MCP tools

- [ ] 4.1 Implement the shared leader-side rule application service for list/get/upsert/toggle/delete with generated IDs, monotonic versions/timestamps, URL filtering, disabled filtering, idempotent deletion, and tombstone protection; pass service tests for every success and error scenario.
- [ ] 4.2 Add patch and revert application operations with normalized atomic patching, explicit or previous-version restoration, new revision creation, and unchanged-state errors; pass tests for ambiguous patches, missing IDs/revisions, previous-version selection, and hot-update emission only after commit.
- [ ] 4.3 Implement `server.ts` and stdio tool registration around the leader/follower application interface; use MCP client integration tests to verify all seven tool schemas and results, structured validation errors, and equivalent leader/follower responses. Run `npm test --workspace @redesign-anything/mcp-server` and `npm run typecheck --workspace @redesign-anything/mcp-server` after this group.

## 5. Local bridge, failover, and server synchronization

- [ ] 5.1 Implement the loopback HTTP/WebSocket bridge in `bridge.ts` with leader election, `/rpc`, `/ws`, `/follower`, bounded RPC bodies, endpoint validation, and Origin enforcement; pass integration tests for loopback binding, HTTP(S) 403 responses, extension/no-Origin acceptance, unknown paths, malformed RPC, and non-`EADDRINUSE` failures.
- [ ] 5.2 Implement follower RPC forwarding, persistent follower sockets, reconnect attempts, and jittered active failover; pass multi-process or multi-instance socket tests proving an idle follower survives leader loss, exactly one replacement loads storage/watching, election losers reconnect, and no follower writes disk independently.
- [ ] 5.3 Implement leader-side WebSocket handshake, summary/transfer negotiation, complete record validation, durable acceptance of extension winners, and committed update broadcasts; pass two-replica tests for changes in both directions, tombstones, equal-time divergence, malformed updates, and no version inflation during synchronization.
- [ ] 5.4 Add application-level 20-second ping/pong and stale-socket cleanup to the bridge; pass fake-timer tests for idle keep-alive and disconnect behavior, followed by the MCP integration test suite to check watcher, RPC, and failover interactions.

## 6. Extension background synchronization and lifecycle

- [x] 6.1 Add the MV3 background manifest entry and injectable storage, WebSocket, and sync-controller modules; verify the extension build emits the worker and unit tests load the controller with structural Chrome/WebSocket fakes without importing Node or React code.
- [x] 6.2 Implement background handshake and merge application against `chrome.storage.local.rules`; pass tests for server/new extension records in both directions, tombstone retention, offline preservation, exact metadata ties, malformed records, and preserving `pausedOrigins`.
- [x] 6.3 Implement committed server-update storage writes and genuine local-change upload with self-write/echo suppression; pass an integration test through the existing content startup storage listener proving CSS create, patch, disable, and delete changes converge on a matching fake page without reload or duplicate revisions.
- [x] 6.4 Implement 20-second client keep-alive, exponential reconnect backoff, one-minute alarms, and startup/tab/navigation/Popup/Side Panel wake triggers; pass fake-timer tests for disconnects, immediate triggers, successful-handshake reset, and repeated offline/online reconciliation. Run `npm test --workspace @redesign-anything/extension` and `npm run typecheck --workspace @redesign-anything/extension` after this group.

## 7. End-to-end verification

- [ ] 7.1 Run `npm run check`, `npm run typecheck`, `npm test`, and `npm run build` from the repository root; confirm all shared, MCP server, and extension tests pass, no existing Slice 1 tests regress, and the extension release build still contains document-start injection plus the new background worker.
- [ ] 7.2 Perform the documented temporary-data-dir Chrome/MCP smoke test: connect an MCP client and unpacked extension, create and patch matching CSS, check immediate page changes, exercise toggle/revert/delete and external CSS editing, stop/restart the leader with an idle follower, and verify offline styling plus reconciled state after reconnect without duplicate revisions.
