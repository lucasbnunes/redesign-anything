# Spec Delta

## MODIFIED Requirements

### Requirement: Followers forward rule operations
A process that cannot bind the occupied bridge SHALL operate as a follower and forward its supported MCP tool invocations, including rule management, browser inspection, and screenshot operations, to the leader's `/rpc` endpoint instead of handling them independently.

#### Scenario: Second process handles a tool call
- **WHEN** a follower receives an MCP rule management request
- **THEN** it forwards the operation to the current leader and returns the leader's result or error to its MCP client

#### Scenario: Second process handles a browser tool call
- **WHEN** a follower receives an MCP page inspection or screenshot request
- **THEN** it forwards the operation and returns the leader's page result, image content, or structured browser error without opening an independent extension connection

#### Scenario: Follower remains connected
- **WHEN** a follower has no active MCP tool invocation
- **THEN** it maintains its active `/follower` WebSocket so it can detect leader loss while idle

## ADDED Requirements

### Requirement: Browser operations use one unambiguous leader extension connection
The leader SHALL route browser inspection and screenshot requests through exactly one connected extension and return only the response correlated to each request.

#### Scenario: Concurrent browser calls receive correct responses
- **WHEN** more than one browser operation is in flight through the shared leader
- **THEN** each MCP caller receives the result for its own target and operation

#### Scenario: More than one extension is connected
- **WHEN** a browser operation starts while the leader has multiple connected extension peers
- **THEN** the leader rejects the call with a structured ambiguous-extension error without selecting a peer by connection order

#### Scenario: Browser response is invalid
- **WHEN** the extension returns a malformed or mismatched browser response
- **THEN** the leader fails that operation with a structured protocol error rather than returning unvalidated data

#### Scenario: A replacement leader handles browser calls
- **WHEN** failover elects a replacement leader and exactly one extension has reconnected
- **THEN** subsequent inspection and screenshot calls can use the replacement leader's browser connection without requiring a new MCP client session mechanism

### Requirement: Oversized browser results fail without dropping the bridge
The leader SHALL enforce a bounded browser-response payload budget and reject an oversized result with a structured error while keeping the shared bridge usable.

#### Scenario: Screenshot exceeds the response budget
- **WHEN** a captured image cannot fit within the configured browser-response payload limit
- **THEN** that call fails with a result-size error and subsequent rule and browser operations can still use the connection
