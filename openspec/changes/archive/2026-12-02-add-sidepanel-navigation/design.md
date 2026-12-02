# Design

## Context

See `proposal.md` — Why. The Side Panel is a single component tree in `src/sidepanel/App.tsx` that renders either the grouped list or `Editor.tsx`; view state already lives in React (`editor: RuleEditorSession | null`). The controller in `lib/sidepanel-state.ts` owns storage and tab snapshots, already computes `highlightedRuleIds` from the active tab, and never needs to know which UI view is visible. The editor already removes its ephemeral preview through `PreviewWriter` when a session ends, and `handleDiscard` is the one path that closes an existing-rule editor.

The existing style is Tailwind utilities over HeroUI primitives, with inline confirmation patterns (delete) and accessible labels exported as constants for structural tests.

## Goals / Non-Goals

**Goals:**

- Make page-matching rules reachable in one click while keeping the complete list one click away.
- Make the editor reversible without discarding a draft by accident.
- Keep navigation a pure presentation concern: no storage, sync, user-control, or schema changes.
- Reuse the controller's existing active-tab matching so This page and highlighting cannot disagree.

**Non-Goals:**

- No URL/hash routing, history entries, or view persistence across panel close.
- No browser-tab switcher; navigation is inside the Side Panel only.
- No changes to create/edit/delete/revert behavior, the editor fields, or revision history.
- No new HeroUI dependency or modal framework.

## Decisions

### 1. Local `listView` state in `App`, defaulting to This page

Add `type RuleListView = "page" | "all"` and `const [listView, setListView] = useState<RuleListView>("page")` in `App`. The view survives controller refreshes because it is independent of the snapshot, and it resets only when the panel document is recreated.

Why default to This page: the Side Panel is opened for the page in view, and the mockups in `.impeccable/review/panel-page.png` show This page as the primary view. All rules is one click away and remains the fallback when page context is unavailable; the This page view then shows the explicit unavailable message required by the spec instead of hiding the tab.

Alternative: infer the view from the active tab on every snapshot read — rejected, because a tab change or storage refresh would silently move the user between views.

### 2. Derive page rules from the same matcher as highlighting

Add a pure selector to `lib/sidepanel-state.ts`:

```ts
export function selectPageRules(
  rules: readonly StyleRule[],
  tab: SidePanelTabContext,
): StyleRule[]
```

It returns non-deleted rules matching `tab.tab.url` in cascade order and an empty array for an unavailable tab. Refactor `selectHighlightedRuleIds` to map this selector to IDs, so the This page list and the highlight are guaranteed identical.

`App` computes `pageGroups = groupRules(selectPageRules(snapshot.rules, snapshot.tab))` for the This page view and uses `snapshot.groups` for All rules. No controller change is needed; grouping stays derived at render from the same snapshot.

Alternative: filter by `highlightedRuleIds` inside the component — workable but duplicates matching ownership and makes the pure selector untestable on its own.

### 3. Persistent tab bar rendered above either view, including the editor

Render a labelled `role="tablist"` with two `role="tab"` buttons above the error region and below the header, always visible while the panel is open, including while editing. Labels are exported constants (`THIS_PAGE_TAB_LABEL`, `ALL_RULES_TAB_LABEL`) with counts in visible text and `aria-selected` reflecting `listView`. The content area is a `role="tabpanel"` labelled by the selected tab.

Keyboard behavior follows the WAI-ARIA tabs pattern: Left/Right switch selection, Home/End select the first/last tab, and the selected tab carries `tabIndex={0}` while the other is `-1`. Styling reuses the existing slate border language: an underlined segmented bar, selected tab with a dark border/underline and `aria-selected`, not color alone.

Alternative: HeroUI `Tabs` — rejected because the repo pins HeroUI v3 and routing/selection state is trivial here; native buttons keep the structural-test pattern and the exact ARIA contract under our control.

### 4. Navigation requests pass through one guard

Introduce `navigateTo(view)` and `leaveEditor()` paths in `App`:

- `requestNavigate(view)` stores a `pendingNavigation: RuleListView | null`.
- If no editor is open, it sets `listView` immediately.
- If an editor is open and the draft is clean, it closes the editor through the existing discard cleanup and sets `listView`.
- If the draft is dirty, it only sets `pendingNavigation`; the current view, draft, and preview stay untouched.
- Confirming calls the existing discard cleanup (`previewWriter.remove`, clear editor/errors/notices) and then applies the pending view.
- Cancelling clears `pendingNavigation` only.

Dirty detection is a pure helper in `lib/rule-form.ts` or `App.tsx`:
`isDraftDirty(session, storedRule)` compares `session.draft` with `ruleDraftFrom(storedRule)` for an existing rule, or with `emptyRuleDraft()` for a create. It is evaluated when navigation is requested, not stored, so a storage update between request and confirmation is respected.

The editor receives `onBack: () => void` and renders a labelled **Back to rules** button in its header. Both the tab bar and Back call the same `requestNavigate` / `leaveEditor` path; there is no second discard implementation.

Alternative: `window.confirm` — rejected: not stylable, hard to assert structurally, and blocking.

### 5. Confirmation is an inline region, not a modal

While `pendingNavigation !== null`, render an accessible inline confirmation region (a labelled `role="alert"` or `fieldset`, matching the delete-confirmation pattern) with explicit **Leave without saving** and **Keep editing** buttons. The editor stays mounted and editable underneath; the region appears directly under the tab bar so it cannot be missed while the editor is scrolled.

Alternative: HeroUI modal — adds focus trapping and portal behavior for a two-action decision, and the existing delete confirmation already establishes the inline pattern.

### 6. Summary and empty states per view

- This page: heading with the eligible origin and `N rules match this page` (with correct singular/plural), each matching rule in its normal group structure (groups may be a single domain), plus the existing New rule action.
- This page, no matches: explicit `No rules match this page.` with the creation action still visible.
- This page, unavailable context: the existing explanation that no rules can be highlighted, reworded for the view (`Page context is unavailable, so no rules are listed here.`), while All rules stays usable.
- All rules: existing grouped list, count, empty state, and highlighting unchanged.

### 7. Tests stay structural

Extend `sidepanel/test/App.test.ts` using the existing `createElement` + `act` pattern and accessible names:

- tablist selection, filtered This page list, counts, and empty/unavailable states;
- view survives a storage refresh and an active-tab change;
- Back with a clean draft closes immediately;
- Back with a dirty draft shows the confirmation and does not call the bridge;
- Keep editing preserves draft and preview; confirm removes the preview and returns to the list;
- tabs and Back share the guard.

Controller tests gain `selectPageRules` coverage (eligible, unavailable, disabled rules, tombstones, cascade order). No integration-test changes are expected unless the tab labels are asserted in the existing harness.

## Risks / Trade-offs

- [View state resets on panel close] → Acceptable: navigation is per-session; default This page keeps the common case immediate.
- [A dirty create form blocks navigation even when only the name is typed] → Intended: any unsaved input is protected; the confirmation is one click away.
- [Storage changes the edited rule while the confirmation is open] → Dirty check runs at request time and the existing external-change notice still updates the baseline; confirming discards only the draft, never a stored record.
- [Tab bar duplicates the active-tab highlight on All rules] → All rules keeps highlighting for orientation; This page simply filters to the same set, so the two never disagree.
- [Arrow-key handling conflicts with screen-reader virtual cursors] → Follow the standard tabs pattern with roving tabindex and selection on focus, tested by key events.
- [Long list count/heading wraps awkwardly in a narrow panel] → Use `break-all` for the origin and small text; counts are plain words, not badges.

## Migration Plan

1. Add the `selectPageRules` selector and refactor highlighting to use it; unit tests first.
2. Add the tab bar, per-view rendering, and view state in `App`; existing list tests should pass with All rules selected explicitly where needed.
3. Add dirty detection and the guarded navigation confirmation; wire Back in `Editor`.
4. Extend component tests and run the extension test project plus typecheck.
5. No data migration or rollback work: no storage key, schema, or wire contract changes. Reverting the build restores the previous single-view UI with stored rules untouched.
