# Proposal

## Why

The repo ships no artifacts: CI builds and tests, but nothing is versioned, tagged, or downloadable. Users who want to try the extension or run the MCP server must clone the repo and build it themselves. We want a release pipeline where anyone can open the repo's releases page and download ready-to-use zips, with automated versioning and changelogs driven by the conventional commits we already write.

## What Changes

- Add a Release Please workflow that maintains a single lockstep release PR bumping all workspace package versions (extension, mcp-server, shared) plus a changelog, and cuts a `vX.Y.Z` tag and GitHub Release when it merges.
- Add a release build workflow that, on each published release, builds both packages and attaches their zips as release assets:
  - The extension zip (`redesign-anything-chrome-extension-X.Y.Z.zip`) is already produced by the existing Vite zip-pack build.
  - The MCP server gets a new release-only packaging step that bundles all dependencies into a single self-contained `index.js` and zips it, so the download runs with `node index.js` and no install step.
- Keep packages private (no npm publishing) — the GitHub Release page is the distribution channel.

## Capabilities

### New Capabilities

- `release-delivery`: The system cuts versioned releases from the main branch and publishes downloadable, runnable artifacts for the extension and the MCP server on each release.

### Modified Capabilities

(none — no existing capability's requirements change; existing extension and MCP server behavior is untouched.)

## Impact

- `.github/workflows/`: two new workflows (release-please automation, release build + asset upload); existing CI unchanged.
- `packages/mcp-server/scripts/`: new release packaging script (single-file esbuild bundle + zip); the existing dev build (`build.mjs` with external deps) stays as-is.
- `packages/extension/`: no packaging changes — the existing zip output is reused as the release asset.
- Version synchronization: one lockstep version across `packages/*/package.json` and the extension manifest; extension/MCP compatibility within a release is guaranteed since both zips build from the same commit.
- Repo process: contributors keep writing conventional commits; Release Please turns them into version bumps and changelog entries automatically.
