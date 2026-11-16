# extension-popup-controls Specification

## Purpose

Gives users a toolbar interface for viewing server connectivity and controlling redesigns for the active tab, including offline operation and direct access to the full Side Panel.

## Requirements

### Requirement: Popup reports live MCP connectivity
The Popup SHALL display `Connected` while the extension has an open leader WebSocket and `Offline — Local Mode` otherwise, updating the status while the Popup remains open.

#### Scenario: Leader is connected
- **WHEN** the Popup opens or the leader connection becomes available
- **THEN** its status badge displays `Connected`

#### Scenario: Leader disconnects while Popup is open
- **WHEN** the open leader WebSocket closes or cannot be established
- **THEN** the status changes to `Offline — Local Mode` and local rule controls remain available

### Requirement: User can request immediate reconnection
The Popup SHALL provide a manual reconnect action that asks the background connection controller to retry immediately without creating a second active connection or disabling local controls.

#### Scenario: User reconnects while offline
- **WHEN** the user activates Reconnect in offline mode
- **THEN** pending backoff is superseded by an immediate connection attempt and the displayed status follows the attempt's outcome

#### Scenario: User reconnects while already connected
- **WHEN** a reconnect request arrives while a connection is active
- **THEN** the existing connection remains authoritative and no duplicate socket is opened

### Requirement: Popup shows rules for the active tab
The Popup SHALL resolve the active tab in the last-focused normal browser window and list every non-deleted rule matching that tab's URL, including disabled rules and matches on a paused origin.

#### Scenario: Matching enabled and disabled rules exist
- **WHEN** stored rules match the active tab URL with different enabled states
- **THEN** each matching non-deleted rule appears once with its name, pattern, and current enabled state

#### Scenario: Origin is paused
- **WHEN** the active tab origin is paused and non-deleted rules match its URL
- **THEN** those rules remain listed so their enabled settings can be inspected and changed

### Requirement: Popup controls the active origin pause
The Popup SHALL provide a master toggle that adds or removes only the active tab's exact HTTP(S) origin in `pausedOrigins`, without mutating individual rule settings or requiring a server connection.

#### Scenario: Master toggle pauses the active origin
- **WHEN** the user pauses the active tab's unpaused HTTP(S) origin
- **THEN** that origin is stored once in `pausedOrigins`, matching tabs stop applying redesign CSS, and all rule enabled values remain unchanged

#### Scenario: Master toggle resumes the active origin
- **WHEN** the user resumes the active tab's paused origin while offline
- **THEN** that origin is removed without changing other origins and eligible redesign CSS returns without a reload

### Requirement: Rule switches create synchronizable enabled changes
The Popup SHALL update only the selected rule's `enabled` value and synchronization metadata, preserving its remaining fields and CSS revision history so open pages update immediately and a connected or later leader receives the change.

#### Scenario: User disables a matching rule
- **WHEN** the user switches an enabled rule off
- **THEN** its CSS is removed from affected open pages, its version and update timestamp advance, and no CSS revision is added

#### Scenario: User enables a rule while offline
- **WHEN** the user switches a disabled matching rule on with no leader connection
- **THEN** the validated local change takes effect immediately and remains available for synchronization on reconnection

#### Scenario: Stored rules change during an editing session
- **WHEN** another extension or server update reaches storage before a Popup action commits
- **THEN** the Popup action applies to the latest selected rule record and does not restore stale copies of unrelated rules

### Requirement: Open Popup state follows storage changes
While open, the Popup SHALL refresh its origin and rule views after relevant extension-storage changes and after active-tab URL or selection changes.

#### Scenario: Agent changes a visible rule
- **WHEN** a synchronized update changes the enabled state or URL match of a rule while the Popup is open
- **THEN** the list and switch reflect the new stored state without requiring the Popup to reopen

#### Scenario: Active tab changes
- **WHEN** the user selects another tab or the active tab navigates while the Popup is open
- **THEN** the Popup displays the origin and matching rules for the new active-tab context

### Requirement: Side Panel opens for the active tab
The Popup SHALL provide an `Open in Side Panel` action that opens the extension Side Panel for the same active tab context instead of creating another tab or changing rule state.

#### Scenario: User opens the Side Panel
- **WHEN** the user activates `Open in Side Panel` with an eligible active tab
- **THEN** Chrome opens the existing extension Side Panel associated with that tab

### Requirement: Unavailable contexts fail safely
The Popup SHALL show explicit empty or unavailable states and disable tab-specific actions when no eligible active HTTP(S) tab, URL, or matching rule is available, while retaining connection status and reconnect access.

#### Scenario: Active tab is restricted or missing
- **WHEN** no active tab exists in a normal window or its URL is not HTTP(S)
- **THEN** the Popup explains that the page cannot be controlled and does not modify origin or rule storage

#### Scenario: No rules match an eligible page
- **WHEN** an HTTP(S) active tab has no matching non-deleted rules
- **THEN** the Popup shows an empty-rule message while leaving the origin control and Side Panel action usable
