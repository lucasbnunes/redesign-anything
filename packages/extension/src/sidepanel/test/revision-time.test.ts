/**
 * Revision timestamp formatting tests.
 *
 * Both locale and timezone are pinned so the expectations describe the
 * formatter contract instead of the machine running the suite.
 */
import type { RuleRevision } from "@redesign-anything/shared";
import { describe, expect, it } from "vitest";
import {
	formatRevisionTimestamp,
	revisionOptionLabel,
} from "../lib/revision-time";

/** 2023-11-14T12:30:00Z. */
const INSTANT = Date.UTC(2023, 10, 14, 12, 30);

function revision(overrides: Partial<RuleRevision> = {}): RuleRevision {
	return { version: 1, createdAt: INSTANT, ...overrides };
}

describe("formatRevisionTimestamp", () => {
	it("renders the instant with the pinned locale and timezone", () => {
		expect(
			formatRevisionTimestamp(INSTANT, { locale: "en-US", timeZone: "UTC" }),
		).toBe("Nov 14, 2023, 12:30 PM");
	});

	it("converts UTC to the user's timezone without a UTC suffix", () => {
		const local = formatRevisionTimestamp(INSTANT, {
			locale: "pt-BR",
			timeZone: "America/Sao_Paulo",
		});

		expect(local).toBe("14 de nov. de 2023, 09:30");
		expect(local).not.toContain("UTC");
	});

	it("uses the runtime's locale and timezone when no options are given", () => {
		expect(formatRevisionTimestamp(INSTANT)).toBe(
			new Intl.DateTimeFormat(undefined, {
				dateStyle: "medium",
				timeStyle: "short",
			}).format(new Date(INSTANT)),
		);
	});

	it("falls back to the raw value for an unusable timestamp", () => {
		expect(formatRevisionTimestamp(Number.NaN)).toBe("NaN");
		expect(formatRevisionTimestamp(Number.POSITIVE_INFINITY)).toBe("Infinity");
		expect(formatRevisionTimestamp(Number.MAX_VALUE)).toBe(
			String(Number.MAX_VALUE),
		);
	});
});

describe("revisionOptionLabel", () => {
	it("composes version, timestamp, and summary", () => {
		expect(
			revisionOptionLabel(
				revision({ version: 3, summary: "Renamed pattern" }),
				{
					locale: "en-US",
					timeZone: "UTC",
				},
			),
		).toBe("Version 3 · Nov 14, 2023, 12:30 PM · Renamed pattern");
	});

	it("omits an absent summary", () => {
		expect(
			revisionOptionLabel(revision({ version: 1 }), {
				locale: "en-US",
				timeZone: "UTC",
			}),
		).toBe("Version 1 · Nov 14, 2023, 12:30 PM");
	});

	it("omits a blank summary", () => {
		expect(
			revisionOptionLabel(revision({ version: 2, summary: "   " }), {
				locale: "en-US",
				timeZone: "UTC",
			}),
		).toBe("Version 2 · Nov 14, 2023, 12:30 PM");
	});
});
