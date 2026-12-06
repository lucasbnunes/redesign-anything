# rule-synchronization Specification

## Purpose

Reconciles rules between the MCP leader and Chrome extension, preserves deletions and offline availability, and delivers committed CSS changes to open pages without reloads.

## Requirements

### Requirement: Rule synchronization messages are validated
The extension and server SHALL use versioned, validated WebSocket messages for handshake summaries, complete rule transfers, committed updates, preview updates, and connection health; invalid messages SHALL NOT modify rule state.

#### Scenario: Malformed update arrives
- **WHEN** a connected peer receives a message with an unknown message type or invalid rule payload
- **THEN** it rejects the message, reports or records the protocol error, and does not write the invalid data to its rule store

#### Scenario: Extension connects
- **WHEN** the background client establishes `/ws` to the leader
- **THEN** both peers can exchange synchronized rules using the shared message contract

#### Scenario: Malformed preview update arrives
- **WHEN** the background client receives a preview update whose entry does not match the preview message contract
- **THEN** it rejects the message, records the protocol error, and does not change preview or rule storage

### Requirement: Preview updates travel over the sync connection
The leader SHALL deliver accepted preview set and clear requests to connected extension clients as validated WebSocket messages, and the background client SHALL apply each accepted message by writing or removing only the preview storage entry, so matching open pages reconcile without a reload.

#### Scenario: Preview set while a page is open
- **WHEN** the leader sends a preview set message for a rule that matches an open page
- **THEN** that page shows the preview CSS in the rule's cascade position without a reload, and the stored rule record is unchanged

#### Scenario: Preview cleared while a page is open
- **WHEN** the leader sends a preview clear message for a rule whose preview is active
- **THEN** the open page returns to the committed CSS without a reload and the stored rule record is unchanged

### Requirement: Preview updates never persist or reconcile
The leader SHALL NOT persist preview content or include it in handshake summaries, and the background client SHALL NOT upload preview storage entries to the leader as rule changes.

#### Scenario: Reconnection applies committed CSS only
- **WHEN** the extension reconnects while a preview is active on an open page
- **THEN** handshake reconciliation transfers committed rules only and the preview never becomes durable server state

#### Scenario: Preview storage change does not upload
- **WHEN** extension preview storage changes while the extension is connected
- **THEN** the background client does not treat the change as a rule update and uploads nothing to the leader

### Requirement: Handshake reconciles both replicas
On connection, the extension and leader SHALL exchange summaries containing `id`, `updatedAt`, `deletedAt`, and `version` for every locally known rule, then transfer the records needed to make both replicas current.

#### Scenario: One peer has a new rule
- **WHEN** a handshake summary identifies a rule absent from the other peer
- **THEN** the peer with the record transfers its complete validated rule and the other stores it

#### Scenario: Each peer has different newer rules
- **WHEN** the extension has a newer version of one rule and the server has a newer version of another
- **THEN** reconciliation transfers each winning record in the appropriate direction during the same connection

### Requirement: Newer timestamps win conflicts
For records with the same rule ID, synchronization SHALL select the record with the higher `updatedAt`; equal-timestamp divergence SHALL use deterministic version and deletion tie-breaking so repeated reconciliation converges.

#### Scenario: Server edit is newer
- **WHEN** the server and extension hold different records for one ID and the server `updatedAt` is higher
- **THEN** the server record replaces the extension copy without changing its source version or timestamps

#### Scenario: Extension edit is newer
- **WHEN** the extension record has the higher `updatedAt`
- **THEN** the leader persists that record and its CSS instead of overwriting it with its older copy

#### Scenario: Timestamps are equal
- **WHEN** two records for one ID have equal `updatedAt` but different versions or deletion states
- **THEN** the higher version wins, and a tombstone wins when versions are also equal

### Requirement: Tombstones prevent stale resurrection
Synchronization SHALL retain and reconcile deletion tombstones so an older active copy cannot recreate a deleted rule on reconnection.

#### Scenario: Offline replica has an older active rule
- **WHEN** one replica reconnects with an active rule older than the other replica's tombstone for that ID
- **THEN** deletion wins and active CSS is removed from the stale replica

#### Scenario: Rule is absent but tombstone exists
- **WHEN** a replica has no record for an ID and receives a newer tombstone
- **THEN** it retains the tombstone for future reconciliation without making the rule visible or eligible for injection

### Requirement: Committed changes hot-reload matching pages
The background client SHALL write accepted server changes to extension storage and notify affected open pages so their injector immediately adds, updates, removes, or reorders CSS according to current URL and pause state.

#### Scenario: Agent patches matching CSS
- **WHEN** the leader commits and broadcasts a CSS patch for a rule matching an open page
- **THEN** that page uses the new CSS without a page reload

#### Scenario: Agent deletes or disables a rule
- **WHEN** a committed deletion tombstone or disable update reaches the extension
- **THEN** that rule's styles are removed from all open pages where they were applied

#### Scenario: Server is offline
- **WHEN** no leader WebSocket is connected
- **THEN** the extension continues cached and storage-driven injection from its last synchronized rules without losing or disabling them

### Requirement: Extension changes propagate to the leader
While connected, the background client SHALL detect genuine local rule changes in extension storage and send them to the leader for durable persistence instead of requiring an MCP-originated edit.

#### Scenario: Local replica changes while connected
- **WHEN** extension storage gains a validated rule with newer modification metadata
- **THEN** the background client synchronizes it to the leader and the leader commits it without creating an additional version

#### Scenario: Synchronized write echoes locally
- **WHEN** a storage change was caused by applying a server update
- **THEN** the client suppresses redundant echo synchronization and does not increment the rule version or create a revision

### Requirement: Connected sessions remain active
While connected, the extension and leader SHALL exchange a lightweight ping/pong every 20 seconds to keep the MV3 background worker active during an agent session and detect stale connections.

#### Scenario: Connection remains idle
- **WHEN** no rule or RPC traffic occurs for 20 seconds
- **THEN** the peers exchange keep-alive traffic and maintain the session

### Requirement: Disconnection triggers bounded retry and wake-up
After disconnection, the extension SHALL retry with exponential backoff while awake, maintain a one-minute alarm retry, and attempt immediate reconnection on tab activation, tab updates, and Popup or Side Panel opens.

#### Scenario: Server becomes unavailable
- **WHEN** the WebSocket disconnects
- **THEN** later retry attempts are delayed exponentially while the worker remains awake and the one-minute alarm remains available after worker suspension

#### Scenario: User interacts while offline
- **WHEN** a tab is activated or updated, or the Popup or Side Panel opens while disconnected
- **THEN** the extension wakes or schedules an immediate connection attempt without waiting for the next backoff or alarm interval

#### Scenario: Server returns with divergent state
- **WHEN** reconnection succeeds after either replica changed offline
- **THEN** the peers perform handshake reconciliation before normal live updates continue
