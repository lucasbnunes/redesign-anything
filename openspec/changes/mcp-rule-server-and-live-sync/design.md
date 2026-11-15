# Design

## Context

See `proposal.md` — Why and the four capability deltas for observable behavior.

Slice 1 already supplies validated `StyleRule` records, URL matching, cascade ordering, and a content-script controller that treats `chrome.storage.local.rules` as authoritative. Its storage listener already reconciles open pages and refreshes startup caches. The MCP package is only an entry-point placeholder, there is no extension background entry, and Vitest currently has only shared and extension projects.

The design therefore uses extension storage as the browser-side replica and existing content-script reconciliation as the CSS fan-out mechanism. The MCP leader is the only disk writer. Runtime defaults remain Chrome MV3, Node.js, loopback port `43120`, and the existing strict TypeScript/workspace configuration.

## Goals / Non-Goals

**Goals:**

- Keep rule operations, persistence, synchronization, and process roles behind small independently testable modules.
- Make one leader authoritative for disk writes while allowing every MCP stdio process to serve its client.
- Preserve rule metadata during synchronization so replicas do not create echo revisions.
- Recover cleanly from disconnects, idle follower failover, redundant watcher events, and incomplete individual writes.
- Reuse the Slice 1 storage-to-injection path without adding React or server dependencies to content startup.

**Non-Goals:**

- Implement page inspection, screenshots, Popup controls, the floating widget, or Side Panel editing from later slices.
- Support remote servers, non-loopback browsers, multiple concurrent disk-writing leaders, or collaborative editing inside one CSS file.
- Introduce a database, cloud sync, CRDTs, or a migration from an earlier production server format; none exists in the current repository.
- Change the existing URL matching, cascade, cache, or `pausedOrigins` contracts.

## Decisions

### 1. Extend the shared package with pure codecs and reconciliation functions

Add three focused modules and export them only through `packages/shared/src/index.ts`:

- `css-patch.ts`: normalize CRLF to LF, then apply patches sequentially. Count literal matches before each replacement and abort the whole operation with the zero-based failing patch index on a count other than one. Return new text without mutating an input rule.
- `sync.ts`: compare and merge records by `updatedAt`, then `version`, then deletion state and `deletedAt`. Use a stable canonical rule encoding as the final tie-break for divergent content with otherwise identical metadata. Return winner/change sets and required transfer IDs without incrementing versions or timestamps.
- `rpc.ts`: Zod schemas for rule summaries, complete rule transfers, extension and follower connection messages, updates, ping/pong, and the HTTP RPC request/response envelope. Use discriminated unions and an explicit protocol version.

The pure functions are reusable in Node and Chrome and can receive thorough unit tests without sockets. Ad-hoc JSON casts were rejected because malformed peer data must not reach either store. Undefined-equal-timestamp behavior was rejected because divergent replicas would not reliably converge.

### 2. Separate MCP transport from a single rule-application service

Use `@modelcontextprotocol/sdk` with `StdioServerTransport`. Register the seven tools in `server.ts`, but route every handler through one application interface with two implementations:

- the leader implementation calls the local rule service directly;
- the follower implementation sends the same validated RPC envelope to `/rpc` and maps the response back to MCP content or a structured tool error.

This keeps validation, version semantics, revisions, errors, and broadcasts identical regardless of which process receives the MCP call. A separate hand-written follower tool implementation was rejected because the two paths would drift.

`upsert_rule` creates version 1 with `crypto.randomUUID()` when no ID is supplied, accepts a caller-supplied ID for a new rule, and updates an existing non-deleted ID. Defaults are `patternType: "urlpattern"` and `enabled: true`. Every mutation uses `max(Date.now(), previous.updatedAt + 1)` for that rule so rapid edits remain ordered. Only CSS-changing operations append CSS revision metadata and snapshots; toggles and other metadata changes still increment the rule version.

### 3. Use a versioned JSON index plus editable CSS and history files

Implement `storage.ts` around an in-memory `Map<string, StyleRule>` and a single-writer promise queue. `rules.json` contains a versioned envelope and complete validated rule records, including CSS and tombstones. `styles/<encoded-rule-id>.css` mirrors active CSS for direct editing. `history/<encoded-rule-id>/<version>.css` stores CSS snapshots. Encode rule IDs for filesystem use rather than interpolating untrusted path segments.

Treat `rules.json` as recovery authority and stylesheet/history files as derived editable data. For each mutation:

1. Validate and calculate the complete new record in memory.
2. Stage changed files in temporary files in their destination directories.
3. Commit required files with rename operations, writing the JSON index last; retain old contents needed for rollback.
4. Restore old files and memory if a required operation fails, then return an error without broadcasting.
5. After successful commit, notify the watcher of expected content and broadcast the already committed record.

On startup, validate the index, reconcile missing or stale derived files from it, and prune CSS history to the newest 20. Atomic temp-and-rename writes avoid exposing a partially written individual file. A transaction journal or database was rejected as unnecessary for this single-leader, small local store; startup reconciliation handles derived-file inconsistency after a hard process crash.

Use `chokidar` in `watcher.ts` for cross-platform directory watching. Debounce each active stylesheet for 200 ms, read after settling, and compare exact normalized CSS with the in-memory record. Ignore expected internal writes and identical content. Genuine differences enter the same writer queue as MCP mutations, producing one version, snapshot, index update, and broadcast. A raw unnormalized `fs.watch` callback was rejected because platform event coalescing and duplicate events are too variable.

### 4. Make bridge role an interchangeable transport around the leader service

Use Node's `node:http` and `ws` in `bridge.ts`, bound only to `127.0.0.1` with production port `43120` injected as a test option. Only `EADDRINUSE` selects follower mode; other bind failures remain fatal.

The leader owns storage, watcher, rule service, `/rpc`, extension `/ws`, and follower `/follower`. RPC uses bounded JSON request bodies and the shared envelope. The leader serializes mutations through the storage queue and broadcasts only committed records.

Every follower maintains a `/follower` socket even while idle. On unexpected close it waits random 50–200 ms jitter and retries binding. Election losers reconnect as followers; the winner loads the same data directory before resuming writes. Follower reconnect also handles a leader that is temporarily restarting rather than treating one failed election as permanent.

Check Origin before HTTP endpoint work or WebSocket upgrade. Reject `http:`, `https:`, `null`, unknown schemes, and malformed origins with 403. Accept `chrome-extension:` and absent Origin for local Node clients. This exactly follows the local trust boundary; it is not general authentication. Express and a separate RPC framework were rejected because the three local endpoints need only a small HTTP surface.

### 5. Use application-level WebSocket messages for extension synchronization

The extension uses native browser WebSocket; Node uses `ws` for server and follower clients. Send JSON ping/pong messages every 20 seconds rather than relying on protocol ping frames, which browser JavaScript cannot answer directly.

On `/ws` connection, each peer validates its records and exchanges summaries. Peers request missing winner IDs and apply complete winning records. The extension writes accepted state to `chrome.storage.local.rules`; the leader feeds accepted extension winners through its durable writer queue. Both retain tombstones.

For live server updates, the background worker writes extension storage once. Slice 1's `chrome.storage.onChanged` listener then reconciles every open matching page, removes disabled/deleted CSS, and refreshes caches without a second DOM-update protocol. Background `webNavigation` events wake reconnection but do not replace document-start injection.

For local extension changes, compare storage change records with the last known replica and last server-applied write. Send only genuine different winners to the leader, preserving source metadata. Suppress self-generated echoes. Optimistic concurrent multi-file edits were rejected because the leader queue gives a simpler deterministic commit order.

### 6. Keep MV3 lifecycle logic in an injectable background controller

Add `src/background/index.ts` as the manifest service-worker entry and separate testable modules for the WebSocket client, reconnect scheduler, storage adapter, and sync controller.

The scheduler uses exponential backoff while awake, a one-minute `chrome.alarms` retry, and immediate attempts after `tabs.onActivated`, `tabs.onUpdated`, `webNavigation.onCommitted`, Popup/Side Panel runtime messages, and startup. Reset backoff after a successful handshake. The socket and timers remain inactive while offline except for scheduled retry triggers.

Inject structural Chrome and WebSocket interfaces into the controller so unit tests can use fake timers, in-memory storage, and scripted socket sequences. CRXJS/Vite builds the worker; no content-script dependency on `ws` or Node modules is introduced.

### 7. Add focused unit and real-I/O integration coverage

Add an `mcp-server` Vitest project in the root config and package test scripts. Shared tests cover patch atomicity, CRLF handling, schema rejection, all merge orderings, tombstones, and equal-timestamp divergence.

MCP tests use temporary directories, real HTTP/WebSocket sockets on injected ephemeral ports, an MCP client where practical, and fake timers only around watcher debounce/failover tests. Cover restart persistence, history rotation, failed-write rollback, external edits/self-write suppression, leader/follower forwarding, idle failover, and Origin rejection.

Extension tests cover handshake transfer directions, storage application, echo suppression, offline preservation, ping/pong, backoff/alarm resets, and wake triggers. Existing content tests remain unchanged and validate the ultimate storage-driven hot reload.

## Risks / Trade-offs

- **Wall-clock skew can select an unintended winner** → Version and deletion tie-breaks make convergence deterministic, but no distributed timestamp scheme can infer user intent; later UI edits should use the same monotonic mutation helper.
- **A hard crash can interrupt a multi-file commit** → The index is committed last and reconciled as recovery authority; individual writes are atomic and normal failures roll back derived files. This is not a database-grade multi-file transaction.
- **A fixed port can be occupied by an unrelated process** → Treat only a compatible local bridge as a leader; surface an explicit connection error instead of forwarding sensitive operations to an unknown service. Port configuration remains an internal test facility in this slice.
- **Watcher events can arrive in bursts or duplicate internal writes** → Per-file debounce, expected-write tracking, content comparison, and the single-writer queue collapse them into at most one genuine revision.
- **MV3 can suspend despite reconnect work** → Combine open-socket application ping/pong with alarms and browser-event wake triggers; offline storage remains functional if all retries are asleep.
- **Any Chrome extension origin is within the stated trust boundary** → Loopback binding and web-origin rejection block webpage attacks, but not another installed extension. Adding per-install authentication would be a separate security contract change.
- **Storing full CSS in both JSON and editable files duplicates data** → The index provides reliable tombstones and recovery while explicit mirror reconciliation keeps the editable representation consistent.

## Migration Plan

1. Add the server and background capabilities additively; leave existing stored `rules` and `pausedOrigins` keys unchanged.
2. On first server start, create the selected data directory and version-1 index. On first extension connection, merge existing extension records into the server rather than overwriting them.
3. Reload the unpacked extension so Chrome installs the new background worker, then start the MCP server and verify handshake and a patch/delete/reconnect cycle.
4. To roll back, stop MCP processes and restore the previous extension build. The last synchronized `chrome.storage.local.rules` remains usable by Slice 1 offline injection. Files in the new data directory are additive and need no deletion for rollback.
