# Tasks

## 1. Shared package identifiers

- [x] 1.1 Rename the `disableRedesign` browser RPC parameter to `disableRestyle` in `packages/shared/src/browser.ts` (schema, defaults, and doc comments) and update `packages/shared` tests and source that reference it, verifying `npm test --workspace @restyle-anything/shared` passes once the workspace rename in group 4 lands (run against the current scope name before then)
- [x] 1.2 Sweep remaining `redesign` tokens in `packages/shared/src` and `packages/shared/test` per the design mapping table (no external strings exist in this package beyond the RPC parameter), verifying `rg -n -i redesign packages/shared` returns no matches

## 2. Extension package

- [x] 2.1 Set the manifest display name to `Restyle Anything` in `packages/extension/manifest.config.ts` and verify the built `dist/manifest.json` reports `name: "Restyle Anything"`
- [x] 2.2 Rename the injector identifiers in `packages/extension/src/content`: `__redesign_anything_cache__` → `__restyle_anything_cache__`, `data-redesign-id` → `data-restyle-id`, floating-toggle `data-redesign-anything-*` attributes, and `redesign-anything:*` window events, updating `cache.ts`, `injector.ts`, `floating-controls.ts`, `control-state.ts`, `startup.ts`, `messages.ts`, `views/*` and their tests, verifying the content test suite passes (`npm test --workspace <extension package>`, see group 4 for the new scope name)
- [x] 2.3 Update the `disableRedesign`/`disableRestyle` handling in `packages/extension/src/background/screenshot-service.ts` and related dispatch/user-control code and tests, verifying the background test suite passes
- [x] 2.4 Update remaining `redesign` tokens in `packages/extension/src` (popup, sidepanel, user-control, background), `packages/extension/vite.config.ts` release zip name (`restyle-anything-chrome-extension-<version>.zip`), and the SVG titles/descriptions in `packages/extension/public/*.svg`, verifying `rg -n -i redesign packages/extension` returns no matches and the full extension workspace test suite passes

## 3. MCP server package

- [x] 3.1 Rename the MCP server name to `restyle-anything` in `packages/mcp-server/src/server.ts` (server info and tool descriptions) and the bin to `restyle-anything-mcp` in `packages/mcp-server/package.json`, verifying the server tests that assert the announced name pass
- [x] 3.2 Change the default data directory to `~/.restyle-anything/` and the env override to `RESTYLE_DATA_DIR` in `packages/mcp-server/src/storage.ts` (and any CLI/docs strings that mention them), with no read or migration of `~/.redesign-anything/`, verifying `storage.test.ts` and `cli.test.ts` cover the new default and env var
- [x] 3.3 Update `packages/mcp-server/scripts/release-pack.mjs` to produce `restyle-anything-mcp-<version>.zip` (including temp-dir prefixes and the server-name assertion it checks), verifying `npm run release:pack` in that workspace emits the new zip name
- [x] 3.4 Sweep remaining `redesign` tokens in `packages/mcp-server/src` and `packages/mcp-server/test` per the mapping table, verifying `rg -n -i redesign packages/mcp-server` returns no matches and the full mcp-server test suite passes

## 4. Workspace metadata and lockfile

- [x] 4.1 Rename the root package to `restyle-anything-extension`, the workspace packages to `@restyle-anything/extension|shared|mcp-server`, and every cross-reference (root scripts, workspace deps, description) in `package.json` and the three workspace `package.json` files
- [x] 4.2 Regenerate the lockfile with `npm install` and verify `npm ls --workspaces` resolves all three `@restyle-anything/*` packages with no stale `@redesign-anything` entries in `package-lock.json`

## 5. Release automation

- [x] 5.1 Update `.github/workflows/release-build.yml` to reference the new workspace scopes and assert/upload `restyle-anything-chrome-extension-<version>.zip` and `restyle-anything-mcp-<version>.zip`, verifying the `test -f` asset-name checks match the names produced in tasks 2.4 and 3.3
- [x] 5.2 Run a full workspace build and confirm the release paths produce both new zip names from a clean `dist/`, verifying the extension zip's manifest carries `Restyle Anything`

## 6. Verification skill

- [x] 6.1 Rename `.agents/skills/verify-redesign-anything` to `.agents/skills/verify-restyle-anything` and update `SKILL.md` (frontmatter `name`, headings, prose, script paths) plus the `verify-redesign-anything` references in `.gitignore` and `skills-lock.json`, verifying `skills-lock.json` reflects the new skill id
- [x] 6.2 Update the skill's scripts and fixtures to the new identifiers — server-name assertion (`restyle-anything`), the `Redesign Anything MCP server storage:` readiness line, `data-restyle-id` probes, `__restyle_anything_cache__`, `data-restyle-anything-floating-toggle` in `fixtures/page.html`, and temp/data-dir prefixes — verifying `node .agents/skills/verify-restyle-anything/scripts/doctor.mjs` prints `"verdict": "ready to drive"`
- [x] 6.3 Drive the extension end-to-end with the renamed skill (server, fixture page, Chrome) and verify rule creation, CSS injection under `data-restyle-id`, screenshot capture with `disableRestyle`, reload persistence via the new cache key, and offline behavior all pass

## 7. Documentation

- [x] 7.1 Update `README.md`: title, tagline, badge URLs, clone instructions to `lucasbnunes/restyle-anything`, MCP config snippet (server key `restyle-anything`, new package paths), the data-directory table (`~/.restyle-anything/`, `RESTYLE_DATA_DIR`), and a short breaking-change note that the old directory is ignored rather than migrated, verifying every README command/snippet matches the new names by following them as written
- [x] 7.2 Verify `rg -n -i redesign --glob "!node_modules" --glob "!CHANGELOG.md" --glob "!openspec/**"` at the repo root returns no matches outside the excluded history files

## 8. Integration verification

- [x] 8.1 Run the complete workspace verification (typecheck, lint, all tests, build) and verify a fresh clone walkthrough: `npm install` → build → load the unpacked extension shows `Restyle Anything`, the server starts with the new default data dir, and an agent session restyles a page end-to-end
