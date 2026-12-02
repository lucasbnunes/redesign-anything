# Proposal

## Why

The Side Panel has no navigation: the rule list and the rule editor replace each other in one scrolling column, so users must scroll past every group to reach matching rules, and the only way out of the editor is a Discard action that also throws the draft away. Users cannot quickly focus on the rules for the page they are viewing, and they cannot safely move between the list and the editor while a draft is unsaved.

## What Changes

- Add a persistent tab bar to the Side Panel rule view with two views: **This page**, listing only the rules matching the active tab, and **All rules**, listing every non-deleted rule grouped by domain or pattern. The selected view survives storage refreshes and active-tab changes while the panel is open.
- Show the active page origin and the number of matching rules in the This page view, with an explicit unavailable state when the active tab is restricted or missing.
- Add explicit editor navigation: a **Back to rules** action in the editor header and an always-reachable navigation affordance that returns to the rule list.
- When navigation would leave an editor with unsaved changes, require confirmation before discarding the draft and removing the ephemeral preview. Cancelling keeps the editor and draft intact.
- Keep the existing behavior for creation, editing, enable/disable, delete, preview, and rollback unchanged; navigation is a presentation-layer change.
- Preserve accessible semantics: the tab bar is a labelled tablist with selected state and keyboard behavior, and the editor back action is a labelled button.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `sidepanel-rule-management`: the Side Panel gains view navigation between page-matching rules and all rules, and explicit editor navigation with confirmed draft discard.

## Impact

- `packages/extension/src/sidepanel/App.tsx`: view state, tab bar, filtered list rendering, back action, unsaved-draft confirmation.
- `packages/extension/src/sidepanel/Editor.tsx`: editor header back action and the confirmation surface.
- `packages/extension/src/sidepanel/lib/sidepanel-state.ts`: selector for the rules matching the active tab (derived from the existing highlighted IDs), with no storage or synchronization change.
- `packages/extension/src/sidepanel/test/App.test.ts` and side-panel integration tests: navigation, filter, and draft-guard coverage.
- No changes to storage schemas, the user-control contract, synchronization, the MCP server, the Popup, the floating control, or the manifest.
