# Spec Delta

## MODIFIED Requirements

### Requirement: Redesign-state indicators use brand colors

Any control or marker that communicates whether redesigns are applied SHALL use brand coral when redesigns are active and muted lavender when the original page shows, and SHALL NOT use the connection-status colors (success green, warning amber) for that meaning. The expanded floating control SHALL communicate state with its indicator dot; the minimized floating control SHALL communicate state with the brand logo instead of a dot — the full logo (coral outer silhouette with lavender inner frame) when active, and only the lavender inner frame when paused.

#### Scenario: Active origin indicator
- **WHEN** the expanded floating control is shown for an origin whose redesigns are applied
- **THEN** its indicator dot is brand coral

#### Scenario: Paused origin indicator
- **WHEN** the expanded floating control is shown for a paused origin
- **THEN** its indicator dot is muted lavender

#### Scenario: Minimized active origin shows the full logo
- **WHEN** the minimized floating control is shown for an origin whose redesigns are applied
- **THEN** it shows the full brand logo in brand coral and lavender, with no indicator dot

#### Scenario: Minimized paused origin shows only the logo core
- **WHEN** the minimized floating control is shown for a paused origin
- **THEN** it shows only the lavender inner frame of the brand logo, with no coral outer silhouette and no indicator dot

#### Scenario: Minimized logo follows the active color scheme
- **WHEN** the minimized floating control is shown in either the light or dark color scheme
- **THEN** the logo remains in its brand coral and lavender colors, legible against the control surface in that scheme

#### Scenario: Connection status stays separate
- **WHEN** the Popup or Side Panel reports connection state
- **THEN** it keeps using success and warning colors with its text label, not coral or lavender
