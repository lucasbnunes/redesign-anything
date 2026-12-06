# Redesign Anything verification map

This directory is the maintained source for verifying the user-facing behavior of Redesign Anything. Read the index before driving the app, then use the matching feature file as the recipe.

## Baseline preconditions

- Build with `npm run build` from the repository root, then run `scripts/doctor.mjs` and require `"verdict": "ready to drive"`.
- The leader MCP server runs with a disposable `--data-dir` (never `~/.redesign-anything/`), started via `scripts/server.mjs start`.
- `scripts/server.mjs status` must show `bridgePortOwner` equal to the leader PID before any live-sync proof.
- The fixture page is served at `http://127.0.0.1:43121/page.html` via `scripts/fixture-server.mjs start`.
- Chrome runs via `scripts/drive-extension.mjs launch` with the unpacked extension from `packages/extension/dist` and a fresh profile.
- Every rule created during verification targets the fixture origin only (`http://127.0.0.1:43121/`), because the user's own extension may be connected to the same leader.
- Start the long-lived pieces as background tasks in your harness; foreground teardown may reap them.

## Driving conventions

- Rule operations go through `scripts/mcp-call.mjs` with `--args-file` payloads from `../payloads/`.
- Browser operations use the same helper: `list_tabs`, `inspect_dom`, `get_computed_styles`, and `capture_screenshot` are MCP tools that reach the extension through the leader. Screenshot calls must pass `--image-out <evidence-dir>`; images never appear as base64 in console output or JSON evidence.
- Page state is read through `scripts/drive-extension.mjs probe` (style tags, computed color of `[data-probe]`, the zero-FOUC cache) — never by trusting a tool's return value alone.
- `scripts/drive-extension.mjs tabs` maps numeric Chrome `tabId` values (used by the MCP browser tools) to string CDP target ids (used by `--target`). Never mix the two; open fixture tabs with distinct query strings when the mapping must be deterministic.
- `scripts/drive-extension.mjs screenshot` is a direct CDP page capture. It is a reference image only and does not prove the MCP `capture_screenshot` tool.
- Floating-control, Popup, and Side Panel checks use the role-based CDP helpers: `widget` (Shadow DOM probe), `ax` (accessibility snapshot), `click`/`drag` (real `Input.dispatchMouseEvent` at a role/name locator), `popup` (real `chrome.action.openPopup()` plus dynamic target discovery by extension ID), `extension-target` (Popup or Side Panel discovery), and `close`. The Side Panel target from `extension-target --surface sidepanel` is a normal CDP target for `ax`, `click`, `eval`, and `screenshot`; it is not a page tab. Use `eval --expression-file <path>` for multi-line JavaScript on Windows.
- A failed surface check must stay failed: `popup` and `extension-target` report typed errors (`unsupported_browser`, `popup_open_failed`, `popup_target_not_found`, `surface_target_not_found`). Never substitute an extension HTML tab for the toolbar Popup.
- Record evidence by prefix under `../evidence/<runId>/`: `widget-`, `ax-`, `click-`, `drag-`, `popup-`, `sidepanel-`, `tabs-`, `storage-`, `disk-`, `probe-`, and PNG names such as `popup-connected.png` or `sidepanel-manager.png`.
- The disk store is the second read-only view of every rule claim: `rules.json`, `styles/`, and `history/` under the data dir.
- Replace `<RULE_ID>` placeholders in payload files with the id returned by the operation that created the rule (an `upsert_rule` tool call or the Side Panel create form).
- Wait 1–2 s after a rule operation before probing; sync is fast but not instantaneous, and after a leader restart the extension needs reloads to wake and reconnect.
- Restore a clean state after mutations: delete verification rules, keep the proof artifacts.

## Proof and skip reporting

- Capture the user action and the resulting state, not only the final screen.
- MCP proof includes the tool output (rule id, version, revisions) saved with `--out`, plus a disk read of `rules.json`.
- Page proof includes a `probe` result and, for visual claims, a screenshot.
- Record the feature ID and entry point used with every artifact under `../evidence/<runId>/`.
- Report an unreachable path with the attempted command and the unmet precondition.
- Do not report a skipped entry point as verified through a different path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior. It then uses exactly four H2 sections in this order.

1. `Sub-features` lists short IDs with one line for each behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with verify-redesign-anything` starts with `Preconditions:` and uses labeled bullets that pair each user action with an exact command and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

Keep implementation details out of the map. Name only user paths, stable handles, required state, commands, and observable proof.

## Features

- [MCP rule management](./mcp-rule-management.md) — the eight rule tools, disk persistence, revisions, ephemeral previews, and validation errors.
- [CSS rule injection](./css-rule-injection.md) — the extension applying matching rules to pages, cascade, zero-FOUC cache, and offline injection.
- [Live sync and hot reload](./live-sync-hot-reload.md) — server-driven changes reaching open pages without reloads, plus external `.css` edits.
- [Leader follower failover](./leader-follower-failover.md) — multi-process MCP sessions, forwarding, and leader takeover.
- [Page inspection and screenshots](./page-inspection-and-screenshots.md) — `list_tabs`, scoped `inspect_dom`, computed styles and geometry, and quota-gated PNG capture with temporary tab activation and redesign suppression.
- [Extension popup and side panel](./extension-popup-sidepanel.md) — the floating page control (pause/resume, drag, collapse, isolation, route and capture behavior), the real toolbar Popup (status, reconnect, origin and per-rule switches, Side Panel opening), and the Side Panel rule manager (grouped list with active-tab highlight, create/edit with live CSS preview, save with revisions, connected-only Restore and Undo, and delete tombstones).
