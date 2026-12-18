# rule-persistence Specification

## Purpose

Keeps redesign rules and bounded CSS history durable across MCP sessions while allowing direct stylesheet edits to become live rule updates safely.

## Requirements

### Requirement: The data directory is configurable
The server SHALL use `~/.restyle-anything/` by default, accept `RESTYLE_DATA_DIR` as an override, and give a supplied `--data-dir` command-line value precedence over the environment. The server SHALL NOT read, import, or migrate data from the legacy `~/.redesign-anything/` directory.

#### Scenario: Default storage location
- **WHEN** the server starts without a CLI or environment data-directory override
- **THEN** it creates and uses the `.restyle-anything` directory below the user's home directory

#### Scenario: Both overrides are present
- **WHEN** both `--data-dir` and `RESTYLE_DATA_DIR` are supplied with different paths
- **THEN** all rule, stylesheet, and history files use the CLI-selected directory

#### Scenario: Legacy data directory is ignored
- **WHEN** the server starts with a legacy `~/.redesign-anything/` directory present but no override configured
- **THEN** the server uses `~/.restyle-anything/` without reading or migrating the legacy directory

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
The server SHALL watch active rule stylesheet files and commit externally changed CSS after a 200 millisecond debounce as a new rule version and revision. Only settled, non-empty content commits: content observed while the file is still being rewritten is deferred rather than committed, and empty stylesheet content never becomes a rule update.

#### Scenario: User edits a stylesheet directly
- **WHEN** a user changes `styles/<rule-id>.css` to different valid CSS and the debounce period elapses
- **THEN** the server updates the rule metadata, increments its version, records history, and broadcasts the change

#### Scenario: Save event has identical content
- **WHEN** a filesystem event occurs but the stylesheet content equals the in-memory rule CSS
- **THEN** the server does not increment the version, append history, write duplicate state, or broadcast an update

#### Scenario: Save is caught mid-rewrite
- **WHEN** an external process rewrites the stylesheet in place and the watcher observes the file while the rewrite is still in progress, so the readable content is empty or changing
- **THEN** the server does not commit that content, does not increment the version, and does not broadcast an update

#### Scenario: In-place save completes and settles
- **WHEN** an in-place rewrite of the stylesheet finishes and the final content is stable and different from the rule's committed CSS
- **THEN** the final CSS is committed as exactly one new rule version and revision

#### Scenario: Stylesheet settles as empty
- **WHEN** the watched stylesheet settles with empty content, whether from an interrupted save or a deliberate emptying
- **THEN** the server does not commit a rule update, and the rule keeps its committed CSS until different non-empty content settles

### Requirement: Internal writes do not cause watcher loops
The server SHALL distinguish its own stylesheet writes from external edits and prevent persistence notifications from repeatedly triggering new revisions. Each internal stylesheet write SHALL be registered as expected before its new content becomes observable on the filesystem, so suppression does not depend on the commit out-running the watcher; a commit that fails after such registration SHALL not leave a stale expectation that suppresses a later genuine edit.

#### Scenario: MCP patch writes the stylesheet
- **WHEN** an MCP operation writes changed CSS and emits the resulting filesystem event
- **THEN** the watcher recognizes the already committed content and creates no additional revision or broadcast

#### Scenario: External edit arrives during normal operation
- **WHEN** genuinely different stylesheet content remains after debouncing and comparison
- **THEN** loop prevention does not suppress that external update

#### Scenario: Internal commit settles before the commit completes
- **WHEN** an internal stylesheet write is in flight and the watcher's debounce settles while the commit is still finishing, so the readable file content differs from the in-memory rule and no post-commit notification has run
- **THEN** the watcher does not report the internal write as an external edit

#### Scenario: Failed commit leaves no stale suppression
- **WHEN** a mutation registers its planned stylesheet write as expected and the commit then fails and rolls back
- **THEN** the failed write's expectation does not suppress a subsequent genuine external edit of that stylesheet

### Requirement: Persistence failures do not publish partial updates
The server SHALL commit a mutation to durable rule, stylesheet, and history state before making it visible as a successful tool result or synchronization broadcast.

#### Scenario: Disk write fails
- **WHEN** any required write for a mutation cannot complete
- **THEN** the operation reports failure, does not broadcast the mutation, and retains the last completely committed on-disk state
