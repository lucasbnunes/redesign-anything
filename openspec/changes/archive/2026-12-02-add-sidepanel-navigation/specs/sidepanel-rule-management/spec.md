# Spec Delta

## ADDED Requirements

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
