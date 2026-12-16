# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
