# Live sync and hot reload

While the extension's service worker is connected to the leader, every committed rule change on the server reaches matching open pages without a reload: creates and patches restyle the page immediately, disables remove styles immediately, and external edits to a rule's `.css` file on disk become a new version that also reaches the pages.

## Sub-features

- `hot-update` applies a patched rule to an already-open page without reload.
- `hot-remove` removes a disabled rule's styles from an open page without reload.
- `handshake-sync` converges extension and server rule stores on connect (both directions).
- `external-watch` detects a hand edit of `styles/<id>.css` (200 ms debounce) and commits it as a new revision.

## How to get to it (user POV)

- The user keeps a page open while an agent (or any MCP client) changes rules; the page restyles on its own.
- The user (or a tool) edits the rule's active `.css` file directly in the data dir; the server adopts the edit.

## Driving it with verify-redesign-anything

Preconditions:

- Leader live and confirmed via `scripts/server.mjs status` (`bridgePortOwner` equals the leader PID).
- Chrome open with the extension's service worker present in `drive-extension.mjs targets`; fixture page open (targetId from `open`); the fixture rule upserted and injected (see [CSS rule injection](./css-rule-injection.md)).

- **Hot update, no reload.** Run `mcp-call.mjs --data-dir <dir> --args-file .agents/skills/verify-redesign-anything/payloads/patch-css.json patch_rule_css` (rule CSS changes red → blue). Within a couple of seconds, `drive-extension.mjs probe --target <targetId>` shows `probeColor` `rgb(0, 68, 255)` with the page never reloaded.
- **Hot removal, no reload.** Run the toggle-off tool call, then probe immediately: `styles` is empty and the probe color is default — with no reload in between. Toggle back on afterwards.
- **Handshake sync both ways.** With the fixture page closed, upsert a new rule targeting the fixture URL, then open the page: the new rule is present on first load. Conversely, the user's own extension may push its rules into the leader's store — after any connect, `list_rules` can legitimately show rules you did not create; never delete those.
- **External watch.** Pick the rule's active stylesheet path (hex-encoded id) under `<dataDir>\styles\`, replace `#0044ff` with `#008800` in that file, wait ~1 s (200 ms debounce plus commit), then `mcp-call.mjs --data-dir <dir> get_rule '{"id":"<RULE_ID>"}'`: the CSS shows the new color, `version` incremented, and the new revision summary reads `External stylesheet edit`. A probe on the open page shows the green color without any tool call.
- **Proof.** Save probe results (`--out`) and mcp-call outputs; for the hot-update step, the absence of any `reload` command between patch and probe is the point — note the timestamps in the artifacts.

## Gotchas

- Confirm the leader is alive first. If the leader died, a tool call silently spawns a one-shot leader: disk commits happen, but no broadcast reaches the extension, and a probe will show stale styles. Restart the leader, reload the page (wake trigger), wait, and re-probe.
- Keep-alive pings every 20 s; a service worker may idle out and restart — reconnect is automatic on wake triggers but not instantaneous.
- The probe reflects `chrome.storage.local`, which lags the server by one broadcast round-trip; retry the probe after 1–2 s instead of declaring failure.
- External file edits are only adopted when content differs from the in-memory CSS; rewriting identical bytes creates no version (self-write suppression also prevents echo loops).
- The user's real extension may be connected to this leader: rules it syncs appear in `list_rules`. Verification rules must target the fixture origin only.
