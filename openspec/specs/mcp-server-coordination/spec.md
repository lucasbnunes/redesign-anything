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
A process that cannot bind the occupied bridge SHALL operate as a follower and forward its MCP rule tool invocations to the leader's `/rpc` endpoint instead of independently writing rule state.

#### Scenario: Second process handles a tool call
- **WHEN** a follower receives an MCP rule management request
- **THEN** it forwards the operation to the current leader and returns the leader's result or error to its MCP client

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
