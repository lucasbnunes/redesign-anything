# Design

## Context

CI already runs lint, typecheck, tests, and a full workspace build on every push and PR (`.github/workflows/ci.yml`). The extension build already produces a versioned zip (`release/crx-extension-<version>.zip`) via `vite-plugin-zip-pack`, with the version flowing from `package.json` into both the zip name and the manifest (`manifest.config.ts`). The MCP server builds `dist/index.js` with esbuild but keeps `chokidar`, `ws`, `zod`, and `@modelcontextprotocol/sdk` external, so its output is not standalone. Commit history is already conventional-commits with package-name scopes (`feat(extension):`, `fix(mcp-server):`), which is the input contract for Release Please. All three workspaces are private and at `0.1.0`; nothing is published to npm, and the GitHub Releases page is the intended distribution channel.

## Goals / Non-Goals

**Goals:**

- Lockstep versioning across all three workspaces, driven by Release Please's manifest mode with a single root release unit: one release PR, one `vX.Y.Z` tag, one GitHub Release, one root changelog.
- Attach both zips (extension + MCP server) to each GitHub Release, built from the tagged commit.
- Make the MCP server zip runnable with `node index.js` and no install step.

**Non-Goals:**

- Publishing anything to npm or the Chrome Web Store.
- Per-package (independent) versioning — deliberately rejected for now; Release Please's manifest config can be migrated to it later if the MCP server is ever published separately.
- Signing the extension zip; consumers load it as an unpacked extension.
- Any change to local dev builds: `packages/mcp-server/scripts/build.mjs` keeps its externals.

## Decisions

### 1. Release Please single root release unit with `extra-files` version sync

Use `googleapis/release-please-action` in manifest mode with a single root package (`.`) configured as `release-type: node`, and `extra-files` entries that bump the `version` fields in `packages/extension/package.json`, `packages/mcp-server/package.json`, `packages/shared/package.json`, plus their workspace entries in the root `package-lock.json`. The root unit owns the single `vX.Y.Z` tag, the root `CHANGELOG.md`, and the GitHub Release.

- **Why:** one lockstep version avoids extension/MCP compatibility matrices (the two are coupled at runtime; both zips should always ship from the same commit), and one release entry with both zips matches the "open the repo and download" distribution model. Release Please's root `node` strategy reliably produces one bare `vX.Y.Z` tag and one root changelog, while `extra-files` keeps every workspace `package.json` and lockfile entry at the same version regardless of which path a commit touched.
- **Why not `linked-versions`:** `release-please-action@v5.0.3` bundles release-please 17.12.0, where `linked-versions` and `include-component-in-tag: false` do not work together (the plugin calls `strategy.getComponent()`, which returns empty when component prefixes are disabled, so the group is silently skipped; with prefixes enabled, tags are per-package instead of `vX.Y.Z`). A root release unit with `extra-files` achieves the same lockstep guarantee without that buggy combination.
- **Alternatives:** independent per-package versions (rejected — nothing is published to npm, so no consumer needs per-package semver; it also splits the two artifacts across separate releases); a hand-rolled version-bump script (rejected — reimplements changelog generation and conventional-commit parsing that Release Please already provides); `linked-versions` manifest packages (rejected — incompatible with the required bare single tag and one root changelog in the current release-please version).

### 2. Release build triggered by the `release: published` event

A second workflow (`.github/workflows/release-build.yml`) fires on GitHub Release publication. Release Please creates the release when the release PR merges; the build workflow then checks out the tag, builds both packages, and uploads the zips as release assets.

- **Why:** the release event is the single source of truth — it fires exactly once per release, carries the tag, and no tag-prefix parsing is needed (there is only one tag series, `vX.Y.Z`).
- **Token requirement:** GitHub suppresses workflow runs triggered by events created with the built-in `GITHUB_TOKEN`. For `release: published` to fire, the Release Please workflow must act with a personal access token secret (`RELEASE_PLEASE_TOKEN`, or a GitHub App token); using the default token would create the release without ever triggering the asset build. The repo also needs "Allow GitHub Actions to create and approve pull requests" enabled under Settings → Actions → General (or the equivalent API setting).
- **CI health:** the release build does not gate on an external CI check run for the tagged commit; its own verification is sufficient. It runs on a clean checkout of the exact tag commit, installs from the lockfile (`npm ci`), runs the extension's full build (typecheck + Vite build + `check-build` contract check), and runs the MCP server's release pack script (which bundles and performs a live MCP `initialize`/`tools/list` handshake). Any failure fails the workflow loudly, leaving the release without assets until re-run rather than publishing a broken artifact.
- **Alternatives:** triggering on `push: tags: ['v*']` (equivalent but decoupled from the release object, requiring an extra API call to find/attach to the release); building and uploading from inside the Release Please workflow (couples release cutting with artifact building; a build failure would leave a broken release either way, and separate workflows keep permissions scoped — release-please needs `contents: write`, `issues: write`, and `pull-requests: write`, the build workflow needs `contents: write` only).

### 3. MCP server shipped as a single-file bundle

A new release-only packaging script (e.g. `packages/mcp-server/scripts/release-pack.mjs`) runs an esbuild pass with the same entry point but no externals (Node builtins stay external), producing a self-contained `index.js`, then zips it as `redesign-anything-mcp-<version>.zip`.

- **Why:** every external in the dev build is pure JavaScript with no native addons, so bundling is safe, and "unzip, run `node index.js`" is the best download experience for an MCP server — an MCP client config points straight at one file with no install step.
- **Alternatives:** zip `dist/` + `package.json` + install instructions (rejected as primary — requires network at install time and more user steps; kept as fallback if bundling proves fragile).

### 4. Reuse the existing extension zip unchanged

The release build runs the extension's existing `npm run build`; the zip-pack output `release/crx-extension-<version>.zip` is uploaded as-is.

- **Why:** the machinery already exists, its name and manifest version already track `package.json`, which Release Please bumps.
- **Note:** the asset name `crx-extension-<version>.zip` is less descriptive than `redesign-anything-…`, but renaming is cosmetic and can happen anytime without breaking anything.

## Risks / Trade-offs

- [MCP SDK dynamic imports that esbuild can't statically follow] → The release-pack script always smoke-tests the generated bundle in an isolated directory (`node index.js` starts and answers an MCP initialize + tools/list handshake) before writing the zip; a bundling gap fails packaging. If it ever proves fragile, fall back to the dist + `package.json` + install-instructions zip, a contained change to the pack script only. (Verified working: the single-file bundle answers the handshake with all 12 tools.)
- [Release published without assets if the build workflow fails] → The release-build workflow should upload assets as its final step and fail loudly (GitHub marks the workflow run failed); the release notes exist without zips until a re-run. Optionally, the release-please config can be revisited to build assets before publishing, but this is accepted for now since notes-without-assets is recoverable by re-running the workflow.
- [Conventional commit discipline is now load-bearing] → Commits that don't follow the convention (or use unknown scopes) are silently ignored by Release Please. Mitigation: the existing commit habits already comply; a commitlint hook could be added later if discipline slips.
- [Generated changelog conflicts with Biome formatting] → Release Please writes `CHANGELOG.md` markdown with blank-line spacing that Biome's formatter rewrites, which failed CI on the first release PR. Mitigation: `!CHANGELOG.md` is excluded in `biome.json` `files.includes`, since the changelog is generated content.
- [First release bootstrap] → Release Please derives the next version from the existing `0.1.0` in each package.json; the first release PR may bundle a large changelog if accumulated history predates the config. Acceptable; can be tuned with `release-as` if the first version should be pinned.

## Migration Plan

1. Add the two workflows, Release Please manifest config, and the release-pack script; no existing files change behavior.
2. One-time repo setup: create a PAT with repository contents, issues, and pull requests write access, save it as the `RELEASE_PLEASE_TOKEN` Actions secret, and enable "Allow GitHub Actions to create and approve pull requests" under Settings → Actions → General.
3. Merging the change itself will trigger Release Please; the first release PR bumps the root package plus all workspace `package.json`/lockfile versions together (e.g. `feat` history → `v0.2.0`).
4. Rollback: delete both workflow files and the Release Please config files; nothing else depends on them. Releases already cut stay published.
