# Design

## Context

See `proposal.md` - Why. The monorepo has three workspaces, a root-only Vitest project config, and TypeScript project references. All pipelines pass today; every fix in this change is a manifest, artifact, or configuration correction. The extension bundles `@redesign-anything/shared` from source through its `exports` field, and `tsc -b` builds shared declarations through project references. The `mcp-server` bundles shared with esbuild (`scripts/build.mjs`) and keeps Node dependencies external. Both patterns depend on the npm workspace symlink for `@redesign-anything/shared`, which today resolves for the extension only through hoisting.

## Goals / Non-Goals

**Goals:**

- Every workspace package resolves each import through a declared dependency.
- The root `package.json` owns tooling only, no runtime dependencies.
- No pre-migration build output remains anywhere outside `packages/*/dist` and `packages/extension/release`.
- The extension display name is a deliberate product value, decoupled from the npm package name.
- A test-discovery regression fails the test command instead of passing silently.

**Non-Goals:**

- No runtime code changes. Source files stay untouched except `manifest.config.ts`.
- No README or documentation update; a later change owns it.
- No publishing setup: all packages stay `private`.
- No test additions or moves; only the test script flags and the `vitest` devDependency declarations change.

## Decisions

### 1. Declare the extension's real dependencies

Add `@redesign-anything/shared: "*"` and `zod: "^4.6.7"` to `packages/extension/package.json` `dependencies`. The `*` range matches the existing `mcp-server` declaration for a workspace-internal package; the zod range matches `shared`.

Alternatives considered: re-export the two zod usages through `@redesign-anything/shared` so the extension never imports zod directly. Rejected: it adds API surface to `shared` only to hide a manifest mistake, and both files build local schemas that belong to the extension.

### 2. Remove the root runtime dependencies

After decision 1, no workspace needs the root `zod` or `urlpattern-polyfill` entries. `npm install` regenerates `package-lock.json`; the root keeps only the dev tooling (`@biomejs/biome`, `typescript`, `vitest`) that the root config files use.

### 3. Delete the stale root build output

Remove the root `dist/` and `release/` directories from disk. They are gitignored, so a fresh clone is unaffected; only this working copy carries the risk of loading or shipping a stale extension. Rollback needs nothing: both are regenerable build outputs.

### 4. Simplify `.gitignore`

Remove the "Obsolete root build output" block (the anchored `/dist` and `/release` lines). The unanchored `dist` and `release` patterns already cover every location, including the root. The workspace-specific `packages/extension/dist` and `packages/extension/release` lines stay: they document where the extension output lives, even though the unanchored patterns also match them.

### 5. Trim the `mcp-server` package manifest

Remove `files`, `exports`, and `types` from `packages/mcp-server/package.json`. The package is private, so publish metadata is dead weight, and `exports`/`types` point at TypeScript source, which would mislead any resolver that tries to consume them. Keep `bin` pointing at `./dist/index.js`: it records the CLI entry that the build produces, and it costs nothing.

### 6. Make test discovery loud

Remove `--passWithNoTests` from the `extension` and `mcp-server` test scripts. Both suites now hold real tests (485 and 138), and `shared` (334) never had the flag. Alternative considered: add the flag to `shared` for uniformity. Rejected: the flag converts a broken include glob into a silent pass, which is the exact class of regression this change removes.

### 7. Hard-code the display name

Set `name: "Redesign Anything"` directly in `packages/extension/manifest.config.ts`. The `description` keeps coming from `package.json`. Alternative considered: a `displayName` field in the extension `package.json`. Rejected: one consumer, one literal; a field invites drift between two files that nothing keeps in sync.

### 8. Align the root package version

Set the root `package.json` version to `0.1.0`, the version all three workspaces use. The `1.0.0` value predates the migration and names the stale root zip in finding 3.

### 9. Declare `vitest` in every workspace with test files

Add `vitest` to the `devDependencies` of `shared`, `mcp-server`, and `extension`, at the root's range (`^5.1.0`). Every workspace test tree imports `vitest` directly, so each manifest must declare it; before this change the imports resolved only through the root hoisting, the same defect class this change removes. The root keeps its `vitest` devDependency because the root `vitest.config.ts` imports `vitest/config`.

Alternatives considered: move `vitest.config.ts` into each workspace and drop the root devDependency. Rejected: the single root project config is a deliberate migration design; this change fixes manifest accuracy, not configuration layout.

### 10. Keep the `shared` test self-imports

The `packages/shared/test` files import `@redesign-anything/shared` by package name from inside the package itself. Node resolves such a specifier as a self-reference through the package's own `exports` field; no dependency declaration exists or is needed for that mechanism. The implementer follow-up that called this a hoisting reliance was incorrect, and the by-name imports stay unchanged.

Alternatives considered: add `@redesign-anything/shared` to the package's own `dependencies`. Rejected: a self-dependency is not the Node self-reference mechanism and only adds install noise. Switch the test imports to relative paths. Rejected: by-name imports exercise the same resolution every consumer uses, which is what the package-level tests are for.

## Risks / Trade-offs

- [The import audit missed an undeclared import in a workspace] → After the manifest changes, run `npm install`, `npm run typecheck`, `npm test`, and `npm run build` from the root. A missing declaration fails typecheck or build immediately. Also grep each workspace `src` for bare package imports and compare against its `package.json`.
- [Removing `--passWithNoTests` fails a future workspace that legitimately has no tests] → That failure is the wanted signal: it asks for a deliberate decision, not a silent pass.
- [The manifest name change makes the rebuilt extension look like a different item in `chrome://extensions`] → The extension ID is stable (same key and origin); only the display name changes. Existing installs keep their rules and storage.

## Migration Plan

One sequential implementation pass; no runtime migration. Rollback: `git revert` of the manifest and config edits; deleted root directories are build artifacts and regenerate on demand.

## Open Questions

None.
