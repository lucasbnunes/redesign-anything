# Proposal

## Why

The Side Panel revision history renders every revision timestamp as a fixed UTC label (`14 Nov 2023, 12:30 UTC`). Users compare revision times with the clock on their own machine, so a UTC value forces mental timezone arithmetic and makes recent edits look hours away from now. The ticket asks for the revision select to show the user's current locale time instead.

## What Changes

- Render revision timestamps in the user's current locale and timezone instead of a hard-coded English/UTC format.
- Keep the revision option label shape (`Version N · timestamp · summary`) and the newest-first order unchanged; only the timestamp text changes.
- Extract the timestamp formatting into a small, testable module so the locale/timezone behavior is unit-tested directly and the panel tests stop depending on the machine timezone.
- Update the panel tests that currently assert UTC text so they verify local formatting without assuming a machine locale or timezone.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `sidepanel-rule-management`: the "Revision history is visible for each rule" requirement now states that revision timestamps are shown in the user's current locale and timezone, not as fixed UTC text.

## Impact

- `packages/extension/src/sidepanel/Editor.tsx`: replace the hard-coded UTC formatter and its month table with a locale-aware formatter.
- `packages/extension/src/sidepanel/lib/revision-time.ts` (new): pure timestamp formatter with optional locale/timezone override for tests.
- `packages/extension/src/sidepanel/test/App.test.ts`: revision-history expectations lose the UTC assumption.
- `packages/extension/src/sidepanel/test/revision-time.test.ts` (new): locale, timezone, boundary, and invalid-input coverage.
- `openspec/specs/sidepanel-rule-management`: requirement delta for locale-aware timestamps.
- No schema, storage, MCP, or wire-format change: revision `createdAt` values stay as epoch milliseconds.
