# Tasks

## 1. Manifest and entry split

- [x] 1.1 Rename the content entry to `src/content/main.iife.ts` (thin entry importing `startContentScript`, zero view or bridge imports) and update `manifest.config.ts` so the `document_start` entry lists it; run `vite build` and verify the emitted manifest references the standalone output file directly (no `*loader*` file in that entry's `js`)
- [x] 1.2 Add the loader-based UI entry `src/content/ui.ts` to `manifest.config.ts` with `run_at: "document_idle"` and the same matches; verify the build emits its loader entry and the UI chunks stay in `web_accessible_resources`
- [x] 1.3 Add a short development note (extension README or package section) that the `main.iife.ts` entry has no in-place Vite HMR and needs a page reload, while `ui.ts` keeps HMR; verify the note renders correctly in the chosen location

## 2. State bridge on the injector side

- [x] 2.1 Split `floating-controls.ts`: keep `isFloatingControlEligible` and the location types in the injector graph, and add a UI-free `ControlStatePublisher` that stores the latest `{ origin, paused, eligible }`, publishes `redesign-anything:control-state` on the shared event target, and answers `redesign-anything:control-state-request` with that latest state; verify new unit tests cover publish-on-update, request-answer, and a detail payload limited to origin, paused, and eligible
- [x] 2.2 Rewire `startup.ts` to feed the publisher at startup restoration, every reconciliation commit, and same-document navigation, and expose the publisher on `ContentScriptHandle` in place of the floating-control manager; remove the `user-control` bridge and view-loader imports from the injector entry's import graph; verify `startup.test.ts` and the reorganized floating-control tests pass

## 3. UI entry implementation

- [x] 3.1 Move the `FloatingControls` class into the UI entry's graph with a precomputed `{ origin, paused, eligible }` input instead of raw rule lists, keeping the single view import per document, generation tokens, body wait, and unmount disposal; move `createUserControlClient` bridge creation with it; verify unit tests cover mount, update, and unmount driven only by published state
- [x] 3.2 Implement `ui.ts`: register the `control-state` listener, then dispatch `control-state-request` once, and drive `FloatingControls` from the received states; subscribe to `capture-start` and `capture-end` DOM events so the mounted control hides and restores, restoring only while still eligible; verify unit tests cover the late-start handshake, capture hide and restore, and the eligibility-changed-during-capture case

## 4. Build-output verification

- [x] 4.1 Add a post-build Node check over `dist` asserting: the `document_start` entry references the standalone script with no loader, the `document_idle` entry is loader-based, and the standalone bundle contains no React, JSX, or floating-toggle markers and no dynamic import of a main chunk; wire it into the extension build script and verify it passes on the new build output
- [x] 4.2 Extend the `verify-redesign-anything` skill's `css-rule-injection` feature doc with the standalone-entry and no-loader assertions; verify the additions by driving the built extension against a fixture page with the skill's probe flow

## 5. Integration verification

- [x] 5.1 Run typecheck, lint, and the full extension test suite; verify all pass with no floating-control references left in the injector entry's import graph
- [x] 5.2 Run the real-browser verification with the skill: on a warm-cached fixture reload the extension's style elements exist before the page's first probe script runs, the floating toggle mounts and unmounts with eligibility, pause and resume work without reload, and a screenshot capture hides the toggle and restores it afterwards

## Workflow follow-up

- Archive the change after review and verification are complete, then re-run the verification skill once against the archived state.
