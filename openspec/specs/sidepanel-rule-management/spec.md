# sidepanel-rule-management Specification

## Purpose

Gives users a persistent Side Panel for managing all redesign rules directly — grouped listing with active-tab context, create/edit/enable/disable/delete controls, a live CSS editor with ephemeral preview, and revision rollback — without requiring an MCP agent session.

## Requirements

### Requirement: Side Panel lists all rules grouped by domain or pattern
The Side Panel SHALL list every non-deleted stored rule, including disabled rules, grouped by the domain its URL pattern targets or by the pattern itself when no single domain applies, showing each rule's name, pattern, and enabled state.

#### Scenario: Rules span several domains
- **WHEN** stored rules target different domains and pattern types
- **THEN** each group is labeled by its domain or pattern and every non-deleted rule appears exactly once under its group

#### Scenario: Disabled and deleted rules
- **WHEN** storage contains disabled rules and deletion tombstones
- **THEN** disabled rules remain listed with their disabled state visible and tombstoned rules are absent

### Requirement: Active-tab matching rules are highlighted
The Side Panel SHALL resolve the active tab in the last-focused normal browser window, highlight the rules matching that tab's URL, and update the highlight while the panel stays open as the active tab or its URL changes.

#### Scenario: Matching rules exist for the active tab
- **WHEN** the active tab is an HTTP(S) page and stored rules match its URL
- **THEN** those rules are visibly distinguished from non-matching rules

#### Scenario: Active tab changes while the panel is open
- **WHEN** the user selects another tab or the active tab navigates
- **THEN** the highlight follows the new active-tab URL without reopening the panel

#### Scenario: Active tab is restricted or missing
- **WHEN** no active tab exists in a normal window or its URL is not HTTP(S)
- **THEN** no rules are highlighted and the panel explains that page context is unavailable while rule management remains usable

### Requirement: Open panel state follows storage changes
While open, the Side Panel SHALL refresh its rule list, editor baseline, and revision history after relevant extension-storage changes so agent or other-extension updates appear without reopening the panel.

#### Scenario: Agent changes a listed rule
- **WHEN** a synchronized update changes, deletes, or adds a rule while the panel is open
- **THEN** the list and any open detail view reflect the new stored state

### Requirement: Users can create rules
The Side Panel SHALL provide a creation form for name, URL pattern, pattern type, and CSS with optional priority and enabled state, validate the input before committing, and create the rule locally with version 1 and initial revision metadata without requiring a server connection.

#### Scenario: Valid creation
- **WHEN** the user submits a valid name, pattern, and CSS
- **THEN** a new rule is stored with a unique ID, version 1, and one revision entry, appears in the list, and its CSS applies to matching open pages

#### Scenario: Invalid pattern or missing field
- **WHEN** the submitted pattern is invalid for its type or a required field is empty
- **THEN** the form shows a validation error and no rule is written to storage

### Requirement: Users can edit rule fields and CSS
The Side Panel SHALL commit edits to the selected rule only, preserving its identity and unrelated fields, advancing its version and update timestamp, and recording exactly one CSS revision when the committed CSS changed and none when it did not.

#### Scenario: Save a CSS change
- **WHEN** the user saves edited CSS that differs from the stored CSS
- **THEN** the rule's version advances by one, one revision entry is appended, and matching open pages use the new CSS without a reload

#### Scenario: Save a metadata-only change
- **WHEN** the user saves changed name, pattern, or priority with unchanged CSS
- **THEN** the version and timestamp advance without adding a CSS revision

#### Scenario: Stored rule changed during editing
- **WHEN** another actor updates the selected rule before the edit commits
- **THEN** the commit applies to the latest stored record and does not restore stale copies of unrelated rules

### Requirement: Users can enable, disable, and delete rules
The Side Panel SHALL provide per-rule enable/disable switches that change only the enabled value and synchronization metadata, and a delete action that asks for confirmation and then records a deletion tombstone instead of discarding the record.

#### Scenario: Disable a rule
- **WHEN** the user switches an enabled rule off
- **THEN** its CSS is removed from affected open pages, its version and timestamp advance, and no CSS revision is added

#### Scenario: Confirm a deletion
- **WHEN** the user confirms deletion of a rule
- **THEN** the rule receives a deletion tombstone with advancing version and timestamp, disappears from the list and from open pages, and remains available for synchronization

#### Scenario: Cancel a deletion
- **WHEN** the user dismisses the deletion confirmation
- **THEN** the rule and its stored state remain unchanged

### Requirement: Local rule mutations work offline and synchronize later
Create, edit, enable/disable, and delete commits SHALL succeed against local extension storage without a leader connection and SHALL remain available for reconciliation so a connected or later leader receives them.

#### Scenario: Edit while offline
- **WHEN** the user saves a rule change with no leader connection
- **THEN** the validated local change takes effect immediately on open pages

#### Scenario: Leader returns after offline edits
- **WHEN** the extension reconnects after offline mutations
- **THEN** handshake reconciliation transfers the newer local records to the leader without losing the edits

### Requirement: CSS editor previews typing without committing
While the user edits a rule's CSS, the Side Panel SHALL publish an ephemeral preview of the draft CSS that matching open pages apply in place of the committed CSS, without changing the stored rule, its version, or its revision history.

#### Scenario: Typing updates the page
- **WHEN** the user types CSS in the editor for a rule matching an open page
- **THEN** the page shows the draft CSS while the stored rule version and revisions remain unchanged

#### Scenario: Preview is scoped to the edited rule
- **WHEN** a preview is active for one rule
- **THEN** other rules' injected CSS and pages not matched by the edited rule are unaffected

### Requirement: Save commits the preview and discard restores committed CSS
Saving the editor SHALL commit the previewed CSS as one new rule version with one revision and remove the preview; discarding SHALL remove the preview and restore the committed CSS on open pages.

#### Scenario: Save the draft
- **WHEN** the user saves the editor
- **THEN** the committed rule contains the draft CSS with one new version and revision, the preview is removed, and pages keep showing the same CSS from the committed rule

#### Scenario: Discard the draft
- **WHEN** the user discards the editor changes
- **THEN** the preview is removed and open pages return to the committed CSS without a reload

#### Scenario: Editing ends without saving
- **WHEN** the user closes the editor or the panel with an unsaved preview
- **THEN** the preview is removed and committed CSS applies again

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

### Requirement: Rollback requires a leader connection
The Side Panel SHALL enable revision revert and Undo only while the extension has an open leader connection, and SHALL otherwise disable both actions with an explicit message that rollback needs the server while keeping history metadata visible.

#### Scenario: Offline rollback attempt
- **WHEN** no leader is connected and the user views a rule's history
- **THEN** revert and Undo are disabled and the panel explains that rollback requires a server connection

#### Scenario: Connection restored
- **WHEN** the leader connection becomes available while the panel is open
- **THEN** revert and Undo become usable without reopening the panel

### Requirement: Revert restores a historical snapshot as a new version
Selecting a revision to revert, or activating Undo without a selection, SHALL request the leader to restore that snapshot — or the immediately preceding available revision for Undo — as a new rule version, and the restored CSS SHALL reach open pages through normal synchronization.

#### Scenario: Revert to a selected version
- **WHEN** the connected user reverts to an available historical version
- **THEN** the leader restores that CSS as a new monotonic version with a revision entry and open matching pages show the restored CSS without a reload

#### Scenario: Undo without a selection
- **WHEN** the connected user activates Undo and a preceding CSS revision exists
- **THEN** the immediately preceding available snapshot becomes active as a new version

#### Scenario: Revert fails
- **WHEN** the leader rejects the request because the revision is unavailable or the request cannot be delivered
- **THEN** the panel surfaces the error and the local rule, version, and history remain unchanged

### Requirement: Unavailable and failure states are explicit
The Side Panel SHALL show explicit loading, empty, and error states, bound displayed error messages, and keep rule management usable when page context is unavailable; a failed action SHALL NOT leave storage partially modified.

#### Scenario: No rules exist
- **WHEN** storage contains no non-deleted rules
- **THEN** the panel shows an empty state with the creation action available

#### Scenario: Background request fails
- **WHEN** a rule mutation request fails or the background does not respond
- **THEN** the panel shows a bounded error message, the list keeps reflecting committed storage, and the user can retry the action

### Requirement: Side Panel navigates between page-matching rules and all rules
The Side Panel SHALL provide a persistent, labelled two-tab navigation with a **This page** view and an **All rules** view. This page SHALL list only non-deleted rules whose URL pattern matches the active tab, including disabled rules. All rules SHALL list every non-deleted rule grouped as before. The selected view SHALL persist while the panel stays open and across storage or active-tab updates.

#### Scenario: User switches views
- **WHEN** the user selects the This page or All rules tab
- **THEN** the list shows only the rules for the selected view, the selected tab is visibly and programmatically marked as selected, and the other tab is not

#### Scenario: Rules match the active page
- **WHEN** the This page view is selected and rules match the active tab URL
- **THEN** every non-deleted matching rule appears exactly once, including disabled rules, and the view states the page origin and the number of matching rules

#### Scenario: No rules match the active page
- **WHEN** the This page view is selected and no non-deleted rule matches
- **THEN** the view shows an explicit empty state and keeps the creation action available

#### Scenario: Page context is unavailable
- **WHEN** the active tab is missing, restricted, or not HTTP(S)
- **THEN** the This page view explains that page context is unavailable, shows no rules, and the All rules view remains usable

#### Scenario: Storage or active tab changes
- **WHEN** the stored rules or the active tab change while the panel is open
- **THEN** the selected view stays selected and its contents update without reopening the panel

### Requirement: Editor navigation confirms unsaved draft discard
The Side Panel SHALL provide a labelled **Back to rules** action in the editor and SHALL keep the view tabs available while editing. When navigating away would discard unsaved draft changes, the panel SHALL ask for confirmation before discarding; cancelling SHALL keep the editor, draft, and active preview unchanged.

#### Scenario: Leave the editor without changes
- **WHEN** the user presses Back to rules or selects a view tab and the draft matches the stored rule or the create form is untouched
- **THEN** the editor closes and the selected rule view appears without a confirmation

#### Scenario: Leave the editor with unsaved changes
- **WHEN** the user presses Back to rules or selects a view tab while the draft differs from the stored rule or the create form has input
- **THEN** the panel asks for confirmation before leaving and does not close the editor yet

#### Scenario: Confirm leaving the editor
- **WHEN** the user confirms leaving with unsaved changes
- **THEN** the draft is dropped, the ephemeral preview is removed, and the selected rule view appears

#### Scenario: Cancel leaving the editor
- **WHEN** the user dismisses the confirmation
- **THEN** the editor stays open with the draft and any active preview unchanged, and no rule is written

### Requirement: Rule CSS editing shows highlighting, line numbers, and the panel theme
The Side Panel rule editor SHALL edit CSS in a code editing surface that shows CSS syntax highlighting, numbers each line, and renders in the light or dark theme that matches the user's color-scheme preference and the surrounding panel interface.

#### Scenario: CSS is highlighted and lines are numbered
- **WHEN** the editing surface shows rule CSS
- **THEN** selectors, properties, values, and comments receive distinct highlight colors and every line shows its line number

#### Scenario: The editor matches the panel theme
- **WHEN** the editing surface is open in the Side Panel
- **THEN** its colors follow the GitHub-style light or dark theme that matches the panel, based on the operating system color scheme, so it blends with the panel interface instead of contrasting with it

### Requirement: The CSS editor assists structural editing
The Side Panel CSS editor SHALL assist structural editing with auto-indentation, bracket pair matching and closing, an active-line highlight, soft line wrapping, and in-editor undo and redo.

#### Scenario: Newline inside a block auto-indents
- **WHEN** the user starts a new line while editing CSS
- **THEN** the new line keeps the current indentation level without manual spacing

#### Scenario: Brackets and quotes pair automatically
- **WHEN** the user types an opening bracket or quote character
- **THEN** the matching closing character is inserted and the pair is highlighted while the cursor is inside it

#### Scenario: Undo and redo inside the editor
- **WHEN** the user invokes undo or redo while editing CSS
- **THEN** the draft text steps back or forward through the user's editing history without leaving the editing surface

### Requirement: The CSS editor provides in-editor search
The Side Panel CSS editor SHALL provide a find control that searches the draft CSS, highlights matches, and moves between them without leaving the editing surface.

#### Scenario: Search the draft CSS
- **WHEN** the user opens the find control in the CSS editor and enters a search term
- **THEN** occurrences of the term in the draft are highlighted and the user can step forward and backward between them

### Requirement: The CSS editor keeps draft and accessibility semantics
The CSS editing surface SHALL expose the CSS label as its accessible name, keep standard keyboard text-editing semantics on one focusable surface, and route every change through the existing draft flow so preview, save, and discard behavior is unchanged.

#### Scenario: The editing surface keeps an accessible name
- **WHEN** assistive technology or a label-based query reaches the CSS field
- **THEN** the editing surface answers to the CSS label as its accessible name

#### Scenario: Editing aids do not change commit semantics
- **WHEN** the user edits CSS through the editing aids
- **THEN** typing still publishes the ephemeral preview without committing, Save still commits one new version and revision, and Discard still restores the committed CSS
