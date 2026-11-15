# Extension popup and side panel

The planned toolbar popup will show MCP connection status, a per-origin master toggle, and per-rule switches; the planned side panel will manage rules, CSS, and revision rollback. Today both pages show the CRXJS scaffold, with no rule controls.

**Status: not verifiable yet.** As of this map's writing, `src/popup/App.tsx` and `src/sidepanel/App.tsx` still render the CRXJS scaffold ("Vite + React + CRXJS" with logo links) — Slices 4 and 5 of the roadmap are not implemented. The manifest already wires `default_popup` (`src/popup/index.html`) and `side_panel` (`src/sidepanel/index.html`), so the pages open but show scaffold content.

## Sub-features

- `popup-status` — connection badge and manual reconnect (planned, Slice 4).
- `popup-toggles` — per-origin pause and per-rule switches for the active tab (planned, Slice 4).
- `sidepanel-manager` — grouped rule list, create/edit/delete, active-tab highlighting (planned, Slice 5).
- `sidepanel-editor` — live CSS editor with instant preview (planned, Slice 5).
- `sidepanel-history` — revision dropdown and undo (planned, Slice 5).

## How to get to it (user POV)

- Click the extension's toolbar action icon to open the popup.
- Open the side panel from Chrome's side panel menu or toolbar control. The current popup scaffold has no "Open in Side Panel" button.

## Driving it with verify-redesign-anything

Preconditions:

- Chrome launched with the extension (see SKILL.md Launch); fixture page open so the active tab has a meaningful URL.

Until the UI ships, the only honest checks are negative:

- **Popup scaffold.** Run `drive-extension.mjs open --url chrome-extension://<EXT_ID>/src/popup/index.html` (use the ID from the `service-worker-loader.js` target in `drive-extension.mjs targets`), then `drive-extension.mjs eval --target <targetId> --expression "document.body.innerText"`. Expected today: "Vite + React + CRXJS" and demo content, not rule controls.
- **Side panel scaffold.** Open `chrome-extension://<EXT_ID>/src/sidepanel/index.html` and run the same `eval` command. Expected today: the same scaffold, not a rule manager. Keep both results as evidence; do not report UI features as verified.
- When Slices 4–5 land, replace this section with ARIA-role-driven recipes per the map's conventions (roles and accessible names over coordinates), and add the popup/side panel checks to the [CSS rule injection](./css-rule-injection.md) pause-toggle journey.

## Gotchas

- Do not mistake the scaffold page rendering without errors for a working UI — assert on rule-specific content (connection badge text, rule rows), not on "page opened".
- The extension id changes per profile only when the key is absent; unpacked loads keep a stable id per profile, but never hardcode it — read it from `drive-extension.mjs targets` output each run.
