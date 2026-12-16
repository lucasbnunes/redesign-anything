# Spec Delta

## MODIFIED Requirements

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
