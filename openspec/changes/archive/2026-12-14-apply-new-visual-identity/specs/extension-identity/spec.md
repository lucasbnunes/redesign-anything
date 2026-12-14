# Spec Delta

## ADDED Requirements

### Requirement: Extension surface headers display the brand mark

The Popup and Side Panel headers SHALL display the extension's brand mark next to the surface title, using the monochrome mark variant that stays legible against the active theme's header background.

#### Scenario: Light theme header mark

- **WHEN** the header renders in the light theme
- **THEN** the brand mark appears beside the title in the dark monochrome variant

#### Scenario: Dark theme header mark

- **WHEN** the header renders in the dark theme
- **THEN** the brand mark appears beside the title in the light monochrome variant

#### Scenario: Header stays accessible with the mark

- **WHEN** the header includes the brand mark
- **THEN** the mark is decorative to assistive technology and the header's title and status labels remain unchanged
