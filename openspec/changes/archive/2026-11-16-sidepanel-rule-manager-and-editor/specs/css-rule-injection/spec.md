# Spec Delta

## ADDED Requirements

### Requirement: Ephemeral previews overlay committed CSS
While a valid preview entry exists for a rule that is eligible for injection on the current page, the injector SHALL use the preview CSS in that rule's style element in place of its committed CSS, keeping the same cascade position and leaving all other rules unchanged.

#### Scenario: Preview applies to a matching page
- **WHEN** a preview entry targets an enabled, non-deleted rule matching the current URL on an unpaused origin
- **THEN** the rule's style element contains the preview CSS in its normal cascade position

#### Scenario: Previewed rule is not eligible
- **WHEN** a preview entry targets a rule that is disabled, tombstoned, non-matching, or on a paused origin
- **THEN** no style element is injected for that rule and the preview has no visible effect

### Requirement: Preview changes reconcile open pages
The injector SHALL respond to changes to the preview storage entry by reconciling the current page without a reload, applying added or updated previews and removing previews whose entries disappeared.

#### Scenario: Preview written while a page is open
- **WHEN** a preview entry for a matching eligible rule is added or changed in extension storage
- **THEN** the open page's style element updates to the preview CSS without a reload

#### Scenario: Preview removed while a page is open
- **WHEN** the preview entry is removed from extension storage
- **THEN** the open page returns to the committed CSS without a reload

### Requirement: Previews never enter the startup cache or synchronization
The injector SHALL exclude preview CSS from the same-origin startup cache, and preview entries SHALL NOT modify stored rules or be synchronized to the leader; committed storage rules remain authoritative.

#### Scenario: Reload with an unsaved preview
- **WHEN** a page reloads while a preview is active and the preview was never saved
- **THEN** synchronous cache restoration and storage reconciliation apply only committed CSS

#### Scenario: Leader sync while a preview is active
- **WHEN** the extension synchronizes with the leader while a preview entry exists
- **THEN** no preview content is transferred and stored rule records are unchanged by the preview

### Requirement: Stale previews stop applying
A preview entry SHALL record the rule version it was based on, and the injector SHALL ignore a preview whose base version no longer equals the stored rule's version, applying the committed CSS instead.

#### Scenario: Agent updates the rule during preview
- **WHEN** a synchronized or local update advances the stored rule's version while a preview based on the older version exists
- **THEN** the page applies the new committed CSS and the stale preview has no effect
