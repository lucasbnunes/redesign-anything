# MCP rule management

An MCP agent creates, updates, patches, enables/disables, deletes, and reverts CSS rules through the server's seven stdio tools; every mutation is durable on disk with version history before it is broadcast.

## Sub-features

- `upsert-create` creates a rule with a generated id at version 1.
- `upsert-update` updates an existing rule, bumping version and adding a revision.
- `patch-atomic` applies ordered literal search-and-replace patches, all-or-nothing.
- `toggle` flips `enabled` without touching CSS or matching fields.
- `delete` tombstones the rule and removes its active stylesheet file.
- `revert` restores CSS from a previous revision as a new version.
- `list-get` reads rules back, with optional URL filtering.
- `validation` rejects malformed input with structured errors and no side effects.

## How to get to it (user POV)

- Any MCP client session spawns the server binary and calls one of the seven tools: `list_rules`, `get_rule`, `upsert_rule`, `patch_rule_css`, `toggle_rule`, `delete_rule`, `revert_rule`.
- There is no other entry point; the disk store under the data dir is the durable result the user's browser eventually receives.

## Driving it with verify-redesign-anything

Preconditions:

- Doctor reports ready; a leader runs with the run's disposable data dir.
- `scripts/server.mjs status` shows `bridgePortOwner` equal to the leader PID.
- No rule named `Fixture heading blue` exists (check with `list_rules` first).

- **Create a rule.** Run `node .agents/skills/verify-redesign-anything/scripts/mcp-call.mjs --data-dir <dir> --args-file .agents/skills/verify-redesign-anything/payloads/upsert-rule.json --out <evidence>/mcp-upsert.json upsert_rule`. Exit code 0, result contains a generated UUID `id`, `version: 1`, and one revision.
- **Confirm durability.** Run `Get-Content <dataDir>\rules.json` (and `Get-ChildItem <dataDir>\styles`). The rule appears in the index with the same id and version, and a stylesheet file named after the hex-encoded id exists.
- **Re-read through the tool.** Run `mcp-call.mjs --data-dir <dir> get_rule '{"id":"<RULE_ID>"}'`. The returned rule matches the disk record.
- **Update it.** Run `mcp-call.mjs --data-dir <dir> --args-file .agents/skills/verify-redesign-anything/payloads/patch-css.json patch_rule_css` (after replacing `<RULE_ID>`). Result shows `version: 2` and a `Patched CSS` revision; `rules.json` and `history/<hex-id>/2.css` reflect it.
- **Revert.** Run `mcp-call.mjs --data-dir <dir> get_rule '{"id":"<RULE_ID>"}'` to read revision versions, then `mcp-call.mjs --data-dir <dir> revert_rule '{"id":"<RULE_ID>","version":1}'`. Result shows a new version whose CSS equals version 1's CSS.
- **Toggle.** Run `mcp-call.mjs --data-dir <dir> --args-file .agents/skills/verify-redesign-anything/payloads/toggle-off.json toggle_rule`. Result shows `enabled: false` with unchanged CSS and URL fields; a follow-up `list_rules` without `includeDisabled` hides it.
- **Delete.** Run `mcp-call.mjs --data-dir <dir> --args-file .agents/skills/verify-redesign-anything/payloads/delete-rule.json delete_rule`. Result shows a `deletedAt` tombstone; the matching `styles/<hex-id>.css` file is gone; `get_rule` on that id now errors.
- **Validation.** Run `mcp-call.mjs --data-dir <dir> patch_rule_css '{"id":"<RULE_ID>","patches":[{"search":"nothing-matches-this","replacement":"x"}]}'`. Exit code 1 with the tool's error text identifying the failed patch; `rules.json` unchanged. Also try `upsert_rule` missing `name` — a structured input-validation error, exit 1, no rule created.
- **Proof.** Every step above leaves its `--out` JSON in `evidence/<runId>/`; the disk reads are the second view.

## Gotchas

- Each patch field is `replacement`, not `replace` (PLAN.md's older spelling is wrong).
- `patch_rule_css` search blocks must match exactly once — zero or multiple matches abort the whole call with the failing index.
- Deleting a rule tombstones it; `upsert_rule` on that id is rejected, and `list_rules` never shows it again.
- Without a live leader, `mcp-call.mjs` becomes a one-shot leader itself: the call still commits to disk, but nothing is broadcast and the process dies on exit. Confirm the leader first (`scripts/server.mjs status`) whenever live behavior matters.
- Never aim rules at real sites — the user's own extension may be connected to this leader; the fixture origin `http://127.0.0.1:43121/` is the safe target.
- Use `--args-file` for arguments; inline JSON is mangled by Windows shells.
