# Proposal

## Why

The repository is still a single-package CRXJS demonstration, so it has no shared rule model or production CSS injection pipeline. Slice 1 establishes the workspace foundation and proves that saved redesign rules can reach a page before its first paint, remain active without an MCP server, and survive dynamic page changes.

## What Changes

- Restructure the repository into npm workspaces for `packages/shared`, `packages/mcp-server`, and `packages/extension`, with shared TypeScript, Biome, and Vitest configuration.
- Add validated `StyleRule` and `RuleRevision` schemas and a shared five-mode URL matcher.
- Add deterministic rule ordering by `(priority ?? 0, patternTier, urlPattern.length, id)` so matching rules have a stable CSS cascade.
- Configure the extension for HTTP and HTTPS content-script execution at `document_start` with the permissions needed by the injection lifecycle.
- Replace the demonstration content script with a lightweight injector that synchronously restores cached styles, reconciles rules from `chrome.storage.local`, honors per-origin pauses, protects injected style elements from DOM mutations, and handles SPA navigation.
- Add unit and integration-style tests for schemas, matching, ordering, cache reconciliation, paused origins, mutation recovery, and route changes.
- Keep MCP server behavior, live sync, inspection tools, and user-interface redesigns out of this slice; `packages/mcp-server` is a workspace placeholder only.

## Capabilities

### New Capabilities

- `style-rule-matching`: Defines persisted style-rule data, URL matching, disabled and deleted rule handling, and deterministic cascade ordering.
- `css-rule-injection`: Defines zero-FOUC restoration and reconciliation of matching CSS rules, origin pauses, cache updates, style-element protection, and SPA navigation behavior.

### Modified Capabilities

None.

## Impact

- **Repository layout:** the existing root extension sources and build configuration move under `packages/extension`; root scripts become workspace orchestration scripts.
- **Shared APIs:** new typed schemas, matcher, and priority exports become the contracts for later MCP server and extension slices.
- **Extension behavior:** the demonstration React content-script mount is removed; CSS injection works from local extension storage without a running MCP server.
- **Dependencies and tooling:** npm workspaces, Zod, Vitest, shared TypeScript project configuration, and workspace-aware Vite/CRXJS builds are introduced.
- **Local data:** `chrome.storage.local` stores rules and `pausedOrigins`; each HTTP(S) origin can hold a versioned `__redesign_anything_cache__` entry in `window.localStorage`.
