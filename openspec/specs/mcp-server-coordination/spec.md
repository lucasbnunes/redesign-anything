# mcp-server-coordination Specification

## Purpose

Allows independent MCP client sessions to share one durable rule store and browser connection without port conflicts, divergent writes, or unsafe web-origin access.

## Requirements

### Requirement: One process leads the local bridge
Each MCP process SHALL attempt to bind the loopback-only bridge at `127.0.0.1:43120`; the process that succeeds SHALL own persistence, file watching, extension WebSockets, follower WebSockets, and local RPC.

#### Scenario: First process starts
- **WHEN** no process owns the configured loopback port and an MCP process starts
- **THEN** that process becomes leader and serves `/ws`, `/follower`, and `/rpc`

#### Scenario: Bridge is reachable only locally
- **WHEN** the leader starts its HTTP and WebSocket listeners
- **THEN** they bind to `127.0.0.1` rather than a non-loopback network interface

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

### Requirement: Leader changes broadcast one shared state
The leader SHALL serialize rule mutations and broadcast committed state changes to connected extension clients and followers without requiring each follower to reload disk state.

#### Scenario: Follower request changes a rule
- **WHEN** the leader commits a rule operation forwarded by a follower
- **THEN** all connected extension clients receive the same committed update and other sessions observe the new state on subsequent operations

### Requirement: Followers actively replace a lost leader
When its follower WebSocket closes because the leader exits, each follower SHALL wait a random 50–200 millisecond jitter and attempt to bind the bridge; exactly one SHALL become the replacement leader.

#### Scenario: Leader exits while followers are idle
- **WHEN** the leader process terminates and follower WebSockets close
- **THEN** followers attempt election after jitter and one reloads the shared store, starts watching files, and serves the bridge without requiring a new MCP session

#### Scenario: Follower loses an election
- **WHEN** another process binds the bridge first during failover
- **THEN** the unsuccessful process remains or returns to follower mode and reconnects to the replacement leader

### Requirement: Browser web origins cannot access the local bridge
Every HTTP and WebSocket request SHALL be rejected with `403 Forbidden` when its `Origin` header uses an `http://` or `https://` origin; only Chrome extension origins and local requests without a browser Origin are accepted.

#### Scenario: Malicious webpage sends a request
- **WHEN** a webpage causes a request to `/rpc`, `/ws`, or `/follower` with an HTTP or HTTPS Origin
- **THEN** the bridge rejects it with status 403 before executing an operation or upgrading the connection

#### Scenario: Extension connects
- **WHEN** a request carries a valid `chrome-extension://` Origin
- **THEN** the bridge applies the requested endpoint behavior rather than rejecting it for its Origin

#### Scenario: Local follower connects
- **WHEN** a local Node.js follower request has no Origin header
- **THEN** the bridge accepts it for endpoint processing

### Requirement: Unknown endpoints and malformed RPC fail safely
The bridge SHALL reject unsupported paths, invalid RPC payloads, and unknown operations without changing rules or exposing the listener as a general-purpose web service.

#### Scenario: Unknown HTTP path
- **WHEN** an allowed local client requests an unsupported path
- **THEN** the server returns an HTTP error and performs no rule mutation

#### Scenario: Invalid follower RPC
- **WHEN** `/rpc` receives malformed input or an unsupported tool name
- **THEN** the leader returns a structured error and leaves persisted and connected state unchanged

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
