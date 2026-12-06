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
