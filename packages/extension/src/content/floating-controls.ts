/**
 * shared eligibility rules for the floating control.
 *
 * This module stays in the `document_start` injector graph: it imports only
 * the shared matcher, never view or bridge code. The lifecycle manager that
 * mounts the UI lives in `floating-controls-ui.ts` and runs in the separate
 * `document_idle` entry.
 */

import type { StyleRule } from "@redesign-anything/shared";
import { matchesUrl } from "@redesign-anything/shared";

/** The current document URL and origin. */
export interface FloatingControlLocation {
	href: string;
	origin: string;
}

/**
 * Whether at least one rule makes the floating control useful.
 *
 * Pause state is intentionally absent: a paused origin with a matching rule
 * still offers Resume.
 */
export function isFloatingControlEligible(
	rules: readonly StyleRule[],
	url: string,
): boolean {
	return rules.some(
		(rule) =>
			rule.enabled && rule.deletedAt === undefined && matchesUrl(rule, url),
	);
}
