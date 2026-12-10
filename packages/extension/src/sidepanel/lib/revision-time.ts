/**
 * Revision timestamp and option-label formatting.
 *
 * Revision timestamps are epoch milliseconds and are shown only in the Side
 * Panel revision select. The text is formatted with `Intl.DateTimeFormat`
 * using the browser's resolved locale and the runtime's local timezone, so a
 * user compares a revision with the clock on their own machine instead of
 * converting from UTC. Callers may pin both values; the unit tests do, which
 * keeps their expectations independent of the machine running them.
 */
import type { RuleRevision } from "@redesign-anything/shared";

/** Explicit locale and timezone overrides for {@link formatRevisionTimestamp}. */
export interface RevisionTimeOptions {
	/** A BCP 47 locale tag; omitted means the browser's resolved locale. */
	locale?: string;
	/** An IANA timezone name; omitted means the runtime's local timezone. */
	timeZone?: string;
}

/** The fixed shape of a revision timestamp: a readable date and local time. */
const DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
	dateStyle: "medium",
	timeStyle: "short",
};

/**
 * Formatters are expensive to build and depend only on their locale and
 * timezone, so one instance is reused per pair instead of being rebuilt for
 * every revision on every render.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(options: RevisionTimeOptions): Intl.DateTimeFormat {
	const key = `${options.locale ?? ""}\u0000${options.timeZone ?? ""}`;
	const cached = formatters.get(key);
	if (cached !== undefined) {
		return cached;
	}
	const formatter = new Intl.DateTimeFormat(options.locale, {
		...DATE_TIME_OPTIONS,
		...(options.timeZone === undefined ? {} : { timeZone: options.timeZone }),
	});
	formatters.set(key, formatter);
	return formatter;
}

/**
 * Render one revision timestamp in the user's locale and local timezone.
 *
 * An unusable timestamp (not a finite number, or outside the Date range)
 * falls back to its raw value instead of rendering `Invalid Date`; storage
 * validation should make that unreachable.
 */
export function formatRevisionTimestamp(
	createdAt: number,
	options: RevisionTimeOptions = {},
): string {
	const date = new Date(createdAt);
	if (Number.isNaN(date.getTime())) {
		return String(createdAt);
	}
	return formatterFor(options).format(date);
}

/**
 * Compose one revision option: version, timestamp, and the optional summary.
 *
 * The summary is skipped when absent or blank so the label never ends with a
 * dangling separator.
 */
export function revisionOptionLabel(
	revision: RuleRevision,
	options: RevisionTimeOptions = {},
): string {
	const parts = [
		`Version ${revision.version}`,
		formatRevisionTimestamp(revision.createdAt, options),
	];
	const summary = revision.summary?.trim() ?? "";
	if (summary !== "") {
		parts.push(summary);
	}
	return parts.join(" · ");
}
