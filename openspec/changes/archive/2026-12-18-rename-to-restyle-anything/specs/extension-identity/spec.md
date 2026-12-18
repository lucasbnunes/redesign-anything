# Spec Delta

## MODIFIED Requirements

### Requirement: Extension display name
The built extension manifest SHALL declare `Restyle Anything` as the extension display name, independent of the workspace package name.

#### Scenario: Built manifest carries the display name
- **WHEN** the extension workspace build completes
- **THEN** the generated `packages/extension/dist/manifest.json` has `name` set to `Restyle Anything`

#### Scenario: Extension list shows the product name
- **WHEN** the user opens `chrome://extensions` with the extension loaded
- **THEN** the extension list shows `Restyle Anything` as the extension name

#### Scenario: Display name survives package renames
- **WHEN** the `@restyle-anything/extension` package name changes
- **THEN** the extension display name stays `Restyle Anything`
