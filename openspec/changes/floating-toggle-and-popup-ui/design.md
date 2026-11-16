# Design

## Context

See `proposal.md` for motivation and the two capability deltas for the behavior contract. `content/main.ts` already performs synchronous cache restoration and storage reconciliation without React imports. It exposes `StyleInjector`, `pausedOrigins` reconciliation, route/storage listeners, and the optional `WidgetCaptureHooks` used by screenshot preparation. The background `SyncController` already exposes connection state, an idempotent `wake()` operation, local change upload, and offline reconciliation. The Popup and Side Panel are CRXJS scaffolds; the manifest already registers both.

React 19 and HeroUI are installed in the extension. Tests use Vitest, structural Chrome fakes, and `happy-dom`. The real-browser skill drives the built extension through CDP and MCP, with fixture-origin-only rules and retained evidence.

## Goals / Non-Goals

**Goals:**

- Preserve document-start injection and zero top-level React/UI imports in the content entry.
- Keep extension storage authoritative, make all UI mutations validated and synchronizable, and preserve behavior without an MCP connection.
- Reuse the existing capture boundary and background connection controller instead of creating parallel state or transports.
- Keep browser APIs behind structural adapters so lifecycle, races, and failures can be tested deterministically.
- Prove the real floating control and toolbar Popup, not only component-level simulations.

**Non-Goals:**

- The Side Panel rule manager, editor, or revision UI from Slice 5.
- New MCP tools, server changes, shared WebSocket/RPC messages, or persisted layout preferences.
- Arbitrary free-form widget positioning, an element picker, or modification of redesign CSS from either new interface.
- A second content-script injection system or a dependency on page DOM/classes for the widget's appearance.

## Decisions

### 1. Give floating-UI ownership to a lightweight content lifecycle manager

Add a UI-free controller beside content startup that receives the latest validated raw rules, pause list, and URL. Its eligibility check is `enabled && deletedAt === undefined && matchesUrl(rule, url)`; it deliberately does not use the injector's paused or filtered style list. Keep raw rules separately from `StyleInjector.currentRules`, because an origin pause empties injected presentation but must leave Resume available.

Wait for `document.body` through ready-state and `DOMContentLoaded` handling, then dynamically import `views/FloatingToggle.tsx` only when eligibility becomes true. Feed the same update method after authoritative reconciliation, relevant storage events, and each route transition. Once loaded, reuse the module for later mounts. On ineligibility or content disposal, unmount the root, remove the host node and event listeners, and dispose capture registration. A late dynamic import resolves against a generation token and mounts nothing if eligibility changed while loading.

Alternative: let the React component own storage and navigation subscriptions. Rejected because that duplicates existing startup state, makes paused matching ambiguous, and can mount stale UI after rapid navigation.

### 2. Isolated presentation with document-local interaction state

Mount one extension-owned host element with an open, isolated Shadow Root and create the React root inside it. Bundle the widget stylesheet as inline text and install it in that Shadow Root. The host uses `all: initial !important`, explicit fixed positioning and display, and `z-index: 2147483647 !important`; interactive visuals use only scoped shadow styles, not document-level Tailwind, HeroUI, or page inheritance. Controls have stable roles and accessible names for keyboard use and verification.

Keep expanded/collapsed state and the selected corner in memory for the current document. Pointer capture and a movement threshold distinguish dragging from activation. On release, select the nearest viewport quadrant, clamp host coordinates inside the visual viewport, and recompute on resize. Collapse changes only React state. Reloading restores the default expanded lower-right presentation; no new storage keys are needed.

Alternative: persist corner and collapse state per origin. Rejected for this slice because it adds unrelated preference semantics and storage migration, while the requested behavior is available without persistence.

### 3. Centralize UI mutations behind a validated internal runtime bridge

Add an extension-local message contract shared by content, Popup, and background code, separate from the MCP WebSocket protocol. Support connection-status query, immediate reconnect, origin pause mutation, and rule-enabled mutation with discriminated inputs and bounded success/error responses. Reject malformed requests, unknown operations, unsupported origins, missing rule IDs, and stale sender identities without a storage write. Content-originated origin changes must agree with the sender tab's current origin.

Handle rule and pause writes in a background `UserControlController` through injected storage and clock adapters. Serialize UI mutations, read the latest storage inside each queued action, and write only the required key:

- Origin pause deduplicates the exact validated HTTP(S) origin and preserves every other entry.
- Rule enablement re-reads the selected validated rule, treats an already requested value as a no-op, otherwise increments `version`, uses `max(Date.now(), previous.updatedAt + 1)` for `updatedAt`, and changes no CSS or revision entries.
- Returned errors leave React state ready for a corrected refresh rather than presenting an uncommitted toggle as successful.

The existing storage listener applies changes to pages immediately and `SyncController` detects the newer local rule. Offline, its updated replica participates in the next handshake. No server RPC echo is generated by the Popup itself.

Alternative: write complete arrays directly from FloatingToggle and Popup. Rejected because stale Popup snapshots can overwrite unrelated rules, validation and timestamp behavior would be duplicated, and content code would gain unnecessary storage-write responsibilities.

### 4. Keep the Popup stateful presentation separate from Chrome adapters

Replace `popup/App.tsx` with a compact HeroUI interface backed by a framework-independent controller. An injected adapter reads active-tab metadata and the `rules` / `pausedOrigins` keys, resolves only `active: true`, `lastFocusedWindow: true`, `windowType: "normal"`, and accepts only parseable HTTP(S) URLs. Match all non-deleted rules with the shared `matchesUrl` independent of enabled or pause state, and order them with the shared cascade comparator for a stable list.

Subscribe to local storage changes, `tabs.onActivated`, and relevant `tabs.onUpdated` events and reload one generation-protected snapshot so a late prior-tab read cannot replace a newer context. Use explicit loading, unavailable-page, empty-list, action-pending, and bounded error presentations. Disable only the affected action during a write; do not optimistically rewrite the authoritative snapshot.

Alternative: request a complete Popup snapshot from the background after every event. Rejected because Chrome already exposes snapshot data to the Popup; background ownership is valuable for mutations, not for duplicating reactive rendering state.

### 5. Reuse the existing connection controller and Side Panel API

Expose a small background UI façade over `SyncController.connected` and `SyncController.wake()`. The Popup queries status on opening, after every reconnect action, and at a short interval while open. `wake()` already avoids a duplicate attempt when a socket is active and replaces pending backoff when offline. Display only the two specified status strings; local controls never depend on the status result.

Resolve the Side Panel target from the Popup's latest active-tab snapshot and invoke `chrome.sidePanel.open({ tabId })` directly in its click handler through an injectable adapter. This retains the trusted user gesture and avoids adding another runtime operation. Surface a rejected browser call without changing rule or origin state. The Side Panel contents remain the existing scaffold until Slice 5.

Alternative: start a second status WebSocket in the Popup. Rejected because it would misreport the background connection and bypass keep-alive, handshake, and reconnection ownership.

### 6. Bind real widget visibility to the existing capture hook

Register the mounted widget with `WidgetCaptureHooks`; its callback synchronously toggles host visibility, independently of React rendering. Keep the existing start/end DOM events available, but do not add another capture coordinator. Eligibility and capture visibility are separate inputs: an end event only clears suppression, and the lifecycle manager remounts or leaves the host absent according to its latest rules and URL.

Unmounting disposes registration, and disposed captures cannot resurrect the host. Screenshot preparation remains responsible for the animation-frame barrier, so the synchronous host hide occurs before capture acknowledgement. No capture action writes paused origins or layout state.

Alternative: temporarily hide the widget by adding an origin pause. Rejected because it changes durable state, affects other tabs, and conflicts with the screenshot guarantee.

### 7. Test at pure-controller, component, integration, and real-browser levels

Unit-test eligibility and generation protection, paused matching, lazy import counts, body gating, disposal, pointer thresholds and corner clamping, capture-hide ordering, origin deduplication, monotonic rule updates, no-op toggles, malformed messages, background mutation serialization, and offline upload integration. Test React components with the installed `react-dom/client` and React `act` plus native events and `happy-dom`; add no testing framework dependency. Assert accessible roles/names, enabled and disabled matching rows, storage/tab refreshes, reconnect calls, restricted pages, and rejected Side Panel actions. Retain startup assertions that no React UI loads at document start.

Extend `verify-redesign-anything` rather than adding a different browser stack. Add stable widget probes and CDP pointer helpers that locate elements by role/accessibility data. Use `chrome.action.openPopup()` from the loaded extension to open the actual toolbar Popup while the fixture remains the active browser tab; locate its CDP target dynamically by extension ID. If the browser cannot open or inspect the real action Popup, report that path as unverified instead of substituting an ordinary extension-page tab.

Update the feature index, floating/Popup feature recipe, and screenshot recipe. Retain evidence for Shadow DOM isolation, origin pause/resume, corner dragging, collapse, SPA visibility, MCP screenshot exclusion/restoration, connected/offline badges, manual reconnect, enabled-rule hot reload and leader persistence without a new revision, active-tab empty/error states, and Side Panel opening. Preserve doctor, fixture-only targeting, ownership checks, and teardown.

## Risks / Trade-offs

- [Dynamic import finishes after navigation] → Use lifecycle generations and re-check body and eligibility before mounting.
- [Paused rules disappear from the injector's current list] → Keep validated raw rule state for controls separate from presentation state.
- [Whole-array rule writes can race] → Queue UI mutations and read the latest records inside each action; the existing timestamp arbitration resolves later replica divergence.
- [Popup closes before asynchronous writes settle] → Background messages own the committed mutation, so Popup teardown cannot cancel it; reconnect refreshes from authoritative storage on next open.
- [Headless Chromium may not expose a toolbar Popup normally] → Add explicit real-popup detection and honest unverified reporting; never equate an extension HTML tab with the toolbar surface.
- [Shadow isolation increases duplicated UI CSS] → Import only the small widget stylesheet into the lazy chunk; do not load global HeroUI styles into host pages.
- [Pointer dragging can be interpreted as a click] → Use pointer capture, a movement threshold, and suppress only the activation that follows a completed drag.
- [Status polling is briefly stale after transport transitions] → Query immediately on open and user actions, use a short interval, and show only confirmed background state.
- [Browser `sidePanel.open()` requires a user gesture] → Invoke it directly in the Popup click path and expose failures rather than retrying without user activation.

## Migration Plan

Build and reload the extension; restart the MCP leader only for normal verification teardown, not because its code changes. Existing `rules`, `pausedOrigins`, cache, WebSocket messages, and disk files remain compatible. Corner and collapse state are ephemeral and require no migration.

Rollback removes the lazy widget and Popup handlers and restores the previous Popup bundle. Existing storage remains valid. Any enabled-state change already synchronized to the leader is an ordinary rule mutation and is not rolled back automatically.
