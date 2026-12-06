# Spec Delta

## MODIFIED Requirements

### Requirement: MCP rule tools are available over stdio
The server SHALL expose `list_rules`, `get_rule`, `upsert_rule`, `patch_rule_css`, `toggle_rule`, `delete_rule`, `revert_rule`, and `preview_rule` through its MCP stdio interface, with validated inputs and structured errors.

#### Scenario: Agent discovers rule tools
- **WHEN** an MCP client connects to the server over stdio and lists tools
- **THEN** all eight rule management tools are available with their required input fields

#### Scenario: Invalid tool input
- **WHEN** a tool call omits a required field or supplies an unsupported pattern type or invalid numeric value
- **THEN** the call fails with a useful validation error and does not modify any rule

## ADDED Requirements

### Requirement: Agents can preview CSS without committing
`preview_rule` SHALL set an ephemeral CSS preview for an existing, non-deleted rule, record the rule's current committed version as the preview's base version, and return the rule identity with that base version, without changing the stored rule's CSS, version, revision history, or update timestamp.

#### Scenario: Preview an existing rule
- **WHEN** an agent calls `preview_rule` with the ID of an existing rule and candidate CSS while an extension client is connected
- **THEN** the call succeeds and reports the rule ID and the committed version the preview is based on, and the stored rule's version, revisions, and timestamp are unchanged

#### Scenario: Repeated previews replace each other
- **WHEN** an agent calls `preview_rule` several times in a row for the same rule with different CSS
- **THEN** each call replaces the previous preview, no rule version or revision is created, and matching open pages show the latest preview CSS

#### Scenario: Preview targets an unknown rule
- **WHEN** an agent calls `preview_rule` with an ID that has no active or deleted record
- **THEN** the call fails with a structured error and no preview is created

#### Scenario: Preview targets a deleted rule
- **WHEN** an agent calls `preview_rule` for an ID that currently has a deletion tombstone
- **THEN** the call fails with a structured error and no preview is created

#### Scenario: Commit supersedes an active preview
- **WHEN** an agent commits new CSS for a rule while a preview of that rule is active
- **THEN** the stored rule advances to a new version and the stale preview no longer applies to open pages

### Requirement: Previews can be cleared
`preview_rule` SHALL remove the active preview for the identified rule so matching open pages return to their committed CSS, without changing rule state; clearing SHALL succeed when no preview is active.

#### Scenario: Clear an active preview
- **WHEN** an agent calls `preview_rule` with the clear action for a rule with an active preview
- **THEN** matching open pages return to the committed CSS and the stored rule is unchanged

#### Scenario: Clear without an active preview
- **WHEN** an agent calls `preview_rule` with the clear action for a rule that has no active preview
- **THEN** the call succeeds without changing rule or preview state

### Requirement: Previews require a connected extension
`preview_rule` SHALL return a structured error when no extension client is connected to the leader, and the server SHALL NOT persist preview content on disk.

#### Scenario: No extension is connected
- **WHEN** an agent calls `preview_rule` while no extension client is connected to the leader
- **THEN** the call fails with a structured error that names the missing extension connection and no preview content is stored

#### Scenario: Server restarts with previews active in the extension
- **WHEN** the server process restarts while extension pages still hold an active preview entry
- **THEN** the server holds no preview record, and handshake reconciliation transfers committed rules only
