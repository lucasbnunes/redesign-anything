# Spec Delta

## MODIFIED Requirements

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
