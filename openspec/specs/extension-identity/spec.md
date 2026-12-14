# extension-identity Specification

## Purpose

Defines the product identity the extension presents to the browser, so the visible extension name stays a deliberate product decision and not a side effect of the npm package name.

## Requirements

### Requirement: Extension display name
The built extension manifest SHALL declare `Redesign Anything` as the extension display name, independent of the workspace package name.

#### Scenario: Built manifest carries the display name
- **WHEN** the extension workspace build completes
- **THEN** the generated `packages/extension/dist/manifest.json` has `name` set to `Redesign Anything`

#### Scenario: Extension list shows the product name
- **WHEN** the user opens `chrome://extensions` with the extension loaded
- **THEN** the extension list shows `Redesign Anything` as the extension name

#### Scenario: Display name survives package renames
- **WHEN** the `@redesign-anything/extension` package name changes
- **THEN** the extension display name stays `Redesign Anything`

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
