# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
