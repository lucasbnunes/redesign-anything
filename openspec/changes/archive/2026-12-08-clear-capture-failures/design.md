# Design

## Context

The capture flow is: resolve target tab → record prior active tab → activate target → settle ≥ 50 ms → `capture_prepare` in the content script (hide widget, optionally suppress redesign, wait two sequential `requestAnimationFrame` callbacks, bounded at 3 s) → Chrome `captureVisibleTab` → restore. On barrier timeout the content script throws `InspectorError("capture_timeout", ...)`, which the background and the MCP leader forward unchanged; `InspectorError` carries only a code and a bounded message, and there is no `details` channel on the extension side.

Two facts shape this design:

- The background can see the dominant failure cause before any state is touched: `tabs.Tab.visible` is false for tabs in minimized or fully covered windows, and the owning window's state reports `minimized`.
- The two remaining timeout causes need different agent responses: a hidden target only the user can fix, and a busy page main thread a retry can survive. The spec delta assigns one error code to each response.

See `proposal.md` for why the message must let the agent choose its own response.

## Goals / Non-Goals

**Goals:**

- Reject hidden targets at the earliest point in the background flow, with a distinct code and a message that names cause, user action, and the no-state-change guarantee.
- Make the barrier timeout message carry the facts observable at the deadline: frames completed, page visibility, page focus, and the restoration-and-retry-safe statement.
- Keep the code-to-decision mapping one-to-one: `capture_target_hidden` → ask the user; `capture_timeout` → retry or proceed without the image.

**Non-Goals:**

- Raising, focusing, or un-minimizing the window on the user's behalf. The user stays in control of the screen.
- Structured `details` payloads on extension errors. Prose within the existing `InspectorError` message bound is the agreed carrier.
- Diagnosing a busy main thread directly. The timeout message reports observed facts; it does not guess the cause.
- Changes to quota spacing, activation, settling, restoration, or the 3 s barrier deadline.
- A mid-barrier `visibilitychange` fast-fail. The background check covers the entry condition; a window hidden mid-capture is rare and still ends in an enriched timeout.

## Decisions

### Detect hidden targets in the background, before activation

The visibility check runs in the screenshot service, between target resolution and recording the prior active tab, and before entering the serialized capture queue. It rejects when the resolved tab reports not visible or its window reports minimized.

- **Why here:** it is the earliest decision point, so there is nothing to restore, no quota slot is consumed, no content-script round trip is spent, and the user's tabs are never touched.
- **Alternative: check `document.visibilityState` in the content script.** Rejected as the primary check: it runs after the widget is already hidden, so every rejection must first restore state, and it costs the prepare round trip. The barrier keeps its role as the backstop for occlusion the background cannot see.
- **Alternative: fail fast from inside the barrier via a `visibilitychange` listener.** Rejected for scope; see Non-Goals.

### Treat the check as a one-way gate, never as a blocker

The check only rejects on a positive hidden signal. A visible target always proceeds through the existing path unchanged. If the visibility signal is stale or wrong (occlusion not detected, race with the user's window actions), the barrier still bounds the wait and the enriched `capture_timeout` reports the facts. Fail-fast can never make things worse than today.

### New code `capture_target_hidden` in the extension error namespace

The code is declared where the other browser error codes are declared (background error mapping and the content-client code table). The MCP leader forwards extension codes unchanged, so no MCP mapping logic changes; MCP tests only pin the forwarded code.

- **Why a distinct code:** the agent's decision fork depends on it. Reusing `capture_timeout` with different prose would force the agent to parse prose to tell "ask the user" from "retry".
- **Message shape:** names the cause (tab not visible or window minimized), the user action (show the window, then retry), and the guarantee (no page or tab state was changed).

### Enrich the barrier timeout message in the content script

`prepareCapture` tracks how many of the two frames completed and, at the deadline, reads `document.visibilityState` and `document.hasFocus()`. The timeout message states: frames completed, visibility, focus, and that the capture state was restored and a retry is safe. All facts are already observable there; no new APIs, no new message fields, and the 500-character `InspectorError` bound holds with terse wording.

- **Alternative: add a `details` object to `InspectorError` and thread it through the wire.** Rejected: prose is the agreed carrier, and a schema change across content script, background, and MCP buys no new decision for the agent.

## Risks / Trade-offs

- [Chrome reports a visible tab inaccurately, or a window is minimized mid-capture] → The barrier remains the backstop; the enriched `capture_timeout` still tells the agent what was observed and that a retry is safe.
- [Chrome does not detect an occlusion, so a covered window passes the gate] → Same backstop: the barrier times out with facts instead of a bare mechanism statement.
- [Message budget: facts plus guarantee must fit the 500-character bound] → Keep each fact to a few words; the restoration-and-retry sentence is fixed and short.
- [Agents must still read prose to act] → Accepted per the agreed scope; the two distinct codes carry the decision fork, so the prose only needs to confirm and inform, not to route.

## Migration Plan

Additive: one new error code and two message changes. No stored state, wire schema, or MCP protocol change, so deploy is a normal build and rollback is a revert. Existing `capture_timeout` consumers see a longer, strictly more informative message.
