# Spec Delta

## MODIFIED Requirements

### Requirement: Revision history is visible for each rule
The Side Panel SHALL show the selected rule's stored revision history, up to the 20 most recent entries with version, timestamp, and optional summary, newest first, regardless of connection state. Each timestamp SHALL be rendered in the user's current locale and local timezone rather than as fixed UTC text, and SHALL show both date and time.

#### Scenario: Rule with history
- **WHEN** the user opens a rule that has revision entries
- **THEN** the history control lists those entries newest first with their versions and summaries

#### Scenario: Rule without history or offline
- **WHEN** the selected rule has no revision entries or no leader is connected
- **THEN** the history control shows an empty state or the metadata-only list respectively, without failing

#### Scenario: Revision timestamps use the user's locale and timezone
- **WHEN** the user views a rule's revision history in a browser whose locale is not English or whose timezone is not UTC
- **THEN** each revision option shows the revision date and time in that locale's format and in the local timezone, without a hard-coded UTC suffix
