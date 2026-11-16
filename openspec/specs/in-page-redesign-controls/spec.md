# in-page-redesign-controls Specification

## Purpose

Provides an isolated in-page control for pausing and resuming redesigns without delaying startup injection or exposing the control to page styles and screenshot output.

## Requirements

### Requirement: Floating controls load only when useful
The extension SHALL defer loading floating-control UI code until the document body exists and at least one enabled, non-deleted rule matches the current URL. Origin pause SHALL NOT remove the control while such a rule remains available to resume.

#### Scenario: Matching rule after page load
- **WHEN** the document body exists and an enabled, non-deleted rule matches the current URL
- **THEN** the extension lazily loads and displays the floating control without putting UI code in the document-start execution path

#### Scenario: No matching enabled rule
- **WHEN** no enabled, non-deleted rule matches the current URL
- **THEN** no floating control is loaded or displayed

#### Scenario: Paused origin has a matching rule
- **WHEN** the current origin is paused and an enabled, non-deleted rule matches the current URL
- **THEN** the floating control remains available so the user can resume the origin

### Requirement: Floating controls follow route and rule changes
The displayed floating control SHALL track rule and origin-storage changes and same-document URL transitions without a page reload.

#### Scenario: Navigation gains a matching rule
- **WHEN** same-document navigation reaches a URL matched by an enabled, non-deleted rule on a document that previously had none
- **THEN** after the document body exists, the floating control becomes available for the new URL

#### Scenario: Navigation or storage loses every match
- **WHEN** navigation or a stored rule change leaves no enabled, non-deleted rule matching the current URL
- **THEN** the floating control is removed and its listeners are cleaned up

### Requirement: Page styles cannot alter the floating control
The floating control SHALL render inside an isolated Shadow Root with a reset host and the maximum supported stacking priority so page and redesign styles cannot restyle or obscure it.

#### Scenario: Host and redesign selectors target similar elements
- **WHEN** the page or injected redesign contains global selectors, inherited styles, or high-z-index content that would affect ordinary page controls
- **THEN** the floating control retains its own presentation, usability, and top-level placement inside its isolated Shadow Root

### Requirement: One action pauses and resumes an origin
The floating control SHALL add or remove the exact current origin in `pausedOrigins` with one activation, without changing rule `enabled` values, CSS, or other origins' pause entries.

#### Scenario: User pauses a redesigned origin
- **WHEN** the user activates Pause for an origin absent from `pausedOrigins`
- **THEN** that origin is added once, matching redesign presentation stops without a reload, and every rule retains its enabled setting

#### Scenario: User resumes a paused origin
- **WHEN** the user activates Resume for an origin present in `pausedOrigins`
- **THEN** only that origin is removed from the list and its eligible rules are reapplied without a reload

### Requirement: Dragging selects an on-screen corner
The floating control SHALL support pointer dragging that snaps to the nearest viewport corner and keeps the complete control reachable within the viewport without toggling pause as a drag side effect.

#### Scenario: User drags toward another corner
- **WHEN** the user drags the expanded control and releases it near a different viewport corner
- **THEN** the control settles fully inside that corner and the origin pause state remains unchanged

#### Scenario: Viewport becomes smaller
- **WHEN** the viewport resizes after corner placement
- **THEN** the control remains visible and reachable in a supported corner

### Requirement: Expanded controls collapse to a minimal pill
The floating control SHALL let the user collapse the expanded interface to a minimal pill and expand it again without changing origin pause or rule state.

#### Scenario: User collapses and expands the control
- **WHEN** the user activates Collapse and later expands the resulting pill
- **THEN** only the control's presentation changes and no persisted redesign settings are modified

### Requirement: Captures temporarily exclude the floating control
The floating control SHALL hide synchronously when capture preparation begins and restore after capture only if it is still eligible for the current URL and rules, without writing temporary visibility into extension storage.

#### Scenario: Screenshot starts and finishes
- **WHEN** screenshot preparation hides the floating control and capture later completes or fails
- **THEN** the control is absent from the captured page during the operation and returns afterward when still eligible

#### Scenario: Eligibility changes during capture
- **WHEN** navigation or a rule change removes every match while the control is capture-hidden
- **THEN** capture completion does not make the floating control reappear
