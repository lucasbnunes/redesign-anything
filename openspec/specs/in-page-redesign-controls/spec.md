# in-page-redesign-controls Specification

## Purpose

Provides an isolated in-page control for pausing and resuming redesigns without delaying startup injection or exposing the control to page styles and screenshot output.

## Requirements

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
The floating control SHALL start in its minimized pill presentation on each mount, SHALL let the user collapse the expanded interface to a minimal pill and expand it again without changing origin pause or rule state, and SHALL keep the current presentation across authoritative state refreshes for the same document.

#### Scenario: Control starts minimized
- **WHEN** the floating control mounts for an eligible URL
- **THEN** it is shown in the minimized pill presentation rather than the expanded interface

#### Scenario: User collapses and expands the control
- **WHEN** the user expands the minimized pill and later activates Collapse, or activates Collapse on an expanded control and later expands the resulting pill
- **THEN** only the control's presentation changes and no persisted redesign settings are modified

#### Scenario: State refresh preserves presentation
- **WHEN** an authoritative pause-state refresh arrives while the user-chosen presentation is minimized or expanded
- **THEN** the control keeps that presentation and updates only its pause-state presentation

### Requirement: Minimized pill shows the logo state
The minimized pill SHALL NOT show the status dot indicator. It SHALL show the full brand logo when redesigns are applied to the origin and only the logo's lavender inner frame (its core) when the origin is paused. The logo SHALL be decorative and SHALL NOT change the pill's activation, which remains expanding the control.

#### Scenario: Minimized and active shows the full logo
- **WHEN** the control is minimized and the current origin is not paused
- **THEN** the pill shows the full logo — coral outer silhouette with the lavender inner frame — and no status dot

#### Scenario: Minimized and paused shows only the core
- **WHEN** the control is minimized and the current origin is paused
- **THEN** the pill shows only the lavender inner frame of the logo, without the coral outer silhouette or any status dot

#### Scenario: Pause change updates the minimized logo
- **WHEN** the origin pause state changes while the control is minimized, including by the Popup or Side Panel
- **THEN** the pill switches between the full logo and the core-only logo to match, without expanding

#### Scenario: Expanded control keeps the dot indicator
- **WHEN** the control is expanded, whether actively redesigning or paused
- **THEN** it shows the status dot indicator and does not show the logo in place of the dot

### Requirement: Captures temporarily exclude the floating control
The floating control SHALL hide synchronously when capture preparation begins and restore after capture only if it is still eligible for the current URL and rules, without writing temporary visibility into extension storage.

#### Scenario: Screenshot starts and finishes
- **WHEN** screenshot preparation hides the floating control and capture later completes or fails
- **THEN** the control is absent from the captured page during the operation and returns afterward when still eligible

#### Scenario: Eligibility changes during capture
- **WHEN** navigation or a rule change removes every match while the control is capture-hidden
- **THEN** capture completion does not make the floating control reappear

### Requirement: Dragging previews the snap destination
The floating control SHALL show, while a pointer drag is active, a non-interactive placeholder at the viewport corner where the control will land when released. The placeholder SHALL match the control's current footprint, SHALL appear only after the drag passes the movement activation threshold, SHALL move to the pointer's target corner when the drag crosses a viewport midline, and SHALL be removed when the drag ends.

#### Scenario: Active drag shows the landing corner
- **WHEN** a pointer drag passes the movement activation threshold
- **THEN** a placeholder the size of the control appears at the corner that will receive the control on release, and the placeholder does not intercept pointer input

#### Scenario: Drag crosses a viewport midline
- **WHEN** an active drag moves the control's center into a different viewport quadrant
- **THEN** the placeholder moves to the corner of that quadrant

#### Scenario: Drag ends
- **WHEN** the user releases or cancels an active drag
- **THEN** the placeholder is removed and the control settles at the corner the placeholder marked

#### Scenario: Press without movement shows no placeholder
- **WHEN** a press is released before the drag passes the movement activation threshold
- **THEN** no placeholder appears and the activation behaves as an ordinary click

### Requirement: The control settles visibly at its snap target
The floating control SHALL move visibly from its release position to the snap corner when a drag is released, instead of appearing at the corner instantly. While the pointer still holds the control, the control SHALL track the pointer without settle-animation delay.

#### Scenario: Release away from the marked corner
- **WHEN** the user releases the control at a position other than the marked corner
- **THEN** the control moves continuously from the release position to the marked corner

#### Scenario: The pointer still holds the control
- **WHEN** an active drag moves the pointer
- **THEN** the control stays under the pointer without settle-animation delay

### Requirement: The control states its snap rule before dragging
The floating control SHALL expose a text hint on its draggable surface that states that dragging moves the control to the nearest viewport corner.

#### Scenario: Surface is inspected before the first drag
- **WHEN** the user hovers the control surface
- **THEN** a text hint states that dragging snaps the control to the nearest viewport corner
