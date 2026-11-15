# Tasks

## 1. Establish and migrate the workspaces

- [x] 1.1 Create the `packages/shared`, `packages/mcp-server`, and `packages/extension` package manifests, root npm workspace configuration, `tsconfig.base.json`, project references, and root Vitest projects; run `npm install` and verify all three workspaces are listed and their TypeScript projects resolve.
- [x] 1.2 Move the existing CRXJS manifest, Vite config, public assets, and source tree into `packages/extension`, update package-relative imports and root build/dev/check scripts, retain an MCP placeholder without runtime behavior, and verify `npm run build` produces the unmigrated template UI in `packages/extension/dist`.
- [x] 1.3 Replace the template README setup and structure sections with workspace commands, package boundaries, test instructions, and the new unpacked-extension path; verify each documented root command resolves successfully.

## 2. Implement shared rule contracts and selection

- [x] 2.1 Implement Zod `RuleRevision` and `StyleRule` schemas with inferred exports and all required, optional, timestamp, version, and 20-revision constraints; add schema unit tests and verify valid fixtures, malformed records, unsupported pattern types, nonfinite numbers, and excess revisions pass or fail as specified.
- [x] 2.2 Implement exact, prefix, glob, URLPattern, and regex matching with a runtime-compatible URLPattern fallback and non-throwing invalid-pattern behavior; add URL matcher unit tests for every spec scenario and verify the shared matcher test suite passes in Node.
- [x] 2.3 Implement active-rule filtering and the four-part deterministic cascade comparator without mutating input arrays; add tests for disabled/deleted rules, manual negative/positive priority, all tiers, pattern length, ID ties, and repeatability, then verify all shared package tests pass.

## 3. Build synchronous cache restoration and DOM convergence

- [x] 3.1 Implement the versioned `__redesign_anything_cache__` schema and guarded origin-storage adapter with origin checks and all-or-nothing parsing; add DOM tests for valid, stale-origin, malformed, unavailable, and quota-failing storage and verify each produces the required safe result.
- [x] 3.2 Replace the React content entry with a lightweight `main.ts` plus content-local cache/injector modules that synchronously restore matching cached rules in cascade order and defer attachment only until `document.documentElement` exists; verify tests observe the style elements before the mocked `chrome.storage.local` promise resolves and no UI module is imported.
- [x] 3.3 Implement idempotent convergence to `style[data-redesign-id]` elements with CSS updates, stale removal, deduplication, and exact tail ordering; add DOM tests for cache-to-storage differences and verify the final elements, text, attributes, and order exactly match the selected rule set.

## 4. Add authoritative reconciliation and page-lifecycle protection

- [ ] 4.1 Add generation-protected `chrome.storage.local` reads with per-record validation, `pausedOrigins` handling, active URL selection, best-effort cache refresh, and local-area storage-change listeners; verify tests cover changed CSS, invalid records beside valid ones, pause/resume without enabled-flag changes, open-page updates, write failures, and out-of-order promise completion.
- [ ] 4.2 Add document/root mutation observation that reattaches removed rules, restores the cascade after host style/link additions, handles root replacement, and avoids unnecessary writes; verify asynchronous DOM tests prove recovery, no duplicates, correct final tail order, and a settled observer.
- [ ] 4.3 Add Navigation API, `popstate`, and `hashchange` reconciliation with immediate cached-state convergence followed by authoritative reads; verify route tests cover `pushState`, `replaceState`, traversal/fragment events, newly matching rules, removed rules, cascade order, and stale pre-navigation responses.

## 5. Verify the integrated Chrome extension

- [ ] 5.1 Configure the moved MV3 manifest for HTTP and HTTPS at `document_start`, the prescribed permissions and host permissions, and existing popup/side-panel entries; run the production build and verify the emitted manifest fields and content-script bundle, including the absence of React and demonstration content mounts.
- [ ] 5.2 Run the complete workspace type check, tests, Biome check, and production build from the repository root and verify every command succeeds without relying on the old root source or `dist` paths.
- [ ] 5.3 Load `packages/extension/dist` in Chrome and run a local-fixture smoke test that seeds extension storage; verify warm-reload CSS is present before page script inspection, cold-cache reconciliation works, pause/resume and open-page edits work offline, host hydration/stylesheet mutations recover, and SPA routes add/remove the correct rules.
