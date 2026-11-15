# Design

## Context

The current repository is a root-level CRXJS TypeScript template. Its content script imports React and mounts a demonstration UI; it has no shared rule contract, CSS storage format, tests, or background-independent injection path. See `proposal.md` for motivation and the two capability specs for the required behavior.

The design must support the same shared package in browser and Node.js runtimes. It must also account for the synchronous `window.localStorage` API being isolated per web origin while `chrome.storage.local` is authoritative but asynchronous.

## Goals / Non-Goals

**Goals:**

- Keep content-script startup synchronous, small, and independent of React and the future MCP server.
- Make matching and cascade behavior identical in the extension, tests, and later server.
- Keep web-origin caches limited to data applicable to that origin and recover cleanly from stale, corrupt, or unavailable caches.
- Make asynchronous reconciliation converge to the newest storage and URL state without mutation loops or duplicate style elements.
- Preserve the existing popup and side-panel template code while moving it into the extension workspace.

**Non-Goals:**

- Define MCP transport, server persistence, live multi-process synchronization, or rule-editing user interfaces.
- Add a general-purpose storage abstraction beyond the rule and pause keys needed by this slice.
- Guarantee synchronous first-paint styling on a page with no usable cache; that is not possible through asynchronous extension storage alone.
- Support browsers other than Chrome MV3 in this slice.

## Decisions

### 1. Use three focused workspaces with one shared type contract

Create `packages/shared`, `packages/extension`, and `packages/mcp-server`, named with the `@redesign-anything/*` package scope where applicable. The root package owns workspace scripts and common development tooling. `packages/extension` owns the CRXJS build and its `dist` output. The MCP package contains only its manifest and TypeScript scaffold so later slices do not require another repository migration.

Put strict common compiler options in `tsconfig.base.json` and use package-specific project references for DOM and Node settings. Export shared APIs through `packages/shared/src/index.ts`; consumers must not import internal file paths.

**Alternative considered:** retain the root extension and add sibling packages. Reject because it leaves two different layout conventions and makes later workspace scripts and package boundaries less clear.

### 2. Model rules and caches with Zod schemas

Define `RuleRevision` and `StyleRule` schemas in `schemas.ts` and infer their TypeScript types. Require nonempty IDs and pattern strings, finite numeric values, nonnegative integer timestamps, and positive integer versions. Bound revision arrays to 20 entries. Use the five pattern-type enum from `PLAN.md`.

Use `rules: StyleRule[]` and `pausedOrigins: string[]` as the two extension-storage values. Validate stored rule records individually so one corrupt record does not disable unrelated valid rules. Cache parsing is all-or-nothing because a partial or incompatible cache must not produce a guessed startup cascade.

Define a versioned cache payload:

```ts
interface StyleCacheV1 {
  cacheVersion: 1
  origin: string
  url: string
  paused: boolean
  rules: StyleRule[]
}
```

`origin` must equal `window.location.origin`. `rules` contains only active rules that matched `url` at the most recent reconciliation; this avoids exposing unrelated origin rules to page scripts through web storage. During restoration, the matcher still checks every cached rule against the current `location.href`, and the sorter runs again. A paused cache restores no styles.

**Alternatives considered:**

- Cache every extension rule on every visited origin. Reject because it unnecessarily exposes unrelated rule data to page scripts and increases quota use.
- Cache only concatenated CSS. Reject because it cannot safely re-filter rules after navigation or reproduce deterministic order and per-rule reconciliation.

### 3. Centralize matching and ordering in pure shared functions

Implement one `matchesUrl(rule, url)` operation and one active-rule selection/sorting path for both cache restoration and authoritative reconciliation. Exact and prefix comparisons use full URL strings. Glob conversion escapes all regex metacharacters except `*`, replaces `*` with `.*`, and anchors the resulting expression to the full URL. Regex rules use JavaScript `RegExp`; invalid regex and URLPattern inputs return `false` rather than escaping into the whole rule evaluation.

Use standard `URLPattern` behavior consistently in Chrome and Node test/runtime environments. Load the `urlpattern-polyfill` only where the runtime lacks a native constructor instead of implementing partial URLPattern semantics.

Implement the cascade comparator with direct numeric comparisons and code-unit lexical comparison for IDs, not locale-sensitive sorting. The selector filters disabled and tombstoned rules, tests matches, sorts ascending, and returns a new array so it never mutates caller-owned storage data.

**Alternative considered:** perform matching in the extension only. Reject because later server tools would need duplicate semantics and could disagree with the browser.

### 4. Split the content entry from the injection state machine

Rename the entry to `packages/extension/src/content/main.ts` and remove all top-level React imports and demonstration DOM mounts. Keep cache access and DOM injection in small content-local modules, with `main.ts` responsible only for startup wiring:

1. Read and validate the origin cache synchronously and restore its matching rules.
2. Start authoritative storage reconciliation immediately, without waiting for `DOMContentLoaded`.
3. Register storage, DOM, and navigation listeners once.
4. If `document.documentElement` is not available yet, observe document child additions and attach the already-computed startup state as soon as Chrome creates the root.

A single injector instance owns `currentRules`, `paused`, the URL/generation used for the latest reconciliation, and a map of rule IDs to style elements. All restoration, storage events, navigation events, and mutation recovery call the same DOM convergence routine.

**Alternative considered:** mount one permanent container and let page frameworks reconcile around it. Reject because the required cascade must consist of `style[data-redesign-id]` elements attached directly at the end of `document.documentElement`; another container would change containment and make tail pinning less direct.

### 5. Use generation checks for authoritative reconciliation

Read `{ rules, pausedOrigins }` from `chrome.storage.local`, validate the payload, filter for `location.href`, and commit only if the request is still current. Increment a generation counter whenever storage or URL state triggers a new reconciliation. An older promise result must not overwrite a newer result.

Listen to `chrome.storage.onChanged` for the local storage area. Rules and pause changes trigger reconciliation while the page remains open. The content script never calls an MCP server or waits for one.

After each successful commit, write a fresh V1 cache for the current origin and URL through `try/catch`; cache writes are best-effort and never block DOM convergence. On pause, converge to an empty rule list and store `paused: true` without changing any rule's `enabled` field.

**Alternative considered:** update only the changed rule from each storage event. Reject because full local reconciliation is simpler, handles key deletions and conflicting updates consistently, and keeps cache writes atomic at the payload level.

### 6. Make DOM convergence idempotent and observer-safe

For each desired rule, reuse its existing style element when possible, update `textContent` only when CSS changed, and ensure its `data-redesign-id` attribute is correct. Remove stale and duplicate extension-owned elements. Append desired elements in cascade order only when their actual sibling order differs from the desired tail order.

Observe `document.documentElement` for child-list and relevant subtree changes. The observer callback runs the same idempotent convergence function against the last committed state. A host removal therefore restores the element, while a newly appended host style or link causes the extension cascade to return to the tail if and only if it is not already there.

Disconnect the old root observer and observe the new root if the host replaces `document.documentElement`; retain rule state and reconstruction data independently of DOM element lifetime.

**Alternatives considered:**

- Reappend every style after every mutation. Reject because it causes needless style recalculation and can create an observer feedback loop.
- Ignore host edits until the next storage event. Reject because framework hydration can otherwise remove active redesigns indefinitely.

### 7. Rely on Chrome's Navigation API with event fallbacks

Listen to `navigation.currententrychange` for `pushState`, `replaceState`, traversal, and fragment changes. Also listen to `popstate` and `hashchange` as fallbacks. Each event reads `location.href` at delivery time and starts a generation-protected reconciliation; do not monkey-patch page history functions.

Use the cached rule selector for immediate removal/addition possible with cached data, then reconcile from extension storage to find newly matching rules absent from the route-specific cache. No React or lazy floating-widget code is needed for this path.

**Alternative considered:** wrap `history.pushState` and `history.replaceState`. Reject because it modifies page-visible behavior, misses other navigation forms, and is unnecessary in the Chrome-only target.

### 8. Configure the MV3 boundary and verify the real bundle

Move the existing manifest, Vite config, public assets, popup, and side panel under `packages/extension`. Configure `main.ts` for both `http://*/*` and `https://*/*`, `run_at: "document_start"`, and the manifest permissions identified by `PLAN.md`: `storage`, `tabs`, `activeTab`, `scripting`, `sidePanel`, `webNavigation`, and `alarms`, with HTTP(S) host permissions. Preserve the existing popup and side-panel entries.

Use Vitest projects for shared Node tests and content-script DOM tests. Test public shared functions directly, and test the injector with mocked Chrome storage plus a DOM implementation that supports `MutationObserver`. Add a manual Chrome smoke test using the built unpacked extension to validate real `document_start` timing, warm reloads, SPA changes, and host-style tail pinning. Inspect the built content bundle for React contamination rather than relying only on source imports.

## Risks / Trade-offs

- **Cold-cache FOUC** → Start storage reconciliation at `document_start`, but document that only a valid warm cache can restore CSS synchronously. The first visit cannot provide a zero-delay source of extension rules.
- **Stale cache changes while a page is closed** → Treat cache data as provisional, validate its URL and schema, keep storage listeners active on open pages, and converge to extension storage as soon as its read completes. A closed-page change can still require one asynchronous correction on the next load.
- **Web storage is cleared, blocked, full, or modified by page scripts** → Catch every cache access, validate all cached records, and continue in extension-storage-only mode. Cache failures must not affect the authoritative rule set.
- **Document root timing differs by navigation** → Keep computed startup state independent of the DOM and use a temporary root-creation observer when `document.documentElement` is initially null.
- **Mutation recovery causes repeated appends** → Compare actual and desired tail order before any write and make convergence idempotent; tests must prove that the observer settles.
- **Route-specific cache omits newly matching rules** → Apply cached matches immediately, then use generation-protected storage reconciliation for the complete new-URL set.
- **Host pages can inspect cached CSS** → Cache only rules that matched the current origin and URL, and accept that injected CSS is already visible to page scripts. Do not cache cross-origin rule inventories.
- **Pathological regex patterns can consume CPU** → Treat rule authors as trusted local users/agents for this slice, isolate invalid-pattern failures, and consider resource limits separately if untrusted rule sources are later introduced.
- **Unpacked extension output moves** → Update development instructions and reload the unpacked extension from `packages/extension/dist` after migration; the root `dist` becomes obsolete.

## Migration Plan

1. Establish workspace and shared build configuration, then move the template extension without changing its popup or side-panel behavior.
2. Add shared schemas and pure matching/priority tests before connecting the content script.
3. Replace only the demonstration content entry and its now-unused content view; keep unrelated UI assets intact.
4. Configure the MV3 manifest and run shared tests, injector tests, type checking, linting, and the production extension build from the root.
5. Remove generated output only through normal ignored-build cleanup as needed; no existing rule-storage migration is required because the current template has no rule data format.
6. Load `packages/extension/dist` for smoke verification. Rollback consists of restoring the prior source layout and loading the prior root `dist`; no user data conversion is involved.
