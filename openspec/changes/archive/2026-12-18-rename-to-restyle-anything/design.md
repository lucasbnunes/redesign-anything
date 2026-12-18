# Design

## Context

The "Redesign Anything" brand appears in three layers with different blast radii (see proposal.md for motivation): user-visible branding, external technical identifiers (npm scope, data directory, env var, storage keys, DOM attributes, MCP tool parameter), and repository references. Roughly 100 live files carry the old name — concentrated in `packages/extension` content scripts (attributes, cache key, window events), `packages/mcp-server` (server name, storage defaults, env var, release packing), `packages/shared` (RPC schemas), workspace metadata, the README, the release workflow, and the `.agents/skills/verify-redesign-anything` skill whose scripts and probes hard-code every identifier. `CHANGELOG.md` and `openspec/changes/archive/` are historical records that already carry the name legitimately.

## Goals / Non-Goals

**Goals:**

- One coherent post-rename state: every live occurrence of the old brand in source, tests, scripts, workspace metadata, release tooling, agent skill, and docs reads "Restyle Anything" / `restyle-anything` under a single mechanical mapping.
- The four spec deltas in this change define the complete externally observable contract change (display name, data directory + env var, cache key + style attribute, `disableRestyle` parameter).

**Non-Goals:**

- No data migration from `~/.redesign-anything/` (decided; the legacy directory is simply ignored and left in place).
- No cleanup shim for in-page artifacts written by a previous extension version (see Decisions).
- No rewrite of ordinary descriptive prose that uses "redesign" as an English word in unchanged spec requirements or OpenSpec capability directory names (e.g. `in-page-redesign-controls`) — those describe function, not brand, and renaming them is spec reorganization churn that can happen separately if desired.
- No edits to `CHANGELOG.md`, `openspec/changes/archive/`, or git history.
- No Chrome Web Store listing work (the extension is not published there).

## Decisions

### 1. Mechanical, case-preserving mapping applied as a sweep

The rename is defined once and applied everywhere, so review is a diff-reading exercise rather than per-file judgment:

| Old | New |
| --- | --- |
| `Redesign Anything` | `Restyle Anything` |
| `redesign-anything` / `.redesign-anything` | `restyle-anything` / `.restyle-anything` |
| `@redesign-anything/*` | `@restyle-anything/*` |
| `redesign-anything-mcp` (bin) | `restyle-anything-mcp` |
| `redesign-anything-extension` (root package) | `restyle-anything-extension` |
| `REDESIGN_DATA_DIR` | `RESTYLE_DATA_DIR` |
| `__redesign_anything_cache__` | `__restyle_anything_cache__` |
| `data-redesign-id` | `data-restyle-id` |
| `data-redesign-anything-*` | `data-restyle-anything-*` |
| `redesign-anything:*` (page window events) | `restyle-anything:*` |
| `disableRedesign` | `disableRestyle` |
| `redesignAnything` / other camelCase forms | `restyleAnything` / matching camelCase form |
| `redesignAnythingStorage` / other storage keys mirroring the brand | matching `restyleAnything*` form |

*Rationale:* a lookup-table rename removes ambiguity about which occurrences are intentional and makes a final `rg -i redesign` audit meaningful — after the sweep, the only acceptable hits are `CHANGELOG.md` and `openspec/changes/archive/`. *Alternative considered:* renaming only externally visible strings and leaving internal code identifiers — rejected because it leaves the codebase half-renamed and forces every future reader to wonder which name is authoritative.

### 2. Layered implementation order

Rename bottom-up so the tree is consistent at each step and type errors surface early:

1. `packages/shared` (schemas, `disableRestyle` in the browser RPC) — everything else depends on it.
2. `packages/extension` then `packages/mcp-server` source + tests (identifiers, server name, storage defaults).
3. Workspace metadata (root + three `package.json` files), then regenerate `package-lock.json` with `npm install` so lockfile and `node_modules` workspace links follow the new scope.
4. Build/release tooling (`vite.config.ts`, `release-pack.mjs`, `.github/workflows/release-build.yml`).
5. The verification skill (directory rename plus its scripts, probes, fixtures, `SKILL.md` frontmatter, and the `.gitignore` / `skills-lock.json` lines referencing the old directory name).
6. Docs (`README.md` — title, badges, clone URL, MCP config snippet, data-directory table).

### 3. Legacy in-page state is ignored, not cleaned up

After the update, a page that was visited by the old version may still hold a `__redesign_anything_cache__` localStorage entry and (until reload) `<style data-redesign-id>` elements. The new injector reads and writes only the new key and manages only `data-restyle-id` elements, so stale artifacts vanish on the next navigation and the stale cache entry is simply never read again. *Rationale:* a removal shim would add permanent code for a one-transition edge case; a page reload already clears the DOM state. *Alternative considered:* a one-time migration that deletes the old localStorage key — rejected as code that must live forever for a single release's benefit.

### 4. MCP surface changes are hard breaks

The MCP server announces itself as `restyle-anything`, and `capture_screenshot` exposes `disableRestyle` with no alias for `disableRedesign`. *Rationale:* aliases would keep the old brand alive in the tool schema and in agent prompts; the user accepted the break. The README's MCP config snippet is the migration guide for consumers: new server name, new key, same command path (the bin and dist path change only via the npm scope).

### 5. Repository rename is two-phase

In-repo references (README clone URL and CI badge, git remote instructions) move to `lucasbnunes/restyle-anything` in this change. The actual GitHub rename is a manual owner step recorded in tasks; GitHub then serves redirects from the old URL, so no in-repo change depends on it landing first.

## Risks / Trade-offs

- [A rename this wide misses an occurrence] → The final task runs `rg -i redesign` over the repo and accepts only `CHANGELOG.md` and `openspec/changes/archive/` hits; the verification skill's doctor/probe scripts also fail loudly when hard-coded identifiers drift, since they assert the server name line and probe `data-restyle-id` / `__restyle_anything_cache__`.
- [`package-lock.json` and workspace symlinks go stale after the npm scope rename] → Regenerate the lockfile with `npm install` and run the full workspace verification (`build`, `test`) in the same task.
- [Existing MCP client configs and scripts using the old server name, data dir, or `disableRedesign` break] → Accepted breaking change per the proposal; the README documents the new names and the old directory's fate in one place.
- [Release automation zip-name assertion fails if workflow and `release-pack.mjs`/`vite.config.ts` drift] → One task updates all three together and asserts the new asset names, matching the existing release-build workflow's `test -f` checks.

## Migration Plan

Single PR containing the whole sweep (source, tests, metadata, lockfile, tooling, skill, docs). Rollback is a revert of that commit; no runtime state needs unwinding because no migration of old data occurs. After merge, the owner renames the GitHub repository; GitHub redirects keep old clone URLs working for git clients.
