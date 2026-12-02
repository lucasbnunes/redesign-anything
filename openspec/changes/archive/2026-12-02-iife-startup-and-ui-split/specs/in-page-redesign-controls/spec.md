# Spec Delta

## MODIFIED Requirements

### Requirement: Floating controls load only when useful
The extension SHALL load floating-control UI code only through a content-script entry that runs after `document_start`, and SHALL defer loading that UI code until the document body exists and at least one enabled, non-deleted rule matches the current URL. Origin pause SHALL NOT remove the control while such a rule remains available to resume. The `document_start` startup bundle SHALL NOT contain floating-control view or UI-framework code.

#### Scenario: Matching rule after page load
- **WHEN** the document body exists and an enabled, non-deleted rule matches the current URL
- **THEN** the extension lazily loads and displays the floating control without putting UI code in the document-start execution path

#### Scenario: No matching enabled rule
- **WHEN** no enabled, non-deleted rule matches the current URL
- **THEN** no floating control is loaded or displayed

#### Scenario: Paused origin has a matching rule
- **WHEN** the current origin is paused and an enabled, non-deleted rule matches the current URL
- **THEN** the floating control remains available so the user can resume the origin

#### Scenario: UI framework stays out of the startup bundle
- **WHEN** the production build's `document_start` startup bundle is inspected
- **THEN** it contains no floating-control view code and no UI-framework code

### Requirement: Floating controls follow route and rule changes
The displayed floating control SHALL track rule and origin-storage changes and same-document URL transitions without a page reload, using the eligibility state that the injector entry publishes.

#### Scenario: Navigation gains a matching rule
- **WHEN** same-document navigation reaches a URL matched by an enabled, non-deleted rule on a document that previously had none
- **THEN** after the document body exists, the floating control becomes available for the new URL

#### Scenario: Navigation or storage loses every match
- **WHEN** navigation or a stored rule change leaves no enabled, non-deleted rule matching the current URL
- **THEN** the floating control is removed and its listeners are cleaned up

## ADDED Requirements

### Requirement: Injector publishes minimal eligibility state
The injector entry SHALL publish the floating control's eligibility state to the UI entry through page DOM events. Each published state SHALL name the current origin, whether that origin is paused, and whether an enabled, non-deleted rule matches the current URL, and SHALL NOT include rule lists, CSS, or URL patterns. When the UI entry starts after the latest state was published, the injector entry SHALL re-publish the current state in answer to the UI entry's request.

#### Scenario: State change reaches the UI entry
- **WHEN** reconciliation, a storage change, or same-document navigation changes eligibility or pause state
- **THEN** the injector entry publishes a state event and the UI entry mounts, updates, or removes the floating control to match it

#### Scenario: UI entry starts late
- **WHEN** the UI entry finishes loading after the injector entry already published a state
- **THEN** the UI entry requests the current state, the injector entry answers with it, and the floating control appears without waiting for another state change

#### Scenario: Published state carries no rule data
- **WHEN** a published state event is inspected
- **THEN** it contains only the origin, the pause state, and the eligibility flag
