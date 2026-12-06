---
name: verify-redesign-anything
description: Launch and verify Redesign Anything end to end — the Chrome MV3 extension and its MCP rule server. Use whenever a task needs to prove this repo's real behavior (rule creation, CSS injection into pages, live sync, failover, persistence) in a running app, or when asked to smoke test / verify the extension or MCP server.
---

# Verify Redesign Anything

## The app and its surfaces

Redesign Anything is a Chrome Manifest V3 extension plus an MCP server. The user asks an MCP-capable agent to redesign a web page; the agent creates/updates CSS rules through the MCP server's eight rule tools (`list_rules`, `get_rule`, `upsert_rule`, `patch_rule_css`, `toggle_rule`, `delete_rule`, `revert_rule`, `preview_rule`), inspects the page and captures images with four browser tools (`list_tabs`, `inspect_dom`, `get_computed_styles`, `capture_screenshot`); the server persists rules to disk and broadcasts them; the extension applies matching rules to pages, including offline.

- **Primary user surface**: the extension injecting `<style data-redesign-id>` tags into matching pages, plus the Slice 4 floating control on eligible pages, the toolbar Popup (connection status, reconnect, origin and per-rule switches, Side Panel opening), and the Side Panel rule manager (grouped list with active-tab highlight, create/edit with a live CSS preview, save with revisions, connected-only Restore and Undo, and delete tombstones).
- **Companion surface**: the MCP server CLI (`node packages/mcp-server/dist/index.js --data-dir <dir>`), stdio MCP transport.
- Browser tools answer only while exactly one extension is connected to the leader. They resolve a numeric Chrome `tabId` (or the active tab in the last-focused normal window), inspect or capture that tab, and never fall back to another tab.
- The extension hardwires `ws://127.0.0.1:43120/ws`; the bridge binds `127.0.0.1:43120` (HTTP `/rpc`, WS `/ws` and `/follower`). No port flag exists.

## Launch

Run everything from the repository root. Long-lived pieces must outlive the shell command that starts them, so start each launcher as a **background task in your harness**. A ready message proves startup only; a detached process can still be reaped later. Check each helper before driving it and after any failed or surprising drive.

```powershell
npm run build   # once per checkout; writes packages/extension/dist and packages/mcp-server/dist
```

1. **Doctor** (read-only): `node .agents/skills/verify-redesign-anything/scripts/doctor.mjs` — must print `"verdict": "ready to drive"`.
2. **Leader MCP server** (background task): `node .agents/skills/verify-redesign-anything/scripts/server.mjs start` — ready when it prints `"role": "leader"`; it waits for the server's own `Redesign Anything MCP server storage:` line on stderr. The data dir defaults to `%TEMP%\redesign-verify-<runId>\data` (always disposable).
3. **Fixture page server** (background task): `node .agents/skills/verify-redesign-anything/scripts/fixture-server.mjs start` — ready when it prints ok with `port: 43121`. Content scripts only match `http`/`https`, so never try `file://` pages.
4. **Chrome with the extension** (background task): `node .agents/skills/verify-redesign-anything/scripts/drive-extension.mjs launch` — ready when it prints a `debugPort`; it waits for the DevTools endpoint. Headless Chromium with the unpacked extension from `packages/extension/dist` and a fresh profile.

Ready means all four are true: doctor green (rerun after launch; it recognizes the skill's recorded leader and fixture), `server.mjs status` shows `bridgePortOwner` equal to the leader PID, the fixture URL answers, and `drive-extension.mjs targets` lists the extension's `service-worker-loader.js` target. For browser tools, also run `drive-extension.mjs tabs`: every fixture tab needs a `cdpTargetId`, and exactly one extension must be connected.

**Chrome binary trap**: branded Google Chrome ignores `--load-extension` since v137 — the launch "succeeds" but no extension loads and probes find no style tags. The helper prefers Playwright's cached Chromium (`%LOCALAPPDATA%\ms-playwright\chromium-*\chrome-win*\chrome.exe`); override with `REDESIGN_VERIFY_CHROME`. If only branded Chrome exists, extension verification is impossible — report it, do not fake it.

**Teardown** is `drive-extension.mjs stop`, `fixture-server.mjs stop`, `server.mjs stop`, then delete `%TEMP%\redesign-verify-<runId>`. See Cleanup below.

## Doctor

Run first whenever anything looks off:

```powershell
node .agents/skills/verify-redesign-anything/scripts/doctor.mjs
```

It answers: are the builds present, who owns port 43120 (our leader / another Redesign Anything session / unknown), is the skill's recorded leader alive, is port 43121 free or owned by this skill's recorded fixture, and which Chrome binary would be used. Exit code 0 = worth driving. The doctor is read-only and does not open either UI surface: a green doctor followed by a typed `popup_open_failed`/`unsupported_browser` still means the Popup path is unverified.


**Port 43120 is shared with the user's real usage.** If the port is owned by a process this skill did not start, the doctor blocks and names the PID and command line. Do not kill it and do not drive through it: that leader owns its own data directory, so rule calls from this run would mutate the wrong store and hot-reload rules into the user's browser. Ask the user.

**The user's own extension may connect to this run's leader.** Because 43120 is global, any browser running the real extension will sync its rules *into* the verification data dir and receive this run's rules. Never create rules targeting real sites — always target `http://127.0.0.1:43121/` — and always delete verification rules during cleanup.

## Drive

All helpers are dependency-free Node scripts in `scripts/`. `node <helper> --help`-style usage errors print the synopsis.

- **MCP tool calls**: `scripts/mcp-call.mjs --data-dir <dir> [--args-file <json>] [--out <file>] [--image-out <dir-or-file.png>] <tool>` — spawns the built server binary (follower when the leader owns the port, forwarding over `/rpc`; standalone leader otherwise), performs the MCP handshake, calls one tool, prints JSON, exits 0/1 by tool success. Put complex arguments in a JSON file and pass it with `--args-file` (shell quoting on Windows eats inline JSON; the file may carry a BOM, which is stripped). Ready-made payloads live in `payloads/`. Image-returning tools (`capture_screenshot`) must use `--image-out`: the PNG is decoded into `evidence/<runId>/` (or the given path), and both the console summary and `--out` JSON replace base64 with `{mimeType, bytes, savedTo}`.
- **Page checks**: `scripts/drive-extension.mjs open --url <url>` returns a `targetId`; `probe --target <id> [--out <file>]` reads the injected `<style data-redesign-id>` tags, the computed color of `[data-probe]`, and the zero-FOUC localStorage cache (`__redesign_anything_cache__`); `eval --target <id> --expression '<js>'` (or `--expression-file <path>`) runs arbitrary page JS (or service-worker JS — service workers appear in `targets` output); `reload`, `screenshot --file`, `targets`, `stop`.
- **Floating-control checks**: `widget --target <id> [--out <file>]` pierces the control's open shadow root (`host.shadowRoot`) and reports presence, controls, geometry, stacking, capture state, and a hit test. `ax --target <id> [--role r] [--name n] [--contains] [--limit n] [--out <file>]` lists accessible nodes with role, name, `checked`, and `disabled`; `--contains` turns the `--name` match into a substring match. `click --target <id> --role <role> [--name <name>] [--contains] [--index n]` and `drag --target <id> --role <role> [--name <name>] [--contains] (--to-corner <corner> | --to x,y | --dx n --dy n) [--steps n]` locate by accessibility data and dispatch real CDP pointer events; both refuse disabled targets, resolve a pointer-receiving point inside shadow roots (`pointVia`), and `drag` reports `movedPx` against the control's 4 px threshold. Bring the page to the front (`activate`) before pointer work.
- **Toolbar Popup checks**: `popup [--target <fixtureTargetId>] [--timeout <ms>] [--out <file>]` calls the REAL `chrome.action.openPopup()` inside the extension service worker, polls for the action-surface CDP target by extension ID, and reports `popupTargetId`, `popupUrl`, `extensionOwnedTarget`, and `chromeTabDelta`. `extension-target --surface popup|sidepanel [--wait <ms>] [--allow-missing] [--out <file>]` discovers either built surface; `close --target <id>` dismisses a surface. A refusal is a typed JSON error (`unsupported_browser`, `popup_open_failed`, `popup_target_not_found`, `surface_target_not_found`), never a silent fallback — an extension HTML tab is not the toolbar Popup.
- **Side Panel checks**: open the panel from the Popup's **Open in Side Panel** action, take `<panelTarget>` from `extension-target --surface sidepanel`, and drive it with `ax`, `click`, `eval`, and `screenshot` like any CDP target. Its form fields are React-controlled: set a value through the prototype setter and dispatch an `input` event (a `change` event for a `select`); assigning `element.value` is ignored. Read `chrome.storage.local` from the panel target for rule, preview, and pause state.

- **Tab mapping and activation**: `scripts/drive-extension.mjs tabs [--out <file>]` reads Chrome tabs through the extension service worker and maps each numeric `tabId` (the ID `list_tabs` and browser MCP tools accept) to its string CDP `targetId` (the ID every `--target` flag accepts). `activate --tab <chromeTabId> [--out <file>]` (or `--target <cdpTargetId>`) brings that tab to the front over CDP and fails unless the extension reports it active. URL matching is exact, so open fixture tabs with distinct query strings (`?tab=a`, `?tab=b`) when the mapping matters.
- **Server lifecycle**: `scripts/server.mjs start|stop|status`. `status` is the liveness oracle: `bridgePortOwner` must equal `state.leader.pid` before any live-sync step.
- **Fixture lifecycle**: `scripts/fixture-server.mjs start|stop|status`.

Prefer stable handles: the fixture page's `data-probe` / `data-probe-para` attributes and `[data-redesign-id]` style tags over positions; rule ids returned by tool calls over names; numeric Chrome tab ids from `list_tabs` over CDP target indexes, but always map them with `tabs` before driving a specific page.

`drive-extension.mjs screenshot` captures through CDP directly. It does not prove the MCP `capture_screenshot` tool: no quota gate, no temporary activation, no redesign suppression. Use it only as an independent page reference next to MCP images. It needs the target in front like any CDP screenshot and does not bring it there itself: run `activate --tab <chromeTabId>` first.

## Evidence

Write everything into `.agents/skills/verify-redesign-anything/evidence/<runId>/` (the run id is printed by `server.mjs start`; the helpers' `--out` flags write there directly).

Proof standards:

- Exercise the real user path — MCP tool call → disk write → broadcast → extension injection → computed style — not internal setters or test-only endpoints.
- Capture both the action and the resulting state: keep the mcp-call output (rule id, version, revision count) *and* the probe/screenshot that shows the page change.
- Verify side effects on disk alongside visible state: `rules.json`, `styles/<hex-encoded-id>.css`, and `history/<hex-encoded-id>/<version>.css` under the data dir are a second, read-only view of every rule claim.
- Re-read with a second command (e.g. `get_rule` after `upsert_rule`, probe after reload) before declaring success.
- Browser proof pairs the MCP response with independent page evidence: `tabs` snapshots for activation/restoration, `eval` of the fixture widget hook and computed color, `probe` after each capture, and the MCP PNG saved by `--image-out`.
- Floating-control proof pairs `widget` probes (control names, corner, collapsed state, computed host style, hit test) with the page's style tags, `pausedOrigins` from extension storage, and the same rule's `enabled`/`version`/revision count on disk. The fixture also records `data-capture-hidden` transitions in `window.__verifyFloatingToggleLog`.
- Popup proof pairs `popup-open.json` (real action surface, `chromeTabDelta: 0`, `extensionOwnedTarget: true`) with `ax`/state reads of the exact badge, switch `checked` values, and before/after `tabs` and rule-history snapshots. Side Panel proof pairs `extension-target` discovery with `ax` snapshots of the labelled controls, `chrome.storage.local` reads of `rules`/`cssPreviews`, and `probe`/cache reads of the fixture page. Name files by surface: `widget-*`, `ax-*`, `click-*`, `drag-*`, `popup-*`, `sidepanel-*`, `tabs-*`, `storage-*`, `disk-*`, `page-*.png`.
- Unverified is a valid result: if `chrome.action.openPopup()` is refused or the surface target never appears, keep the typed error JSON and say the Popup path is unverified. The same applies when `ambiguous_extension` blocks MCP browser tools because a second extension (usually the user's browser) is connected.

- Artifacts survive cleanup. After teardown, list `evidence/<runId>/` to confirm.

## Cleanup

```powershell
node .agents/skills/verify-redesign-anything/scripts/drive-extension.mjs stop
node .agents/skills/verify-redesign-anything/scripts/fixture-server.mjs stop
node .agents/skills/verify-redesign-anything/scripts/server.mjs stop
Remove-Item -Recurse -Force $env:TEMP\redesign-verify-<runId>
```

Each stop kills only the PID this skill recorded in `state.json` — never kill by process name, and never kill an unknown port-43120 owner (see Doctor). Chrome's profile directory is removed with the browser. Evidence files under `evidence/` are never touched by cleanup. If a run fails midway, still run all three stop commands so broken attempts do not strand processes or ports. `server.mjs stop` also clears the recorded run id once no fixture or Chrome entry remains, so the next run gets a fresh evidence directory; a mid-run leader restart keeps it.

## Gotchas

- **Process lifetime is not guaranteed by readiness.** Run launch helpers as background tasks; foreground teardown can reap their children, and detached processes can still die during a long run. After a failed drive, run doctor. Before the next drive, verify the leader with `server.mjs status`, the fixture with `fixture-server.mjs status` and its URL, and Chrome with `drive-extension.mjs targets`. Restart only helpers that are no longer healthy, then repeat the failed check.
- **Confirm the leader before live-sync steps.** If the leader died, `mcp-call.mjs` silently becomes a one-shot leader: the call still commits to disk, but nothing broadcasts, and the child dies on exit. `server.mjs status` must show a live `bridgePortOwner` before you claim hot-reload proof.
- **After a leader restart, the extension needs time to reconnect.** Give it a reload and a few seconds; the reconnect alarm retries every minute. A probe right after restart can legitimately show stale styles.
- `patch_rule_css` uses `replacement` in each patch, not `replace` (PLAN.md still says `replace`).
- Chrome loads the extension only from `packages/extension/dist`; run `npm run build` after any source change or you verify stale code.
- PowerShell mangles inline JSON — always use `--args-file` files for tool arguments.
- A numeric Chrome `tabId` and a string CDP `targetId` are different namespaces; use `tabs` to map them, and never pass one where the other is expected. `tabs` reads Chrome through the extension service worker; if it reports no `service-worker-loader.js` target, open or reload a fixture tab to wake the worker.
- Browser tools need exactly one connected extension. A second browser running the extension makes them fail with `ambiguous_extension`; an extension that has not reconnected after a leader restart makes them fail with `extension_unavailable`. Neither is a reason to target another tab or kill an unknown process. The user's own browser reconnects to this run's leader whenever it owns port 43120.
- **Capture needs `<all_urls>`.** `chrome.tabs.captureVisibleTab` (called at `packages/extension/src/background/screenshot-service.ts:194`) rejects installs limited to `http://*/*`/`https://*/*`. The shipped manifest requests `<all_urls>`; treat that permission as load-bearing and re-prove a capture after any permission change.
