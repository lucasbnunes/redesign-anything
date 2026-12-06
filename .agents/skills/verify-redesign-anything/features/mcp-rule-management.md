# MCP rule management

An MCP agent creates, updates, patches, enables/disables, deletes, and reverts CSS rules through the server's eight stdio tools; every committed mutation is durable on disk with version history before it is broadcast. `preview_rule` is the exception by design: it shows ephemeral CSS on matching open pages without writing the rule store.

## Sub-features

- `upsert-create` creates a rule with a generated id at version 1.
- `upsert-update` updates an existing rule and bumps its version; it adds a revision when the CSS changes.
- `patch-atomic` applies ordered literal search-and-replace patches, all-or-nothing.
- `toggle` flips `enabled` without touching CSS or matching fields.
- `delete` tombstones the rule and removes its active stylesheet file.
- `revert` restores CSS from a previous revision as a new version.
- `preview` shows candidate CSS on matching open pages without committing; `clear: true` restores committed CSS.
- `list-get` reads rules back, with optional URL filtering.
- `validation` rejects malformed input with structured errors and no side effects.

## How to get to it (user POV)

- Any MCP client session spawns the server binary and calls one of the eight tools: `list_rules`, `get_rule`, `upsert_rule`, `patch_rule_css`, `toggle_rule`, `delete_rule`, `revert_rule`, `preview_rule`.
- There is no other entry point; the disk store under the data dir is the durable result the user's browser eventually receives.

## Driving it with verify-redesign-anything

Preconditions:

- Doctor reports ready; a leader runs with the run's disposable data dir.
- `scripts/server.mjs status` shows `bridgePortOwner` equal to the leader PID.
- No rule named `Fixture heading blue` exists (check with `list_rules` first).

- **Create a rule.** Run `node .agents/skills/verify-redesign-anything/scripts/mcp-call.mjs --data-dir <dir> --args-file .agents/skills/verify-redesign-anything/payloads/upsert-rule.json --out <evidence>/mcp-upsert.json upsert_rule`. Exit code 0, result contains a generated UUID `id`, `version: 1`, and one revision.
- **Confirm durability.** Run `Get-Content <dataDir>\rules.json` (and `Get-ChildItem <dataDir>\styles`). The rule appears in the index with the same id and version, and a stylesheet file named after the hex-encoded id exists.
- **Re-read through the tool.** Replace `<RULE_ID>` in `payloads/get-rule.json`, then run `mcp-call.mjs --data-dir <dir> --args-file .agents/skills/verify-redesign-anything/payloads/get-rule.json --out <evidence>/mcp-get.json get_rule`. The returned rule matches the disk record.
- **Update it.** Run `mcp-call.mjs --data-dir <dir> --args-file .agents/skills/verify-redesign-anything/payloads/patch-css.json --out <evidence>/mcp-patch.json patch_rule_css` (after replacing `<RULE_ID>`). Result shows `version: 2` and a `Patched CSS` revision; `rules.json` and `history/<hex-id>/2.css` reflect it.
- **Preview without committing.** Open the fixture page and map it with `drive-extension.mjs tabs`; record `rules.json` bytes and the rule's `version` and revision list from `get_rule`. Replace `<RULE_ID>` in `payloads/preview-rule.json`, then run `mcp-call.mjs --data-dir <dir> --args-file .agents/skills/verify-redesign-anything/payloads/preview-rule.json --out <evidence>/mcp-preview.json preview_rule`. Exit code 0; the result carries `id`, `baseVersion` equal to the current version, and `cleared: false`. Probe without reloading (`drive-extension.mjs probe --target <fixtureTargetId> --out <evidence>/probe-preview.json`): `[data-probe]` renders `rgb(0, 170, 0)` while the rule's committed CSS is still blue. Re-read `rules.json` and run `get_rule` again: the file bytes, `version`, and revisions are identical, and no `history/` entry was added.
- **Revert.** Read revision versions with `get_rule` as above. Replace `<RULE_ID>` in `payloads/revert-rule.json`, then run `mcp-call.mjs --data-dir <dir> --args-file .agents/skills/verify-redesign-anything/payloads/revert-rule.json --out <evidence>/mcp-revert.json revert_rule`. Result shows a new version whose CSS equals version 1's CSS.
- **Toggle.** Run `mcp-call.mjs --data-dir <dir> --args-file .agents/skills/verify-redesign-anything/payloads/toggle-off.json --out <evidence>/mcp-toggle-off.json toggle_rule`. Result shows `enabled: false` with unchanged CSS and URL fields; a follow-up `mcp-call.mjs --data-dir <dir> --out <evidence>/mcp-list-after-toggle.json list_rules` hides it without `includeDisabled`.
- **Delete.** Run `mcp-call.mjs --data-dir <dir> --args-file .agents/skills/verify-redesign-anything/payloads/delete-rule.json --out <evidence>/mcp-delete.json delete_rule`. Result shows a `deletedAt` tombstone; the matching `styles/<hex-id>.css` file is gone. `mcp-call.mjs --data-dir <dir> --args-file .agents/skills/verify-redesign-anything/payloads/get-rule.json --out <evidence>/mcp-get-tombstone.json get_rule` returns the tombstone; it errors only for an unknown ID.
- **Validation.** Replace `<RULE_ID>` in `payloads/patch-no-match.json`, then run `mcp-call.mjs --data-dir <dir> --args-file .agents/skills/verify-redesign-anything/payloads/patch-no-match.json --out <evidence>/mcp-validation-patch.json patch_rule_css`. Exit code 1 with the tool's error text identifying the failed patch; `rules.json` unchanged. Also run `mcp-call.mjs --data-dir <dir> --args-file .agents/skills/verify-redesign-anything/payloads/upsert-missing-name.json --out <evidence>/mcp-validation-upsert.json upsert_rule`. Expect a structured input-validation error and no rule creation.
- **Proof.** Every MCP call above saves its `--out` JSON in `evidence/<runId>/`; the disk reads are the second view.

## Gotchas

- Each patch field is `replacement`, not `replace` (PLAN.md's older spelling is wrong).
- `patch_rule_css` search blocks must match exactly once — zero or multiple matches abort the whole call with the failing index.
- Deleting a rule tombstones it; `upsert_rule` on that id is rejected, and `list_rules` never shows it again.
- Without a live leader, `mcp-call.mjs` becomes a one-shot leader itself: the call still commits to disk, but nothing is broadcast and the process dies on exit. Confirm the leader first (`scripts/server.mjs status`) whenever live behavior matters.
- Never aim rules at real sites — the user's own extension may be connected to this leader; the fixture origin `http://127.0.0.1:43121/` is the safe target.
- Use `--args-file` for arguments; inline JSON is mangled by Windows shells.
