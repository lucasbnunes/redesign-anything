# release-delivery Specification

## Purpose

Cut versioned releases of the monorepo and publish downloadable, ready-to-use artifacts for the Chrome extension and the MCP server on each release, so consumers never need to build from source.

## Requirements

### Requirement: Lockstep version releases

The system SHALL release all workspace packages under a single shared version. A release SHALL be created from the main branch's conventional commit history, and every release SHALL carry a `vX.Y.Z` tag.

#### Scenario: Release cut from accumulated commits

- **GIVEN** the main branch has accumulated conventional commits since the last release
- **WHEN** a release is triggered
- **THEN** all workspace packages are versioned together at the same new version derived from those commits
- **AND** the release is tagged `vX.Y.Z` with that version

#### Scenario: No release-worthy commits

- **GIVEN** the main branch has only commits that do not change package behavior (docs, chores) since the last release
- **WHEN** pushes land on main
- **THEN** no release is cut

### Requirement: Release changelog

The system SHALL maintain a changelog for the project, generated from conventional commit history, and publish it with each release.

#### Scenario: Changelog reflects release contents

- **GIVEN** a release is being cut
- **WHEN** the release is created
- **THEN** its changelog entry lists the user-visible changes from the commits included in that release, grouped by change type

### Requirement: Downloadable release artifacts

Each release SHALL publish two downloadable zip assets: one containing the built Chrome extension and one containing the MCP server. Both SHALL be built from the exact commit the release tag points to.

#### Scenario: Consumer downloads artifacts from a release

- **GIVEN** a release `vX.Y.Z` has been published
- **WHEN** a person opens the project's releases page
- **THEN** both zip assets for version `X.Y.Z` are available for download

#### Scenario: Assets match the released commit

- **GIVEN** a release tag `vX.Y.Z` exists
- **WHEN** the release artifacts are produced
- **THEN** they are built from the commit the tag points to, not from any later branch state

### Requirement: Extension artifact is installable

The extension release asset SHALL be a zip a person can load directly into Chrome as an unpacked-from-zip extension, with a manifest version equal to the release version.

#### Scenario: Load the extension from a downloaded release

- **GIVEN** the extension zip from release `vX.Y.Z` has been downloaded and extracted
- **WHEN** the extracted directory is loaded into Chrome as an extension
- **THEN** the extension installs and its manifest reports version `X.Y.Z`

### Requirement: MCP server artifact runs standalone

The MCP server release asset SHALL contain a self-contained server that runs with no dependency installation step.

#### Scenario: Run the MCP server from a downloaded release

- **GIVEN** the MCP server zip from release `vX.Y.Z` has been downloaded and extracted
- **WHEN** the bundled server file is executed with Node.js
- **THEN** the MCP server starts and serves its tools without any prior `npm install` or other setup
