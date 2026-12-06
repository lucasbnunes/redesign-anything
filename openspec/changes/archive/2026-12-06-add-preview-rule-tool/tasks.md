# Tasks

## 1. Shared contract for the preview operation and message

- [x] 1.1 Add `preview_rule` to `RULE_OPERATIONS` and define `PreviewRuleParamsSchema` in `packages/shared/src/rpc.ts`: `id` required, and exactly one of `css` (string) or `clear` (boolean); verify the shared RPC envelope tests pass with new cases that accept a set call and a clear call and reject params that supply both or neither.
- [x] 1.2 Add a leader-to-extension `preview-update` message type to the shared sync message contract, carrying the rule ID plus either a `CssPreviewEntrySchema` entry (css and base version) or an explicit clear marker; verify the shared message-validation tests accept valid set and clear payloads and reject a malformed entry.

## 2. Leader application, service, and delivery

- [x] 2.1 Implement `previewRule` on the leader `RuleApplication` and `RuleService`: read-only lookup that rejects unknown IDs with the existing `rule_not_found` code and tombstoned IDs with `rule_deleted`, normalizes CRLF to LF in supplied CSS, stamps `baseVersion` from the rule's current committed version, and returns the rule identity with that base version; verify service tests cover set, repeated set, idempotent clear, both error cases, and that no call mutates the rule's version, revisions, timestamps, or files.
- [x] 2.2 Add delivery and the missing-connection error: when at least one extension client is connected, the leader broadcasts the `preview-update` message through the extension sync layer and returns success; when none is connected, it returns a structured error naming the missing extension connection; verify a leader test with a fake extension socket observes the set and clear messages and that the error is returned with no socket.
- [x] 2.3 Wire follower forwarding: handle `preview_rule` in `dispatchOperation` and add it to the follower application so follower calls forward to the leader's `/rpc` endpoint like other rule operations; verify the forwarding tests show a follower `preview_rule` reaching the leader with identical validation results.

## 3. Extension background handler

- [x] 3.1 Handle the `preview-update` message in the background sync controller: write or remove only the `cssPreviews` entry for the named rule through the background storage adapter, and reject a malformed entry without storage changes; verify controller tests cover set, clear, malformed-entry rejection, and that a `cssPreviews` change still uploads nothing to the leader.

## 4. MCP stdio surface

- [x] 4.1 Register the `preview_rule` tool in `packages/mcp-server/src/server.ts`, add it to `RULE_TOOL_NAMES`, and write its description to state that it shows CSS on matching open pages without committing and that agents commit through `patch_rule_css` or `upsert_rule`; verify the stdio server test lists all twelve tools with correct required fields and a preview call returns the payload result shape.

## 5. Verification artifacts and integration checks

- [x] 5.1 Update the verification skill's tool enumerations (`.agents/skills/verify-redesign-anything/SKILL.md` and `features/mcp-rule-management.md`) to list `preview_rule`, add a `payloads/preview-rule.json` payload, and add a feature step that sets a preview, asserts matching pages show the preview CSS, and asserts `rules.json`, the rule version, and revision history are unchanged; verify the documented `mcp-call.mjs` command runs as written.
- [x] 5.2 Run the full test suite across the shared, mcp-server, and extension projects and confirm the existing preview-overlay, sidepanel preview, and sync-controller tests still pass alongside the new ones.

## Workflow follow-up

- Apply this change with the `openspec-apply-change` skill before starting any task.
- Archive the change after implementation review is satisfied.
