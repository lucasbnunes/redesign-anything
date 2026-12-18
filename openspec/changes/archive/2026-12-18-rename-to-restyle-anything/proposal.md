# Proposal

## Why

The product is being renamed from "Redesign Anything" to "Restyle Anything" to better match what it actually does — agents restyle pages through CSS rules — and to give the project a consistent identity across the extension, the MCP server, storage locations, and the repository. Today the old name leaks into every layer (manifest display name, npm scope `@redesign-anything/*`, data directory `~/.redesign-anything/`, DOM attributes, tool parameters, release artifact names), so the rename must be deliberate and complete rather than a surface-level title swap.

## What Changes

- **BREAKING** Rename every user-visible brand surface: extension manifest display name becomes `Restyle Anything`, README title/description, Popup and Side Panel headers, and the MCP server name (`redesign-anything` → `restyle-anything`).
- **BREAKING** Rename external technical identifiers:
  - npm workspace packages `@redesign-anything/*` → `@restyle-anything/*`, root package name, and the `redesign-anything-mcp` bin.
  - MCP server data directory `~/.redesign-anything/` → `~/.restyle-anything/` and env override `REDESIGN_DATA_DIR` → `RESTYLE_DATA_DIR` (the `--data-dir` flag is unchanged).
  - Content-script cache key `__redesign_anything_cache__` → `__restyle_anything_cache__` and injected style attribute `data-redesign-id` → `data-restyle-id`.
  - Floating-toggle DOM attributes (`data-redesign-anything-*`) and page window events (`redesign-anything:*`).
  - `capture_screenshot` tool parameter `disableRedesign` → `disableRestyle`.
- **BREAKING** No data migration: the server does not read or migrate the old `~/.redesign-anything/` directory; existing rules there are orphaned. Accepted because there are no real users to preserve yet.
- Release artifact names become `restyle-anything-chrome-extension-<version>.zip` and `restyle-anything-mcp-<version>.zip`.
- Update all in-repo references to the GitHub repository (`lucasbnunes/redesign-anything` → `lucasbnunes/restyle-anything`): README clone instructions and badges. The GitHub-side repo rename itself is a manual step performed by the owner.
- Rename the verification skill (`.agents/skills/verify-redesign-anything` → `verify-restyle-anything`) and update its scripts and probes, which hard-code the old identifiers.
- Historical records (`CHANGELOG.md`, `openspec/changes/archive/`) are not rewritten.

## Capabilities

### New Capabilities

_None — the rename changes identities, not behaviors._

### Modified Capabilities

- `extension-identity`: the manifest display name requirement changes from `Redesign Anything` to `Restyle Anything`, and the package-name-independence scenario now references the renamed workspace package.
- `rule-persistence`: the default data directory requirement changes from `~/.redesign-anything/` with `REDESIGN_DATA_DIR` override to `~/.restyle-anything/` with `RESTYLE_DATA_DIR` override, with no migration from the old directory.
- `css-rule-injection`: the startup cache requirement changes from the `__redesign_anything_cache__` localStorage entry and `<style data-redesign-id="...">` elements to their `restyle` equivalents.
- `browser-screenshot-capture`: the `capture_screenshot` tool schema changes the `disableRedesign` parameter to `disableRestyle`, with the same suppression semantics.

## Impact

- **Extension package** (`packages/extension`): manifest config, all content scripts (cache key, style attributes, floating-toggle attributes, window events), background services, popup/sidepanel surfaces, tests, and the release zip name in `vite.config.ts`.
- **MCP server package** (`packages/mcp-server`): server name, storage default directory and env var, CLI, screenshots tool schema, release pack script, and tests.
- **Shared package** (`packages/shared`): the `disableRedesign`/`disableRestyle` browser RPC schema and internal naming, plus tests.
- **Workspace metadata**: root `package.json`, all three workspace `package.json` names and cross-references, regenerated `package-lock.json`.
- **Docs and automation**: `README.md` (title, badges, clone URL, MCP config snippet, data-directory table), release workflow asset names in `.github/workflows/release-build.yml`.
- **Agent tooling**: the `.agents/skills/verify-redesign-anything` skill (folder name, SKILL.md, scripts, fixtures) and `.gitignore`/`skills-lock.json` entries that reference it.
- **Consumers of the MCP server**: existing client config snippets and any scripts referencing the old server name, data directory, or `disableRedesign` parameter break and must be updated — acceptable per the breaking-change decision above.
- **Not affected**: `openspec/changes/archive/` and `CHANGELOG.md` (historical records), the GitHub-side repo rename (manual owner action), and Chrome extension identity internals other than the display name.
