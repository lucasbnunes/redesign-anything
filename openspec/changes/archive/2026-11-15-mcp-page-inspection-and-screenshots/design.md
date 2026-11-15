# Design

## Context

See `proposal.md` for motivation. Slice 2 already provides a stdio MCP application, leader/follower forwarding over `/rpc`, and an extension WebSocket guarded by versioned Zod contracts in `packages/shared/src/rpc.ts`. The background entry currently starts only synchronization, and the content entry starts only CSS injection. There is no browser RPC channel, tab resolver, inspection listener, or screenshot coordinator.

The extension content script runs on HTTP(S) pages at `document_start`; restricted schemes cannot be assumed to have a listener. The floating widget belongs to Slice 4, so Slice 3 must define its capture hook without importing or building the widget. Tests use Vitest with structural Chrome fakes and `happy-dom`; the verification skill drives the built MCP server and unpacked extension through real MCP calls and fixture pages.

## Goals / Non-Goals

**Goals:**

- Reuse the existing leader, `/rpc` forwarding, and `/ws` connection rather than adding another local service or browser transport.
- Keep browser contracts in `shared`, with validation at every process and trust boundary.
- Keep the background entry thin and make browser behavior independently testable with injected Chrome, clock, timer, and animation-frame adapters.
- Preserve persistent rule state and the user's browser state across all screenshot outcomes.
- Make the verification skill capable of proving the new MCP-to-Chrome behaviors with retained evidence.

**Non-Goals:**

- Direct Chrome DevTools Protocol support in the MCP process, remote browser access, full-page or video capture, and an interactive element picker.
- The Slice 4 floating-widget implementation or changes to popup and side-panel behavior.
- Changes to rule persistence, CSS matching, synchronization conflict resolution, or the seven existing rule tools.

## Decisions

### 1. Add correlated browser messages to the existing protocol

Extend `shared/src/rpc.ts` with `BrowserOperation`, operation-specific parameter and result schemas, `BrowserRequestMessage`, and a success/error `BrowserResponseMessage`. Each request carries a unique `requestId`, operation, and params; each response repeats that ID. Include all four operations in `RpcOperationSchema` so the same tool name works over stdio and follower `/rpc` calls.

Use one discriminated result contract for tab lists, DOM trees, computed-style entries, and PNG data. Reject unknown request IDs, duplicate responses, malformed payloads, and incompatible protocol versions. Keep `PROTOCOL_VERSION` at 1 because existing messages are unchanged and the new message and operation variants are additive; an old peer still safely rejects an unknown operation.

Retain the existing 1 MiB HTTP request-body limit, but configure a separate 32 MiB WebSocket payload budget for browser responses and synchronization. Bound DOM output below that transport cap and return a structured result-too-large error for an image that exceeds it instead of terminating the shared connection. Follower response forwarding must not stringify an image into a second large payload.

Alternative: expose inspection through follower HTTP only. Rejected because followers do not own an extension connection and cannot serve calls while their own process is the sole MCP session path during leader failover.

### 2. Route browser tools through the leader and correlate responses

Register `list_tabs`, `inspect_dom`, `get_computed_styles`, and `capture_screenshot` beside the rule tools in the existing MCP server composition. Thread the operations through `RuleApplication`, leader/follower application factories, the switchable coordinator, and `/rpc` dispatch. Extend the existing error mapper to preserve browser error codes instead of converting them to generic internal errors. Followers validate method-specific results as well as forwarding them.

Put the server-initiated browser broker at the `bridge.ts` extension-connection boundary rather than inside `LeaderExtensionSync`. It forwards operations over `/ws` and maintains a map from `requestId` to the pending caller, timeout, and expected response schema. Reject calls with no connected extension or more than one connected extension; do not select from the socket set by iteration order. Closing the selected socket or bridge rejects its pending operations. Synchronization stays in `LeaderExtensionSync`.

Return text plus structured content for inspection tools. Return an MCP image content block (`data`, `mimeType: "image/png"`) for `capture_screenshot`, without embedding base64 PNG data in an additional pretty-printed JSON text block. Preserve structured errors across follower forwarding.

Alternative: let each MCP process open its own extension WebSocket. Rejected because it bypasses established leader ownership, complicates failover, and allows responses from unrelated browser sessions.

### 3. Resolve and validate targets in the extension background

Add a background target resolver with injected Chrome APIs. For an explicit ID, load that exact tab and reject missing or restricted targets. Without an ID, query the last-focused window restricted to `normal` windows and select its active tab. Never substitute another tab when resolution fails.

For `list_tabs`, enumerate tabs with numeric Chrome tab IDs and calculate `matchedRuleIds` from current enabled, non-deleted extension rules using `RulesStorageAdapter`, `parseRuleRecords()`, and the shared active-rule selector and URL matcher. Origin pause does not remove an enabled rule from these IDs. Use empty strings for unavailable URL or title metadata and omit entries without a numeric tab ID. Return metadata for restricted tabs, but require an inspectable HTTP(S) target before sending content-script requests. Keep Chrome namespace access in adapters so target and failure behavior can be unit-tested.

Alternative: resolve the active tab in the MCP server. Rejected because the server has no Chrome API and cannot reliably determine focus, tab lifecycle, or content-script availability.

### 4. Install a lightweight content inspection listener at startup

Create `content/inspector.ts` and start its listener from the existing lightweight content startup, without importing React. It handles selector-scoped DOM serialization, computed-style reads, and screenshot preparation/restoration messages. DOM traversal omits script/style subtrees, non-rendered content, and raw SVG path data; it retains bounded structural, accessibility, and text information and enforces depth and attribute options in the serializer as well as input limits at the schema boundary.

Serialize nodes as plain JSON with `tag`, optional `id`, `classes`, `role`, safe attributes, bounded `text`, and `children`. Default `maxDepth` to 6 and cap it at 12; cap each text preview at 160 characters and each scoped response at 200 nodes. `includeAttributes` adds safe non-event attributes but never inline script or raw SVG path data. Always include the structural IDs, classes, ARIA role, and landmark fields needed for targeting. Content requests use a 10-second upper bound, including selector and read failures; screenshot preparation uses a separate bounded deadline.

For computed styles, query in document order, stop after 10 matches, and read requested properties. When omitted, use `display`, `position`, `color`, `backgroundColor`, `fontFamily`, `fontSize`, `fontWeight`, `lineHeight`, `margin`, `padding`, `border`, `borderRadius`, `boxShadow`, and `opacity`. Read inline declarations and bounding rectangles at the same time so each result describes one rendered state. Convert invalid selectors into tool errors and return an empty match list for a valid selector with no matches.

Alternative: inject inspection code on every call with `chrome.scripting`; rejected because a persistent listener gives clearer capability errors, avoids repeated injection, and supports the animation-frame barrier directly in the target page.

### 5. Coordinate screenshots as background jobs with a single quota gate

Create a background screenshot service that serializes complete preparation/capture/restoration jobs. An injectable monotonic clock and scheduler enforce at least 550 ms between actual `chrome.tabs.captureVisibleTab` start times. Validation failures before capture do not consume a quota slot.

For each job, resolve the target, record activation state, activate a background target when needed, and wait at least 50 ms. Ask the content controller to apply temporary capture controls and await two sequential `requestAnimationFrame` callbacks. Call `captureVisibleTab`, validate the returned PNG data URL, and return only its base64 payload and MIME type.

Use bounded waits for content responses and the frame barrier, and `try/finally` around every job. Restore content state and prior activation on success and every failure. Correlate asynchronous content replies to their job so a late response cannot release or corrupt a later capture.

Alternative: rate-limit only MCP handlers. Rejected because direct extension requests and concurrent follower calls would bypass that gate; the owner of `chrome.tabs.captureVisibleTab` must enforce the quota.

### 6. Use ephemeral, injector-aware capture controls

For `disableRedesign: false`, leave redesign presentation enabled. For `true`, acquire an independent temporary capture-suppression token from `StyleInjector` instead of editing durable pause state or removing style nodes. The token disables extension-owned presentation without changing CSS, `enabled` fields, `pausedOrigins`, extension storage, or same-origin cache. Reconciliation and mutation restoration respect active tokens so inserted, updated, or reattached elements remain suppressed. Releasing the token preserves the latest rules, route, generation, and durable pause state and restores only state owned by that capture.

Define a no-op-safe widget hook registration plus capture-start and capture-end visibility events as the floating-widget integration boundary. Dispatch events on the shared page DOM event target and treat a listener as optional. Slice 4 will subscribe to hide and restore its isolated UI; Slice 3 tests absence and fixture registration only, not a real widget. Do not hide arbitrary page elements that resemble a widget.

Alternative: write a temporary origin pause into `chrome.storage.local`. Rejected because it broadcasts to other tabs, rewrites cache state, races user changes, and can leave a persistent pause after failure.

### 7. Cover behavior at contract, integration, and real-browser levels

Add shared schema round-trip and malformed-message tests. Add MCP tool-discovery and leader/follower forwarding tests, including image responses and response correlation. Add extension tests for target selection, pruning, the 10-element cap, capture spacing, activation, frame ordering, optional widget hooks, and restoration after each failure boundary.

Update `verify-redesign-anything` with stable fixture elements for visible/hidden DOM, inline/computed styles, SVG, multiple matches, text and depth bounds, and the optional widget hook. Add reusable tool payloads, deterministic CDP tab activation and Chrome-tab-ID mapping, and support for saving MCP image data into the run's evidence directory without dumping base64 into console logs. Document that a numeric Chrome `tabId` is not a string CDP `targetId`, and that the existing CDP `drive-extension.mjs screenshot` command does not prove the MCP `capture_screenshot` tool.

Extend `SKILL.md`, the feature index, and a dedicated feature recipe with real MCP evidence for tab IDs, DOM pruning, style and geometry reads, redesigned and `disableRedesign` MCP images, concurrent-call spacing, background-tab restoration, disconnected or ambiguous-extension errors, and post-capture style/widget-hook state. Keep real widget-hide verification explicitly unavailable until Slice 4. Keep the existing doctor, ownership checks, and teardown safeguards unchanged.

## Risks / Trade-offs

- [Restricted or discarded tabs lack a content listener] → Validate the URL and use bounded requests with explicit target errors; never redirect to another tab.
- [More than one browser extension can connect to the shared leader] → Reject browser calls as ambiguous instead of guessing from socket insertion order; this also prevents verification calls from reaching the user's real browser accidentally.
- [Background tabs may throttle animation frames] → Activate the target before starting the frame barrier and fail a stuck barrier rather than returning a knowingly stale image.
- [Rule updates can arrive during redesign suppression] → Make suppression part of the content injection lifecycle, not a one-time loop over current style nodes.
- [A crash cannot run JavaScript `finally` restoration] → Keep all controls in tab memory and DOM state, so navigation or worker teardown cannot persistently alter stored rule settings; re-resolve tabs on each later call.
- [A fixed 550 ms queue adds latency to batches] → Preserve the quota strictly and test serialized ordering; correctness takes precedence over parallel captures.
- [Base64 screenshots can inflate RPC and MCP results] → Permit image data only in the screenshot result, emit a single MCP image block, and save verification images directly to evidence files.
- [Slice 4 does not yet provide the real widget] → Specify and test a stable visibility hook now, then bind the real widget to it when implemented.

## Migration Plan

Build all workspaces together so shared contracts, server handlers, and extension handlers use the same additive protocol. Restart the MCP leader and reload the unpacked extension after deployment. No rules, disk files, extension storage, or user settings require migration.

Rollback is a coordinated server and extension rollback to the previous build. Existing traffic remains compatible, but the four new tools disappear and new browser operations must not be sent to an old peer because it will reject them as unknown. Temporary capture state requires no storage cleanup.
