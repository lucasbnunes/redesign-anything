# CSS rule injection

The Chrome extension applies every enabled rule whose URL pattern matches the page: a `<style data-redesign-id="<rule id>">` tag is attached at `document_start` (zero FOUC, backed by a same-origin `localStorage` cache), and computed styles on the page change accordingly — even when the MCP server is offline.

## Sub-features

- `inject-on-load` injects matching rules into a freshly loaded page.
- `pattern-types` supports exact, prefix, glob, urlpattern, and regex patterns.
- `cascade` stacks multiple matching rules in deterministic order (priority, pattern tier, pattern length, id).
- `zero-fouc-cache` restores styles synchronously from `localStorage` before first paint.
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
- **Visual proof.** Run `drive-extension.mjs screenshot --target <targetId> --file <evidence>\page-rule-active.png`; the heading renders red.
- **Zero-FOUC cache.** In the probe result, `cache.cacheVersion` is 1, `cache.origin` equals the fixture origin, and `cache.paused` is false. A second reload injects the same style before the page paints (styles present in the same probe shape).
- **Disable removes styles.** Run the toggle-off tool call, then `drive-extension.mjs reload --target <targetId>` and probe: `styles` is empty and `probeColor` is `rgb(0, 0, 0)`. Toggle back on, reload, probe: the style returns.
- **Offline injection.** Run `scripts/server.mjs stop`, then reload the page and probe: the style tag and computed color survive with the leader down (injection from `chrome.storage.local`). Restart the leader afterwards with `scripts/server.mjs start`.
- **Proof.** Save every probe with `--out <evidence>/probe-*.json` and keep the mcp-call outputs; the rule id must appear identically in the tool result, the probe's `styles[].id`, and the cache.

## Gotchas

- Content scripts match only `http`/`https` — `file://` pages are never styled; use the fixture origin.
- Branded Chrome ignores `--load-extension` since v137: a "successful" launch with zero styles means the extension never loaded; use a Playwright Chromium build or `REDESIGN_VERIFY_CHROME` (see SKILL.md Launch).
- Probes can be stale right after a leader restart: the extension reconnects on wake triggers and a one-minute alarm. Reload the page, wait a few seconds, and probe again before reporting failure.
- The localStorage cache is same-origin and reconciled on every load; it never applies rules for a different URL.
- The `[data-probe]` heading only changes color because the rule CSS uses `!important`; a page-level inline style would otherwise win — keep rule CSS carrying `!important` for deterministic probes.
