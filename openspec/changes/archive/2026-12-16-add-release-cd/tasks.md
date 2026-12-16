# Tasks

## 1. MCP server release packaging

- [x] 1.1 Add `packages/mcp-server/scripts/release-pack.mjs` that esbuilds `src/index.ts` with no package externals (Node builtins stay external), verifies the bundle starts, and zips it as `redesign-anything-mcp-<version>.zip` (version read from `package.json`), and verify locally: the zip extracts to a single `index.js` that starts with `node index.js` in a clean directory with no `node_modules`
- [x] 1.2 Smoke-test the bundled server end to end and verify an MCP handshake (initialize request) against it succeeds, confirming no dynamic import was missed by the bundler; if it fails, switch the pack script to the fallback shape (dist + `package.json` + install instructions) and update design.md's fallback note
- [x] 1.3 Add an npm script (e.g. `release:pack`) in `packages/mcp-server/package.json` that runs the pack script, and verify `npm run release:pack --workspace @redesign-anything/mcp-server` produces the versioned zip

## 2. Release Please workflow

- [x] 2.1 Add `.github/workflows/release-please.yml` using `googleapis/release-please-action` in manifest mode with `release-please-config.json` + `.release-please-manifest.json` (single root `.` release unit, `extra-files` bumping `packages/extension`, `packages/mcp-server`, `packages/shared` package.json/lockfile versions; single `vX.Y.Z` tag, one root changelog), authenticating with `secrets.RELEASE_PLEASE_TOKEN` so the created release triggers the asset workflow, with `contents: write`, `issues: write`, and `pull-requests: write` permissions, and verify the YAML parses and the action's inputs match its current documented schema
- [x] 2.2 Verify the manifest config keeps the extension zip name and manifest version in sync with the bumped version, by confirming the release PR produced by the first run bumps the root and all three `package.json` versions together

## 3. Release build workflow

- [x] 3.1 Add `.github/workflows/release-build.yml` triggered on `release: published`, which checks out the release tag, runs `npm ci`, builds the extension workspace (reusing its existing zip output) and runs the MCP server pack script, then uploads both zips as release assets with `contents: write` permission, and verify the YAML parses and the upload step uses an existing, maintained upload action
- [x] 3.2 Confirm the workflow gates on CI health (build only when the tagged commit's CI passed), or document in design.md why the release build's own build step is sufficient verification

## 4. Integration verification

- [x] 4.1 After merging, let Release Please open the first release PR, merge it, and verify the published `vX.Y.Z` GitHub Release exists with both zip assets attached
- [x] 4.2 Download both zips from the release page in a clean environment and verify the extension zip loads into Chrome with manifest version `X.Y.Z`, and the MCP server zip runs with `node index.js` and answers an MCP handshake

## Workflow follow-up

- Archive the change once the first real release (task 4.1) is published and verified.
- Verify the archived result.
