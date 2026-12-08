# Proposal

## Why

When `capture_screenshot` cannot finish the two-frame paint barrier, the agent receives `capture_timeout: The page did not finish two animation frames in time`. The message names the mechanism, not the cause. The two real causes need different responses: a hidden target (minimized or covered window) only the user can fix, and a busy page main thread that a retry can survive. Today the agent cannot tell which one occurred, whether the page state was restored, or whether a retry is safe, so it cannot decide on its own between retrying, asking the user to fix the window, or proceeding without the image.

## What Changes

- Add a background visibility check before any capture state is touched. When the resolved target tab is not visible or its window is minimized, the call fails immediately with the new error code `capture_target_hidden`. The message names the cause, names the user action that fixes it, and states that no page or tab state was changed.
- Enrich the paint barrier timeout message. When the two-frame barrier times out, the error states how many frames completed, the page visibility and focus state observed at the deadline, and that the temporary capture state was restored and a retry is safe.
- Register `capture_target_hidden` as a new code in the shared browser error namespace that the MCP leader forwards unchanged.

Each code maps to one agent decision: `capture_target_hidden` means "ask the user to show the window, then retry"; `capture_timeout` means "retry once, else proceed without the image and report the busy page".

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `browser-screenshot-capture`: hidden targets fail before any state change with a distinct structured error; paint barrier timeout errors report the observed page facts and the restoration guarantee.

## Impact

- `packages/extension/src/background`: target visibility and window state check before activation, new `capture_target_hidden` error code, error mapping in `browser-errors.ts` and `content-client.ts`.
- `packages/extension/src/content`: paint barrier timeout message in `messages.ts` gains at-deadline facts and the retry-safety statement.
- `packages/mcp-server`: no mapping change (extension codes are forwarded unchanged); tests cover the forwarded `capture_target_hidden` code.
- `openspec/specs/browser-screenshot-capture`: requirement delta for fail-fast hidden targets and the enriched timeout failure.
