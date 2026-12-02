# Design

## Context

The production build wraps the manifest content script in a 340-byte crxjs async loader that dynamically imports the real injector chunk (`assets/main.ts-loader-*.js` → `await import("assets/main.ts-*.js")`). The injector's own code is already synchronous, but it executes only after that import resolves, so a fast page can paint before cached rules attach — the flash of unstyled content. The installed `@crxjs/vite-plugin@2.7.1` supports loader-free standalone scripts through the `.iife.*` entry-name convention: the plugin builds such an entry with `lib.formats: ["iife"]` and `inlineDynamicImports: true`, and the manifest then references the emitted file directly.

Two constraints shape everything else:

- `inlineDynamicImports: true` means any import reachable from the standalone entry — including a lazy `import()` of the floating-toggle view — would be inlined into the startup bundle. React must therefore be unreachable from that entry, not merely lazy.
- All content scripts of one extension in one frame share the same isolated world. The two entries cannot share module instances (separate graphs), but they share `window` and the DOM, so DOM CustomEvents are the natural bridge. The codebase already uses this pattern for capture visibility (`redesign-anything:capture-start` / `capture-end`).

## Goals / Non-Goals

**Goals:**

- The injector executes synchronously at `document_start` in the production build: the manifest references a standalone script, and no async loader or UI code defers it.
- Keep the floating toggle's behavior unchanged: same mount conditions, same route/rule tracking, same capture hiding, same pause/resume bridge.
- Keep Vite HMR for the UI entry during development.

**Non-Goals:**

- Upgrading `@crxjs/vite-plugin` (separate change).
- Removing the inherent cold-cache flash on the first visit to an origin (documented as unavoidable in the archived design).
- Hiding state events from page scripts (same exposure class as the existing capture events; payload stays minimal instead).

## Decisions

### D1: Two manifest entries, `.iife.ts` convention for the startup entry

`manifest.config.ts` declares:

- Entry A: `js: ["src/content/main.iife.ts"]`, `run_at: "document_start"`. crxjs emits it as a standalone IIFE file (output `src/content/main.js`) and rewrites the manifest to reference that file directly.
- Entry B: `js: ["src/content/ui.ts"]`, `run_at: "document_idle"`, loader-based as today's script is (HMR preserved).

Alternative for A: the `contentScripts.standaloneFiles` option, which keeps the `main.ts` filename. Both are supported at 2.7.1; the filename convention wins because it makes the timing-critical entry visible in the file tree, and it is the path crxjs documents first. Alternative rejected: a single IIFE entry with the toggle externalized through a `?script&iife` dynamic chunk — it depends on subtle plugin externals behavior that this change has no need to lean on.

`run_at: "document_idle"` for B (rather than `document_end`) because the toggle is cosmetic UI: it must never compete with page load, and entry B's body-wait logic already handles a missing body.

### D2: Entry A keeps everything except the control's mount path

`startContentScript` (renamed entry file `main.iife.ts`, same `startup.ts` core) keeps: synchronous cache restore, injector, storage reconciliation, root observer, navigation handling, and the browser-message listener (inspection, capture). It drops `FloatingControls` and the view's lazy import. The `ContentScriptHandle` exposes the state publisher instead of the floating-control manager; tests that drove `floatingControls` drive the publisher instead.

`floating-controls.ts` splits along the seam it already has:

- Eligibility (`isFloatingControlEligible`), the `FloatingControlLocation` type, and a new UI-free `ControlStatePublisher` stay in entry A's graph. They import only shared matchers, never view or bridge code.
- The `FloatingControls` class moves to entry B. It keeps its guarantees (one view import per document, generation tokens, body wait, unmount disposal) but its input becomes precomputed state — `{ origin, paused, eligible }` — instead of raw rule lists.

The `user-control` bridge factory (`createUserControlClient`) moves with it: only entry B talks to `chrome.runtime` for pause/resume, which also trims entry A's bundle.

### D3: The bridge is a namespaced DOM event pair with a request handshake

- `redesign-anything:control-state` — CustomEvent on `window`. Entry A publishes it at startup restoration, after every reconciliation commit (storage reads, storage-change events, navigation), and in answer to a request. `detail`: `{ origin: string, paused: boolean, eligible: boolean }`. Nothing else — no rules, no CSS, no URL patterns, matching the cache design's rule that page-readable surfaces never expose unrelated origin rules.
- `redesign-anything:control-state-request` — CustomEvent on `window`. Entry B registers its `control-state` listener first, then dispatches this once; entry A answers by publishing the current state. Ordering closes the gap: any state change after registration is seen as an event, and any change before it is captured by the answered request.

Entry A keeps a single `latest` state record, so answers are always consistent with what reconciliation last computed. Entry A never listens for its own events; entry B never dispatches `control-state`.

### D4: Capture hiding moves to the capture DOM events

Entry A's `WidgetCaptureHooks` stays as is (the message listener drives it for captures), and it already dispatches `capture-start` / `capture-end` DOM events. Entry B subscribes to those events instead of registering an in-process hook: `capture-start` → `handle.setVisible(false)`; `capture-end` → `setVisible(true)` only if the latest state is still eligible, preserving the "eligibility changes during capture" scenario. The subscription is disposed on unmount.

### D5: Build-output verification is part of the change, not an afterthought

The failure this change fixes was invisible in source and only visible in `dist`. Verification therefore asserts on the production build:

- `dist/manifest.json`: the `document_start` entry references the standalone script (no `*loader*` file), and the `document_idle` entry is loader-based.
- The standalone bundle contains no markers of `FloatingToggle`, `react`, or `jsx-runtime`, and no dynamic `import(` of a main chunk.
- A source-level guard: no module reachable from `main.iife.ts` imports view or bridge code (grep in CI-friendly form plus review).

These run as a script/task after `vite build` (a small Node check over `dist`), and the `verify-redesign-anything` skill's `css-rule-injection` feature doc gains the same assertions for real-browser verification.

## Risks / Trade-offs

- [React inlined into the startup bundle] → Entry A has zero imports of view modules, lazy or static; D5's bundle checks fail the build if one appears.
- [Duplicated shared code on disk] → `inlineDynamicImports` pulls the shared schema/pattern module (~123 KB) into the standalone file while popup/sidepanel/entry B keep their chunks. Disk duplication only; a local-file parse at `document_start` is negligible next to the flash it prevents.
- [Page scripts can observe and forge bridge events] → Same exposure class as the existing capture events. A forged `control-state` can at worst show or hide the toggle; the pause mutation still goes through the runtime bridge to the background, which validates against real storage. Payload stays minimal by contract (spec scenario).
- [Entry A loses in-place HMR] → Accepted. Development rebuilds the standalone file; the updated injector runs on the next page reload. UI development, where iteration is fast, keeps HMR in entry B.
- [UI entry starts late and misses the first state] → Closed by the D3 handshake ordering (listener before request).

## Migration Plan

Build-only change; no stored data or permission changes, so no user migration. Rollback is reverting the commit and rebuilding. Dev workflow note for contributors goes in the change's tasks (README or feature doc touch-point).

## Open Questions

- Exact listener target for the state events (`window` vs `document`) — cosmetic; both entries share the DOM and the world; decide during implementation and keep the pair symmetric.
- Whether the standalone-entry HMR caveat deserves a line in the extension README — decide during implementation.
