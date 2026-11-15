# rule-persistence Specification

## Purpose

Keeps redesign rules and bounded CSS history durable across MCP sessions while allowing direct stylesheet edits to become live rule updates safely.

## Requirements

### Requirement: The data directory is configurable
The server SHALL use `~/.redesign-anything/` by default, accept `REDESIGN_DATA_DIR` as an override, and give a supplied `--data-dir` command-line value precedence over the environment.

#### Scenario: Default storage location
- **WHEN** the server starts without a CLI or environment data-directory override
- **THEN** it creates and uses the `.redesign-anything` directory below the user's home directory

#### Scenario: Both overrides are present
- **WHEN** both `--data-dir` and `REDESIGN_DATA_DIR` are supplied with different paths
- **THEN** all rule, stylesheet, and history files use the CLI-selected directory

### Requirement: Rule state survives process restarts
The server SHALL persist rule metadata, CSS, enabled state, versions, tombstones, and revision metadata and reload them before serving rule operations.

#### Scenario: Restart with saved rules
- **WHEN** a server process stops and another starts with the same data directory
- **THEN** rule management and synchronization return the saved active, disabled, and deleted state with the saved versions and timestamps

#### Scenario: Deleted rule remains deleted
- **WHEN** a deleted rule has a tombstone on disk and the server restarts
- **THEN** its active stylesheet remains absent and synchronization can still propagate its deletion

### Requirement: Active CSS uses per-rule stylesheet files
The server SHALL maintain `rules.json` as the rule and tombstone index and `styles/<rule-id>.css` as the editable stylesheet for each non-deleted rule.

#### Scenario: Save a new rule
- **WHEN** a new rule is committed
- **THEN** the metadata index and its active stylesheet represent the same CSS and version before connected clients are notified

#### Scenario: Delete a rule
- **WHEN** a rule is deleted
- **THEN** its entry in `rules.json` retains tombstone metadata and `styles/<rule-id>.css` is absent

### Requirement: CSS history is bounded to twenty revisions
The server SHALL store CSS snapshots under `history/<rule-id>/` and retain at most the 20 most recent CSS revisions for each rule together with matching revision metadata.

#### Scenario: Save a CSS-changing operation
- **WHEN** an upsert, patch, reversion, or genuine external CSS edit commits new CSS
- **THEN** a numbered snapshot and revision entry are available for later reversion

#### Scenario: History exceeds its limit
- **WHEN** committing a CSS revision would produce more than 20 snapshots
- **THEN** the oldest snapshots and revision entries are removed while the newest 20 remain available

### Requirement: External stylesheet edits become rule updates
The server SHALL watch active rule stylesheet files and commit externally changed CSS after a 200 millisecond debounce as a new rule version and revision.

#### Scenario: User edits a stylesheet directly
- **WHEN** a user changes `styles/<rule-id>.css` to different valid CSS and the debounce period elapses
- **THEN** the server updates the rule metadata, increments its version, records history, and broadcasts the change

#### Scenario: Save event has identical content
- **WHEN** a filesystem event occurs but the stylesheet content equals the in-memory rule CSS
- **THEN** the server does not increment the version, append history, write duplicate state, or broadcast an update

### Requirement: Internal writes do not cause watcher loops
The server SHALL distinguish its own stylesheet writes from external edits and prevent persistence notifications from repeatedly triggering new revisions.

#### Scenario: MCP patch writes the stylesheet
- **WHEN** an MCP operation writes changed CSS and emits the resulting filesystem event
- **THEN** the watcher recognizes the already committed content and creates no additional revision or broadcast

#### Scenario: External edit arrives during normal operation
- **WHEN** genuinely different stylesheet content remains after debouncing and comparison
- **THEN** loop prevention does not suppress that external update

### Requirement: Persistence failures do not publish partial updates
The server SHALL commit a mutation to durable rule, stylesheet, and history state before making it visible as a successful tool result or synchronization broadcast.

#### Scenario: Disk write fails
- **WHEN** any required write for a mutation cannot complete
- **THEN** the operation reports failure, does not broadcast the mutation, and retains the last completely committed on-disk state
