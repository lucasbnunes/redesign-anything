# Proposal

## Why

Pages with saved redesign rules show a flash of unstyled content on load. The source code restores cached CSS synchronously at `document_start`, but the production build never runs it that way: `@crxjs/vite-plugin` wraps the content script in an async dynamic-import loader, so the injector executes only after the page may have painted. The delivered extension therefore violates the `css-rule-injection` requirement "Injection starts before page scripts" and the zero-FOUC goal that `PLAN.md` documents.

## What Changes

- Split the single content script into two manifest entries:
  - A standalone IIFE entry (`src/content/main.iife.ts`, `run_at: "document_start"`) that Chrome executes directly, with no async loader. It keeps the synchronous cache restore, the injector, reconciliation, the root observer, and the browser-message listener.
  - A loader-based UI entry (`src/content/ui.ts`, `run_at: "document_idle"`) that owns the floating toggle and keeps Vite HMR for UI development.
- Move the floating-control lifecycle into the UI entry. The injector entry publishes minimal eligibility state (origin, paused, eligible) to the UI entry through page DOM events, with a request handshake so a late-starting UI entry receives the current state. Rule lists and CSS stay out of the event payload so page scripts cannot read unrelated rules.
- Keep `@crxjs/vite-plugin` at the installed 2.7.1. Use the supported `.iife.*` naming convention for the standalone entry; no dependency upgrade in this change.

## Capabilities

### New Capabilities

<!-- None. The DOM bridge between the two entries is internal plumbing of the
     floating-control lifecycle and is captured in in-page-redesign-controls. -->

### Modified Capabilities

- `css-rule-injection`: The "Injection starts before page scripts" requirement gains a delivery contract: the built manifest SHALL reference a standalone content script that Chrome executes directly at `document_start`, without an async loader and without React or UI code inlined into the bundle.
- `in-page-redesign-controls`: The floating control loads through a separate `document_idle` content-script entry; it learns eligibility and pause state from injector-published DOM events instead of in-process state, including a handshake for the initial state; UI code still never runs in the `document_start` path.

## Impact

- `packages/extension/manifest.config.ts`: two content-script entries with different `run_at` values.
- `packages/extension/vite.config.ts`: no functional change expected; the `.iife.ts` convention is handled by the installed plugin.
- `packages/extension/src/content/`: split of `startup.ts` (injector entry keeps everything except the floating-control mount path), a new UI-free state-publisher module, a new `ui.ts` entry, and updated `floating-controls.ts` inputs (precomputed eligibility state instead of raw rule lists).
- Tests: `src/content/*.test.ts` cover the publisher, the handshake, and the split startup; build-output checks assert the manifest references the standalone file and that the IIFE bundle contains no React.
- Verification: the `verify-redesign-anything` skill's `css-rule-injection` feature gains checks for the standalone manifest entry and loader absence.
- Development workflow: the injector entry loses in-place Vite HMR; a change to it needs a page reload. The UI entry keeps HMR.
- Out of scope: upgrading `@crxjs/vite-plugin` (separate change), and the inherent cold-cache flash on the first visit to an origin, which the existing design documents as unavoidable.
