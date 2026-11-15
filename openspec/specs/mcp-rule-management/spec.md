# mcp-rule-management Specification

## Purpose

Gives MCP agents a validated, transactional interface for managing redesign rules and restoring earlier CSS without direct access to server storage.

## Requirements

### Requirement: MCP rule tools are available over stdio
The server SHALL expose `list_rules`, `get_rule`, `upsert_rule`, `patch_rule_css`, `toggle_rule`, `delete_rule`, and `revert_rule` through its MCP stdio interface, with validated inputs and structured errors.

#### Scenario: Agent discovers rule tools
- **WHEN** an MCP client connects to the server over stdio and lists tools
- **THEN** all seven rule management tools are available with their required input fields

#### Scenario: Invalid tool input
- **WHEN** a tool call omits a required field or supplies an unsupported pattern type or invalid numeric value
- **THEN** the call fails with a useful validation error and does not modify any rule

### Requirement: Agents can list and read rules
`list_rules` SHALL return rule summaries, optionally restrict results to rules matching a supplied URL, and include disabled rules only when requested. `get_rule` SHALL return the complete requested rule, CSS, and revision metadata.

#### Scenario: List active matching rules
- **WHEN** an agent calls `list_rules` with a URL and does not request disabled rules
- **THEN** the result contains enabled, non-deleted matching rule summaries and omits disabled, deleted, and non-matching rules

#### Scenario: Include disabled rules
- **WHEN** an agent calls `list_rules` with `includeDisabled` set to true
- **THEN** disabled rules are included while deleted tombstones remain hidden

#### Scenario: Read an unknown rule
- **WHEN** an agent calls `get_rule` with an ID that has no active or deleted record
- **THEN** the call fails without changing stored state

### Requirement: Upsert creates and updates complete rules
`upsert_rule` SHALL create a rule when no ID is supplied or update the identified rule, preserving the validated rule contract and assigning monotonic version and update metadata.

#### Scenario: Create a rule with defaults
- **WHEN** an agent supplies a name, URL pattern, and CSS without optional creation fields
- **THEN** the server creates an enabled `urlpattern` rule with a generated unique ID and version 1

#### Scenario: Update an existing rule
- **WHEN** an agent upserts an existing rule ID with changed rule fields
- **THEN** the server preserves its identity, applies the supplied fields, increments its version, updates its timestamp, and records revision metadata

#### Scenario: Update a deleted rule
- **WHEN** an agent upserts an ID that currently has a deletion tombstone
- **THEN** the call fails rather than silently resurrecting the deleted rule

### Requirement: CSS patches are atomic and unambiguous
`patch_rule_css` SHALL normalize CRLF to LF and apply ordered exact search-and-replace patches only when every search block matches exactly once in the CSS being patched.

#### Scenario: Successful multi-part patch
- **WHEN** every requested search block occurs exactly once
- **THEN** all replacements are applied in order, a new version and revision are recorded, and matching pages receive the resulting CSS through synchronization

#### Scenario: One patch is ambiguous or absent
- **WHEN** any search block occurs zero times or more than once
- **THEN** the entire operation fails, identifies the failing patch index, and leaves the rule, version, history, and connected pages unchanged

#### Scenario: Windows line endings
- **WHEN** stored or supplied CSS contains CRLF line endings
- **THEN** matching and replacement use normalized LF content and the saved result contains LF line endings

### Requirement: Rule activation changes preserve identity
`toggle_rule` SHALL set the requested rule's `enabled` state, increment its version, and update its modification timestamp without changing its CSS or URL matching fields.

#### Scenario: Disable a matching rule
- **WHEN** an agent disables an enabled rule
- **THEN** the rule remains available to management tools but is no longer eligible for CSS injection

#### Scenario: Enable a disabled rule
- **WHEN** an agent enables a disabled non-deleted rule
- **THEN** the rule becomes eligible for matching and injection with its existing CSS and cascade settings

### Requirement: Deletion creates a tombstone
`delete_rule` SHALL mark the identified rule as deleted and remove its active stylesheet without discarding the deletion metadata needed for synchronization.

#### Scenario: Delete an existing rule
- **WHEN** an agent deletes an existing rule
- **THEN** the rule becomes ineligible for listing and injection, its active stylesheet is removed, and its tombstone is retained for other replicas

#### Scenario: Repeat a deletion
- **WHEN** an agent deletes an ID that is already tombstoned
- **THEN** the operation succeeds without recreating the rule or removing its tombstone

### Requirement: Reversion restores CSS as a new version
`revert_rule` SHALL restore CSS from the requested historical version, or from the immediately preceding available CSS revision when omitted, and SHALL save the restoration as a new monotonic rule version.

#### Scenario: Revert to a selected version
- **WHEN** an agent requests an available historical CSS version
- **THEN** that CSS becomes active, the rule version increases, and a revision records the restoration

#### Scenario: Revert without a version
- **WHEN** an agent omits the target version and a preceding CSS revision exists
- **THEN** the immediately preceding available CSS snapshot becomes active as a new version

#### Scenario: Reversion target is unavailable
- **WHEN** the requested revision does not exist or no preceding revision is available
- **THEN** the call fails without changing the current CSS, version, or history
