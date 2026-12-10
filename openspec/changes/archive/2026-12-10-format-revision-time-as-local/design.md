# Design

## Context

Revision timestamps are stored as epoch milliseconds (`RuleRevision.createdAt`) and rendered only in the Side Panel editor's revision `<select>`. `packages/extension/src/sidepanel/Editor.tsx` currently formats them with a hand-written UTC formatter: a fixed English month table, `getUTC*` accessors, and a literal `UTC` suffix. The panel runs in a Chrome extension page, so `navigator.language` and the OS timezone are the only locale signals available, and rendering must stay synchronous.

The existing panel test `renders stored revision metadata newest first with its summaries` asserts exact UTC strings, so it is the main test coupled to the old behavior. The requirement lives in `openspec/specs/sidepanel-rule-management`. See `proposal.md` for motivation.

## Goals / Non-Goals

**Goals:**

- Render each revision timestamp in the user's current locale and local timezone.
- Keep the option label shape (`Version N · timestamp · summary`) and list order.
- Make the formatter independently testable with a pinned locale and timezone, so tests do not depend on the machine running them.
- Keep the change confined to the Side Panel; no storage, schema, or sync change.

**Non-Goals:**

- Showing relative times ("2 hours ago") or updating labels while the panel stays open.
- Offering a user setting to choose the timezone or date format.
- Changing timestamps anywhere other than the revision select (no other surface renders them).
- Changing the stored `createdAt` precision or representation.

## Decisions

### Format with `Intl.DateTimeFormat` and the system defaults

Use `new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" })` where `locale` defaults to `undefined` (the browser's resolved locale) and no `timeZone` is passed (the runtime's local zone). This yields output such as `Nov 14, 2023, 12:30 PM` (en-US) or `14 de nov. de 2023, 09:30` (pt-BR, São Paulo), with locale-correct ordering and clock convention.

- **Why not keep the fixed English month table with local `get*` accessors:** it would fix the timezone but still not honor the user's locale, and the ticket asks for locale time.
- **Why `medium`/`short` and not `short`/`short`:** numeric dates (`11/14/23`) are compact but ambiguous across locales; month names read clearly inside the narrow select. The screenshot's existing label uses a month name, so visual density stays close.
- **Why no `timeZoneName`:** the value is already local to the viewer, so a zone suffix is noise in a select, and adding it would change the label length substantially.
- **Alternative: `Date.prototype.toLocaleString`:** same engine, but it hides the option set at each call site and cannot be memoized per locale. An explicit formatter keeps one documented configuration.

### Move the formatter into `sidepanel/lib/revision-time.ts`

The panel's `lib/` directory already holds pure, separately tested helpers (`rule-form.ts`, `preview.ts`, `sidepanel-state.ts`). Move `formatRevisionTimestamp` and the label composition `revisionOptionLabel` there, leaving the React component to render `revisionOptionLabel(revision)`.

- The formatter accepts an optional `{ locale, timeZone }` so unit tests pin both. Production calls pass nothing and get the system defaults.
- Formatters are memoized in a module-level map keyed by `locale|timeZone`. Output is purely a function of the formatter and the input instant, so reuse is safe and avoids constructing an ICU formatter for every option on every keystroke-driven re-render (up to 20 entries per render).
- Invalid input keeps today's behavior: a non-finite/NaN date falls back to `String(createdAt)` instead of `Invalid Date`. (Storage validation should make this unreachable; the fallback is a display guard.)
- `revisionHistory` (sort newest-first, bound to `MAX_RULE_REVISIONS`) stays in `Editor.tsx`; it is unrelated to formatting.

### Keep integration tests timezone-independent

The panel renders the formatter with system defaults, so hard-coded expected strings in `App.test.ts` would fail on another machine's locale or timezone. Update that test to derive the expected timestamp from `Intl.DateTimeFormat` with the same documented options for the runtime, and to assert that each option still carries its version and summary. Exact-value assertions — including a UTC→local shift — live in the new unit test with pinned `locale` and `timeZone`.

- **Alternative: pin `TZ`/`LANG` for the whole extension vitest project.** Rejected: it hides production-timezone bugs and depends on how each OS exposes locale to ICU.
- **Alternative: inject the formatter through props.** Rejected: adds a test-only seam through `App` for a pure module that is already directly unit-testable.

## Risks / Trade-offs

- [ICU output wording varies slightly between Node/ICU versions or locales] → Pin exact strings only for stable `en-US` output and assert timezone conversion with a fixed `timeZone`; keep the panel integration assertion derived from `Intl` rather than hard-coded locale text.
- [User's locale is exotic and produces a very long label inside a narrow select] → The option is in a native `<select>`; the label truncates visually without breaking the control. Acceptable for a metadata label.
- [The resolved timezone changes while the panel stays open] → The memoized formatter keeps the zone resolved at first use; the user sees the new zone after reopening the panel. Rare and out of scope.
- [Tests assert the absence of the literal `UTC`] → Only meaningful outside UTC machines; the exact-value unit tests carry the real regression signal.

## Open Questions

- None blocking. Whether to append a timezone abbreviation can be revisited if users report cross-timezone confusion; it is a one-option change and does not affect the spec.
