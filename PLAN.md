# Redesign Anything — Architecture and Implementation Plan

## 1. Overview
**Redesign Anything** is a Chrome Manifest V3 extension paired with a Model Context Protocol (MCP) server. It lets a user ask any MCP-capable AI agent to redesign a webpage. The agent inspects the live page through MCP tools and generates or patches CSS rules. The Chrome extension injects and hot-reloads those CSS rules into matching pages and keeps them active even when the MCP server is offline.

---

## 2. Repository Structure (Monorepo)
The repository uses npm workspaces with three packages:

```text
redesign-anything-extension/
├── package.json                 # Root workspace configuration and scripts
├── biome.json                   # Shared linter and formatter configuration
├── tsconfig.base.json           # Shared TypeScript compiler options
├── vitest.config.ts             # Shared Vitest test runner configuration
└── packages/
    ├── shared/                  # Shared types, schemas, matching, syncing, patching
    │   ├── package.json
    │   └── src/
    │       ├── index.ts
    │       ├── schemas.ts       # Zod schemas for rules, revisions, and RPC messages
    │       ├── matcher.ts       # URLPattern, glob, prefix, exact, and regex matcher
    │       ├── priority.ts      # Specificity calculation and cascade ordering
    │       ├── sync.ts          # Timestamp and tombstone merge engine
    │       └── css-patch.ts     # Targeted CSS block/search-and-replace patcher
    ├── mcp-server/              # Node.js stdio MCP server and localhost WebSocket bridge
    │   ├── package.json
    │   └── src/
    │       ├── index.ts         # CLI entry point (--data-dir, REDESIGN_DATA_DIR)
    │       ├── server.ts        # MCP tool definitions (@modelcontextprotocol/sdk)
    │       ├── bridge.ts        # Leader/Follower localhost HTTP + WebSocket bridge
    │       ├── storage.ts       # Disk persistence (~/.redesign-anything/)
    │       └── watcher.ts       # Live file watcher for external .css edits
    └── extension/               # Chrome MV3 extension (Vite + CRXJS + React 19 + HeroUI)
        ├── package.json
        ├── manifest.config.ts
        ├── vite.config.ts
        └── src/
            ├── background/
            │   └── index.ts     # Service worker: WS client, sync, tab RPC, screenshots
            ├── content/
            │   ├── main.ts      # Synchronous document_start CSS injector (zero top-level React imports)
            │   ├── inspector.ts # Pruned DOM serializer and computed style reader
            │   └── views/
            │       └── FloatingToggle.tsx # Lazy-loaded Shadow DOM isolated quick-toggle pill
            ├── popup/
            │   └── App.tsx      # Connection status, page toggle, matched rules list
            └── sidepanel/
                └── App.tsx      # Full rule manager, live CSS editor, version rollback
```

---

## 3. Data Model and On-Disk Storage

### 3.1 Storage Location
- Default path: `~/.redesign-anything/`
- Override options: `--data-dir <path>` CLI argument or `REDESIGN_DATA_DIR` environment variable.

### 3.2 Directory Layout
```text
~/.redesign-anything/
├── rules.json                   # Metadata index, tombstones, and revision metadata
├── styles/
│   └── <rule-id>.css            # Active stylesheet for each rule
└── history/
    └── <rule-id>/
        ├── 1.css                # Historical snapshots (bounded to last 20 versions)
        └── 2.css
```

### 3.3 Core Data Schemas
```ts
export type PatternType = 'urlpattern' | 'glob' | 'prefix' | 'exact' | 'regex'

export interface RuleRevision {
  version: number
  createdAt: number
  summary?: string
}

export interface StyleRule {
  id: string
  name: string
  urlPattern: string
  patternType: PatternType
  css: string
  enabled: boolean
  priority?: number              // Optional manual override for cascade order
  version: number                // Monotonic version counter (starts at 1)
  updatedAt: number              // Unix timestamp in milliseconds
  deletedAt?: number             // Tombstone timestamp when deleted
  revisions: RuleRevision[]      // Up to 20 most recent versions
}
```

---

## 4. Communication Architecture and Synchronization

### 4.1 Leader-Follower Port Sharing (`127.0.0.1:43120`)
Because MCP clients start a separate `stdio` process for each chat session, multiple MCP server processes can run at the same time:
1. **Leader Election**: On startup, the MCP process attempts to bind `127.0.0.1:43120`.
2. **Leader Mode**: The process that binds port `43120` hosts the WebSocket server (`/ws` for the Chrome extension and `/follower` for follower MCP processes), hosts the local RPC endpoint (`/rpc`) for follower processes, owns disk reads/writes, and runs the file watcher on `~/.redesign-anything/`.
   - **File Watcher Loop Prevention**: `watcher.ts` debounces file change events by `200ms` and compares the on-disk CSS content with the in-memory `rule.css` before incrementing `version` or broadcasting, ignoring self-writes and redundant saves.
3. **Follower Mode & Active Failover**: If port `43120` is already in use, the MCP process runs in follower mode, proxies all MCP tool invocations to `http://127.0.0.1:43120/rpc`, and keeps an active WebSocket connection open to `ws://127.0.0.1:43120/follower`. If the leader process exits, the socket closes immediately; each follower waits a random `50–200ms` jitter and attempts to bind port `43120` so a new leader takes over even when follower sessions are idle.

### 4.2 Localhost Origin Security
- Every HTTP and WebSocket request to `127.0.0.1:43120` checks the `Origin` header.
- Any request with an `http://` or `https://` `Origin` header is rejected with `403 Forbidden`.
- Only `chrome-extension://<id>` origins and local Node.js follower requests (which carry no browser `Origin` header) are accepted.

### 4.3 MV3 Service Worker Keep-Alive and Reconnection
- **Connected State**: The background service worker and the leader MCP server exchange a lightweight ping/pong frame every 20 seconds. This keeps the Chrome MV3 service worker active during an agent session.
- **Offline State**: When the WebSocket disconnects, the extension continues to inject CSS from `chrome.storage.local`. It retries the connection via:
  - Exponential backoff while awake,
  - A 1-minute `chrome.alarms` schedule, and
  - Immediate wake triggers on `chrome.tabs.onActivated`, `chrome.tabs.onUpdated`, Popup open, and Side Panel open.

### 4.4 Bidirectional Sync and Conflict Resolution
- On WebSocket handshake, the extension and the MCP server exchange `{ id, updatedAt, deletedAt, version }` summaries for all rules.
- For each rule ID, the side with the higher `updatedAt` timestamp wins.
- Deletions propagate as tombstones (`deletedAt`) so deleted rules do not reappear on reconnect.

---

## 5. URL Matching and Cascade Priority

### 5.1 Supported Pattern Types
- `exact`: Exact URL match.
- `prefix`: URL starts with the pattern string.
- `glob`: Wildcard matching (`*`) across host and path.
- `urlpattern`: Standard `URLPattern` API matching.
- `regex`: Regular expression match against the full URL.

### 5.2 Cascade Stacking Order
When multiple enabled rules match the same URL, they are sorted in ascending order using the deterministic 4-tuple `(priority ?? 0, patternTier, urlPattern.length, id)` so higher-precedence rules appear later in the DOM and win the CSS cascade:
1. **`priority` (default `0`)**: Negative numbers (for example, `-10`) inject before automatic rules for base resets/variables; positive numbers (for example, `+10`) inject after automatic rules as explicit overrides.
2. **`patternTier`**:
   - Tier `1`: `regex` and `glob` rules
   - Tier `2`: `urlpattern` and `prefix` rules
   - Tier `3`: `exact` URL rules
3. **`urlPattern.length`**: Longer patterns sort after shorter patterns within the same tier.
4. **`id`**: Lexicographical tie-breaker so cascade order is 100% deterministic across syncs and reloads.

---

## 6. CSS Injection Pipeline and Page Lifecycle

### 6.1 Zero-FOUC Injection (`document_start`) and Lazy UI
- Content script entry (`src/content/main.ts`) runs on `http://*/*` and `https://*/*` with `"run_at": "document_start"` and contains zero top-level React imports.
- **Synchronous Same-Origin Cache (`0ms` FOUC prevention)**: At `document_start`, `main.ts` synchronously reads `window.localStorage.getItem('__redesign_anything_cache__')` and immediately attaches cached `<style data-redesign-id="<rule-id>">` elements to `document.documentElement` before the browser parses or paints the page.
- **Storage Reconciliation**: In parallel, `main.ts` reads `chrome.storage.local` (and receives fast updates from `chrome.webNavigation.onCommitted`), checks whether `window.location.origin` is in `pausedOrigins`, filters matching rules, sorts them by the 4-tuple cascade order, reconciles the DOM `<style>` tags, and updates the `localStorage` cache.
- **Lazy Floating Widget**: Only when at least one rule matches the current URL and after `DOMContentLoaded` (when `document.body` exists), `main.ts` dynamically imports `./views/FloatingToggle.tsx` to mount the Shadow DOM UI.

### 6.2 Hydration and DOM Mutation Protection
- A `MutationObserver` on `document.documentElement` ensures that:
  1. If a page framework removes any `<style data-redesign-id="...">` tag during hydration, it is re-attached immediately.
  2. If the host page appends new `<style>` or `<link>` elements after our container, our injected styles remain pinned at the very end of `document.documentElement`.

### 6.3 SPA Navigation Handling
- Both `chrome.webNavigation.onHistoryStateUpdated` in the background worker and `popstate` / Navigation API listeners in the content script detect client-side route transitions and immediately add or remove `<style>` tags for the new URL.

---

## 7. MCP Server Tool Specification

All page-inspection tools accept an optional `tabId`. When `tabId` is omitted, the extension targets the active tab in the last-focused standard browser window.

### 7.1 Page Inspection Tools
1. **`list_tabs`**
   - **Parameters**: None
   - **Returns**: Array of `{ tabId, windowId, url, title, active, matchedRuleIds }`.
2. **`inspect_dom`**
   - **Parameters**: `{ tabId?: number, selector?: string, maxDepth?: number, includeAttributes?: boolean }`
   - **Returns**: Token-efficient DOM tree containing tag names, IDs, classes, ARIA roles, landmark attributes, and truncated text previews. Strips `<script>`, `<style>`, hidden elements, and raw SVG path data.
3. **`get_computed_styles`**
   - **Parameters**: `{ tabId?: number, selector: string, properties?: string[] }`
   - **Returns**: Computed CSS styles, inline styles, and bounding client rectangle (`width`, `height`, `top`, `left`) for up to 10 matching elements.
4. **`capture_screenshot`**
   - **Parameters**: `{ tabId?: number, disableRedesign?: boolean }`
   - **Behavior**:
     - Serializes calls through a background queue with a minimum `550ms` interval to respect Chrome's `MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND` quota.
     - Records the user's currently active tab, activates the target `tabId` if it is in the background (waiting `50ms` for tab switch settle), hides the floating toggle widget, and optionally disables injected styles (for "before" comparison).
     - Waits for a double `requestAnimationFrame` barrier in the content script to guarantee the compositor has painted the DOM changes before calling `chrome.tabs.captureVisibleTab`.
     - Restores the floating widget, injected styles, and the user's previously active tab after capture.
   - **Returns**: Base64 PNG image content block.

### 7.2 CSS Rule Management Tools
5. **`list_rules`**
   - **Parameters**: `{ url?: string, includeDisabled?: boolean }`
   - **Returns**: List of rule summaries (or only rules matching `url` if provided).
6. **`get_rule`**
   - **Parameters**: `{ id: string }`
   - **Returns**: Full `StyleRule` including CSS text and revision history metadata.
7. **`upsert_rule`**
   - **Parameters**: `{ id?: string, name: string, urlPattern: string, patternType?: PatternType, css: string, enabled?: boolean, priority?: number, summary?: string }`
   - **Behavior**: Creates or updates the rule, saves a snapshot in the 20-version history, writes to disk, and broadcasts the update to Chrome for immediate hot-reload.
8. **`patch_rule_css`**
   - **Parameters**: `{ id: string, patches: Array<{ search: string, replace: string }>, summary?: string }`
   - **Behavior**: Normalizes CRLF (`\r\n`) to LF (`\n`) and applies exact search-and-replace patches in an atomic transaction. Every `search` block must match exactly once; if any patch matches `0` or `2+` times, the entire operation is aborted without modifying the rule and returns an error identifying the failed patch index. On success, records a new revision and hot-reloads matching tabs.
9. **`toggle_rule`**
   - **Parameters**: `{ id: string, enabled: boolean }`
   - **Behavior**: Enables or disables a rule and updates open tabs immediately.
10. **`delete_rule`**
    - **Parameters**: `{ id: string }`
    - **Behavior**: Marks the rule with a `deletedAt` tombstone, removes its active `.css` file, and removes its styles from open tabs.
11. **`revert_rule`**
    - **Parameters**: `{ id: string, version?: number }`
    - **Behavior**: Restores the rule's CSS to the specified historical `version` (or `version - 1` if omitted) and hot-reloads open tabs.

---

## 8. Chrome Extension User Interfaces

### 8.1 Content Script Floating Toggle Widget
- Mounted lazily after `DOMContentLoaded` inside an isolated Shadow Root (`:host { all: initial !important; z-index: 2147483647 !important; }`) so neither host page styles nor injected redesign CSS can affect it.
- Displayed only when at least one rule matches the current page URL.
- Provides a single-click switch to pause or resume redesigns for the current origin (`pausedOrigins: string[]` in `chrome.storage.local`) without mutating individual `rule.enabled` flags. Can be dragged to any screen corner and collapsed into a minimal pill.
- Automatically hidden during `capture_screenshot` tool calls.

### 8.2 Popup UI
- Displays MCP server connection status (`Connected` / `Offline — Local Mode`) with a manual reconnect button.
- Provides a per-origin master toggle (`pausedOrigins`) for the active tab and individual `enabled` switches for every rule matching the active tab's URL.
- Includes an "Open in Side Panel" button for editing rules.

### 8.3 Side Panel UI
- Displays all saved rules grouped by domain/pattern and highlights rules matching the active tab.
- Allows creating, editing, enabling/disabling, and deleting rules.
- Includes a live CSS editor with immediate preview in the active tab.
- Includes a Revision History dropdown and Undo button to roll back up to 20 previous versions per rule.

---

## 9. Manifest Permissions (`manifest.config.ts`)
- **Permissions**: `storage`, `tabs`, `activeTab`, `scripting`, `sidePanel`, `webNavigation`, `alarms`
- **Host Permissions**: `http://*/*`, `https://*/*`
- **Content Scripts**: Match `http://*/*` and `https://*/*` at `run_at: 'document_start'`

---

## 10. Verification and Testing Strategy
- **`packages/shared` Unit Tests (Vitest)**:
  - URL pattern matching across `exact`, `prefix`, `glob`, `urlpattern`, and `regex`.
  - Deterministic 4-tuple cascade sorting `(priority ?? 0, patternTier, urlPattern.length, id)` including negative and positive `priority` overrides.
  - Timestamp-based conflict resolution and tombstone merging.
  - Atomic CSS search-and-replace patching with CRLF normalization and strict rejection on `0` or `2+` matches.
- **`packages/mcp-server` Integration Tests (Vitest)**:
  - Disk persistence (`rules.json`, `styles/<id>.css`, and 20-version `history/` rotation).
  - External `.css` file edit detection via `200ms` debounced file watcher with self-write suppression.
  - Leader-follower election, active WebSocket follower failover when the leader exits, RPC forwarding, and `Origin` header security checks.

---

## 11. Vertical Slices (OpenSpec Change Roadmap)

Each vertical slice is a standalone OpenSpec change that delivers an end-to-end testable increment across the workspace:

### Slice 1: `monorepo-and-css-injection-core`
- **Goal**: Restructure the repository into the 3-package workspace (`shared`, `mcp-server`, `extension`) and deliver a working Chrome extension that matches URLs and injects CSS rules from `chrome.storage.local` with zero FOUC.
- **Deliverables**:
  - Root npm workspaces (`packages/shared`, `packages/mcp-server`, `packages/extension`), `tsconfig.base.json`, `biome.json`, and `vitest.config.ts`.
  - `packages/shared`: `StyleRule` / `RuleRevision` Zod schemas (`schemas.ts`), 5-mode URL matcher (`matcher.ts`), and deterministic 4-tuple cascade priority sorter (`priority.ts`).
  - `packages/extension`: MV3 permissions (`manifest.config.ts`) and synchronous `src/content/main.ts` (`document_start` injection, same-origin `localStorage` `__redesign_anything_cache__`, `chrome.storage.local` reconciliation, `pausedOrigins` check, `MutationObserver` hydration/tail-pinning protection, and SPA navigation detection).

### Slice 2: `mcp-rule-server-and-live-sync`
- **Goal**: Connect any MCP agent to the Chrome extension so the agent can create, patch, toggle, revert, and delete CSS rules on disk and hot-reload matching browser tabs immediately.
- **Deliverables**:
  - `packages/shared`: Timestamp + tombstone sync engine (`sync.ts`), atomic CRLF-normalized single-match CSS patcher (`css-patch.ts`), and WebSocket RPC message schemas.
  - `packages/mcp-server`: CLI entry (`--data-dir`, `REDESIGN_DATA_DIR`), disk persistence (`~/.redesign-anything/`), `200ms` debounced file watcher (`watcher.ts`) with self-write suppression, Leader-Follower HTTP/WebSocket bridge on `127.0.0.1:43120` (`/ws`, `/follower`, `/rpc`) with active WebSocket failover (`50–200ms` jitter) and `Origin` header security checks, plus rule management MCP tools (`list_rules`, `get_rule`, `upsert_rule`, `patch_rule_css`, `toggle_rule`, `delete_rule`, `revert_rule`).
  - `packages/extension`: Background service worker WebSocket client (`src/background/index.ts`), 20s ping/pong keep-alive, reconnect triggers, bidirectional sync with `chrome.storage.local`, and live tab broadcast.

### Slice 3: `mcp-page-inspection-and-screenshots`
- **Goal**: Give the MCP agent live browser inspection and screenshot tools.
- **Deliverables**:
  - `packages/shared`: RPC schemas for tab inspection and screenshots.
  - `packages/mcp-server`: Page inspection MCP tools (`list_tabs`, `inspect_dom`, `get_computed_styles`, `capture_screenshot`).
  - `packages/extension`: Background target-tab resolver and `list_tabs` handler, content script `src/content/inspector.ts` (pruned DOM serializer and computed style + bounding rect reader for up to 10 elements), and background `capture_screenshot` pipeline (`550ms` rate-limit queue, background tab switch + restoration of previous active tab, widget hide hook, `disableRedesign` option, double-`requestAnimationFrame` paint barrier, and Base64 PNG capture).

### Slice 4: `floating-toggle-and-popup-ui`
- **Goal**: Provide the in-page Shadow DOM quick-toggle pill and the extension toolbar Popup.
- **Deliverables**:
  - `packages/extension`: Lazy-loaded `src/content/views/FloatingToggle.tsx` inside an isolated Shadow Root (`all: initial !important; z-index: 2147483647 !important`) with single-click origin pause (`pausedOrigins`), corner dragging, collapse to minimal pill, and screenshot auto-hide; `src/popup/App.tsx` with MCP connection status badge, manual reconnect button, per-origin master toggle, per-rule switches for the active tab, and "Open in Side Panel" button.

### Slice 5: `sidepanel-rule-manager-and-editor`
- **Goal**: Provide the full rule manager, live CSS editor, and 20-version history rollback UI in the Chrome Side Panel.
- **Deliverables**:
  - `packages/extension`: `src/sidepanel/App.tsx` with domain/pattern grouped rule list, active-tab rule highlighting, create/edit/enable/disable/delete controls, live CSS editor with instant active-tab preview, and Revision History dropdown + Undo button for 20-version rollback.

---

## 12. Future Enhancements (v2 Backlog)
- Interactive on-page element picker in the floating widget and a corresponding `get_selected_element` MCP tool.
