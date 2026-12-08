# Spec Delta

## ADDED Requirements

### Requirement: Hidden targets fail before any state change
When the resolved target tab is not visible in its window, or its window is minimized, the tool SHALL reject the capture before any preparation with the structured error `capture_target_hidden`. The message SHALL name the hidden-target cause and the user action that fixes it, and the rejection SHALL change no tab activation, page control, or stored redesign state.

#### Scenario: Target window is minimized
- **WHEN** the resolved target tab belongs to a minimized window
- **THEN** the call fails with `capture_target_hidden` and a message that names the hidden window and asks the user to show it before retrying

#### Scenario: Target tab is not visible
- **WHEN** the resolved target tab is not visible in its window, for example because another window fully covers it
- **THEN** the call fails with `capture_target_hidden` before the extension activates the tab or prepares the page

#### Scenario: Fail-fast rejection touches no state
- **WHEN** a capture is rejected because the target is hidden
- **THEN** the extension activates no tab, hides no widget, suppresses no redesign presentation, and starts no visible-tab capture attempt

#### Scenario: Visible target is unaffected
- **WHEN** the resolved target tab is visible in a non-minimized window, even when its window is not focused
- **THEN** the capture proceeds through the existing activation and preparation behavior

## MODIFIED Requirements

### Requirement: Capture waits for the compositor
After tab activation and temporary page controls are applied, the target content script SHALL complete two sequential `requestAnimationFrame` callbacks before the extension asks Chrome to capture the visible tab. When the barrier does not complete within its bounded wait, the tool SHALL return a failure whose message states the frames completed, the page visibility and focus state at the deadline, and that the temporary capture state was restored and a retry is safe.

#### Scenario: Page changes need a paint
- **WHEN** widget hiding or redesign suppression changes rendered page state
- **THEN** Chrome capture begins only after the double-animation-frame barrier has completed

#### Scenario: Paint barrier cannot complete
- **WHEN** the content script cannot execute or the paint barrier does not complete within its bounded wait
- **THEN** the tool returns an error instead of claiming a successful fresh capture

#### Scenario: Barrier timeout reports observed facts
- **WHEN** the paint barrier does not complete within its bounded wait while the target tab remains visible
- **THEN** the failure message states how many frames completed, the page visibility and focus state at the deadline, and that the temporary capture state was restored and a retry is safe
