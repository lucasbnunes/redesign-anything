# Tasks

## 1. Error code namespace

- [x] 1.1 Declare `capture_target_hidden` in the background error mapping (`packages/extension/src/background/browser-errors.ts`) and in the content-client code table (`packages/extension/src/background/content-client.ts`), and verify the background error-mapping unit tests pass with the new code present.
- [x] 1.2 Pin the MCP leader forwarding in `packages/mcp-server/test/server.test.ts`: when the extension returns `capture_target_hidden` with its message, verify the MCP client receives the same code and message unchanged.

## 2. Background fail-fast gate

- [x] 2.1 Extend the background test fakes (`packages/extension/src/background/test/browser-fakes.ts`) so a tab carries a visible flag and a window carries a state, and verify the existing background test suites still pass with the extended fakes.
- [x] 2.2 Add the hidden-target check in `packages/extension/src/background/screenshot-service.ts` between target resolution and prior-tab recording: reject with `capture_target_hidden` and a message that names the cause (tab not visible or window minimized), the user action (show the window, then retry), and the guarantee (no page or tab state was changed). Verify by test that a minimized window rejects, a not-visible tab rejects, and a visible but unfocused target proceeds through the existing capture path.
- [x] 2.3 Verify by test that a fail-fast rejection activates no tab, sends no `capture_prepare`, and starts no visible-tab capture attempt, covering the "Fail-fast rejection touches no state" scenario.
- [x] 2.4 Verify by a browser dispatch test that a `capture_target_hidden` rejection reaches the dispatch caller as a structured error with the new code and the full message.

## 3. Content barrier message enrichment

- [x] 3.1 In `packages/extension/src/content/messages.ts`, track how many of the two frames completed, read `document.visibilityState` and `document.hasFocus()` at the deadline, and extend the `capture_timeout` message to state the frames completed, the visibility, the focus, and that the temporary capture state was restored and a retry is safe. Verify by test that each fact appears in the message, that the facts match injected scheduler and document values, and that the message stays within the 500-character `InspectorError` bound.
- [x] 3.2 Verify by test that a barrier timeout still restores widget visibility and releases redesign suppression before the error propagates, with the enriched message in place.

## 4. Integration verification

- [x] 4.1 Run the full workspace test suite and verify every package passes with the new cases.
- [x] 4.2 Run the verify-redesign-anything end-to-end smoke and verify that a capture against a minimized window fails fast with `capture_target_hidden` and a clear message, and that a capture against a visible window still returns a PNG.

## Workflow follow-up

- Run `openspec validate "clear-capture-failures"` before requesting archive.
- Archive the change after the review requirements are satisfied.
