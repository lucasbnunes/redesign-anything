# extension-visual-theme Specification

## Purpose

Defines the single brand theme every extension surface renders with, and the brand color semantics of the redesign-state indicator, so all surfaces look like one product and state colors are never ambiguous.

## Requirements

### Requirement: One brand theme across all surfaces

The Popup, the Side Panel, and the in-page floating control SHALL render with one shared brand theme whose anchor colors come from the logo mark (coral `#FF7A66`, lavender `#A98BEF`, ink `#20202A`). Every surface SHALL follow the user's OS color-scheme preference, and the dark theme's page background SHALL be the logo tile ink `#20202A`. The floating control SHALL receive the same theme values inside its isolated Shadow Root without loading document-level styles into host pages.

#### Scenario: Light scheme surfaces

- **WHEN** the user's OS color-scheme is light and the Popup or Side Panel is open
- **THEN** its background, surfaces, borders, text, and interactive controls use the shared light brand values

#### Scenario: Dark scheme surfaces

- **WHEN** the user's OS color-scheme is dark and the Popup or Side Panel is open
- **THEN** the surface background is ink `#20202A` and every other value comes from the shared dark brand values

#### Scenario: Floating control shares the theme in isolation

- **WHEN** the floating control is mounted on any page
- **THEN** it renders with the same brand values as the Side Panel for the active scheme, applied entirely inside its Shadow Root

#### Scenario: Keyboard focus is brand-lavender

- **WHEN** any interactive control on a themed surface is focused via keyboard
- **THEN** its visible focus indicator uses the lavender focus color of the active theme

### Requirement: Primary interactive controls use brand coral

Buttons and switches on the Popup and Side Panel SHALL use brand coral as the primary interactive color, with ink text on coral surfaces in both themes. The library-provided state derivations (hover, pressed, disabled, motion) SHALL remain the component library's own computed behavior, re-themed only through the brand anchor values.

#### Scenario: Primary button

- **WHEN** a primary action button is rendered in either theme
- **THEN** its background is brand coral and its label text is ink

#### Scenario: Switch ON state

- **WHEN** a rule's enable switch is in the ON position
- **THEN** its track is brand coral and its thumb is ink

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
