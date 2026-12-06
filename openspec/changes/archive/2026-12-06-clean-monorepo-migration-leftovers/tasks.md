# Tasks

## 1. Dependency manifests

- [x] 1.1 Add `"@redesign-anything/shared": "*"` and `"zod": "^4.6.7"` to the `dependencies` of `packages/extension/package.json`; keep the existing key order and formatting style
- [x] 1.2 Remove `zod` and `urlpattern-polyfill` from the root `package.json` `dependencies` and set the root `version` to `0.1.0`; verify `npm install` from the root exits clean and regenerates `package-lock.json`
- [x] 1.3 Run `npm ls @redesign-anything/shared` and verify the extension and the mcp-server both list a declared edge; run `npm run typecheck` from the root and verify all three projects pass
- [x] 1.4 Grep each workspace's `src` and `test` trees for bare package imports and verify every imported package is declared in that workspace's `package.json`; record any newly found undeclared import as a follow-up instead of expanding this change

## 2. Loud test discovery

- [x] 2.1 Remove `--passWithNoTests` from the `test` scripts of `packages/extension/package.json` and `packages/mcp-server/package.json`; run `npm test` from the root and verify every Vitest project discovers more than zero test files and passes

## 3. Extension display name

- [x] 3.1 Replace `name: pkg.name` with `name: "Redesign Anything"` in `packages/extension/manifest.config.ts`; run `npm run build --workspace @redesign-anything/extension` and verify the generated `packages/extension/dist/manifest.json` sets `name` to `Redesign Anything` and `check-build` still passes

## 4. Stale artifacts and configuration hygiene

- [x] 4.1 Delete the root `dist/` and `release/` directories; verify they no longer exist and `packages/extension/dist` and `packages/extension/release` remain untouched
- [x] 4.2 Remove the obsolete anchored `/dist` and `/release` block from `.gitignore`; verify `git check-ignore -v dist release packages/extension/dist` still resolves each path through the unanchored patterns and `git status` reports no change
- [x] 4.3 Remove the `files`, `exports`, and `types` fields from `packages/mcp-server/package.json` and keep `bin`; run `npm run build --workspace @redesign-anything/mcp-server` and verify `dist/index.js` is produced as before
- [x] 4.4 Remove the `!PLAN.md` entry from the `biome.json` `files.includes` list; verify `npm run check` from the root passes with no new findings

## 5. Full verification

- [x] 5.1 Run `npm install`, `npm run check`, `npm run typecheck`, `npm test`, and `npm run build` from the root in that order; verify each command passes, the built extension manifest shows `Redesign Anything`, and no root-level `dist/` or `release/` directory reappears

## 6. Test dependency declarations

The import audit in task 1.4 recorded two findings that belong in this change instead of a follow-up.

- [x] 6.1 Add `"vitest": "^5.1.0"` to the `devDependencies` of `packages/shared/package.json`, `packages/mcp-server/package.json`, and `packages/extension/package.json`; keep the root `vitest` devDependency; run `npm install` from the root and verify it exits clean, and run `npm ls vitest` and verify each of the three workspaces lists a declared edge
- [x] 6.2 Keep the `@redesign-anything/shared` by-package-name imports in `packages/shared/test` as Node self-references through the `exports` field (no manifest change, per design decision 10); run `npm test --workspace @redesign-anything/shared` and verify the suite passes unchanged
- [x] 6.3 Re-run `npm install`, `npm run check`, `npm run typecheck`, `npm test`, and `npm run build` from the root in that order; verify each command passes, all three Vitest projects still discover their tests, and the built extension manifest still shows `Redesign Anything`

## Workflow follow-up

- Archive the change after the verification passes and the review requirements are satisfied.
- The README update stays deferred to a later change, as agreed.
