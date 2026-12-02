# CSS rule injection

The Chrome extension applies enabled, non-deleted rules whose URL pattern matches an HTTP(S) page. A valid same-origin `localStorage` cache can restore styles at `document_start`, before asynchronous storage reconciliation; stored rules also continue to apply while the MCP server is offline.

## Sub-features

- `inject-on-load` injects matching rules into a freshly loaded page.
- `standalone-startup-entry` builds the injector as a loader-free IIFE script that Chrome runs directly at `document_start`.
- `pattern-types` supports exact, prefix, glob, urlpattern, and regex patterns.
- `cascade` stacks multiple matching rules in deterministic order (priority, pattern tier, pattern length, id).
- `zero-fouc-cache` can restore styles synchronously from a valid same-origin cache before first paint.
- `offline` keeps injecting from `chrome.storage.local` while the MCP server is down.
- `toggle-delete-removal` drops styles on pages when a rule is disabled or deleted (after sync).

## How to get to it (user POV)

- Load the unpacked extension from `packages/extension/dist` in Chrome (done by the launch helper) and open any `http`/`https` page whose URL matches a stored rule.
- Rules reach the extension either from the MCP server (live sync) or from its own previously synced `chrome.storage.local` (offline).

## Driving it with verify-redesign-anything

Preconditions:

- Doctor ready; leader live (`scripts/server.mjs status` shows the port owner); fixture page at `http://127.0.0.1:43121/page.html`; Chrome launched with the extension loaded (`drive-extension.mjs targets` lists the `service-worker-loader.js` service worker).
- The fixture rule from `payloads/upsert-rule.json` has been upserted (see [MCP rule management](./mcp-rule-management.md)) and the extension has synced (open the fixture page once and confirm the style tag).

- **Injection on load.** Run `drive-extension.mjs open --url http://127.0.0.1:43121/page.html`, then `drive-extension.mjs probe --target <targetId>`. Expected: `styles` contains one entry whose id equals the upserted rule id, `probeColor` is `rgb(255, 0, 0)`, and `cache.ruleIds` contains that id.
- **Built manifest proof.** Run `npm run build --workspace @redesign-anything/extension`. The build runs `scripts/check-build.mjs` and must print `[check-build] OK: src/content/main.iife.js is standalone at document_start; 1 loader-based document_idle entry; no UI markers in the startup bundle.` Then read `packages/extension/dist/manifest.json`. The `document_start` entry lists `src/content/main.iife.js` and no `*loader*` file. The `document_idle` entry lists `assets/ui.ts-loader-*.js`. This proves that Chrome runs the injector directly and that the startup bundle has no UI code.
- **Warm cache before the first page script.** Sync the fixture rule and load the page once, so the origin cache exists. Then reload and run `drive-extension.mjs eval --target <targetId> --expression 'window.__verifyFirstScript'`. Expected: `styleIds` contains the rule id. The fixture records this snapshot in its first ordinary page script, so it proves that the standalone injector attached the cached style element before any page script ran. A loader-delayed injector leaves `styleIds` empty. Repeat the check on a second reload to keep the cache warm.
- **Visual proof.** Run `drive-extension.mjs screenshot --target <targetId> --file <evidence>\page-rule-active.png`; the heading renders red.
- **Cache restoration.** In the probe result, `cache.cacheVersion` is 1, `cache.origin` equals the fixture origin, and `cache.paused` is false. Reload and confirm the cached rule still appears. This verifies the cache path's result, not the exact first-paint timing.
- **Disable removes styles.** Run `mcp-call.mjs --data-dir <dir> --args-file .agents/skills/verify-redesign-anything/payloads/toggle-off.json --out <evidence>/mcp-toggle-off.json toggle_rule`, wait up to 2 s, then probe without reloading: `styles` is empty and `probeColor` is `rgb(0, 0, 0)`. Toggle back on with `payloads/toggle-on.json`, wait, and probe again without reloading: the style returns.
- **Offline injection.** Run `scripts/server.mjs stop`, then reload the page and probe: the style tag and computed color survive with the leader down (injection from `chrome.storage.local`). Restart the leader afterwards with `scripts/server.mjs start`.
- **Proof.** Save every probe with `--out <evidence>/probe-*.json` and keep the mcp-call outputs; the rule id must appear identically in the tool result, the probe's `styles[].id`, and the cache.

## Gotchas

- Content scripts match only `http`/`https` — `file://` pages are never styled; use the fixture origin.
- Branded Chrome ignores `--load-extension` since v137: a "successful" launch with zero styles means the extension never loaded; use a Playwright Chromium build or `REDESIGN_VERIFY_CHROME` (see SKILL.md Launch).
- Probes can be stale right after a leader restart: the extension reconnects on wake triggers and a one-minute alarm. Reload the page, wait a few seconds, and probe again before reporting failure.
- The localStorage cache is same-origin and reconciled on every load; it never applies rules for a different URL.
- The `[data-probe]` heading only changes color because the rule CSS uses `!important`; a page-level inline style would otherwise win — keep rule CSS carrying `!important` for deterministic probes.
- The server adopts external stylesheet text verbatim. A UTF-8 BOM can become part of the first selector and stop that CSS from matching; use a BOM-free edit when proving successful injection.
