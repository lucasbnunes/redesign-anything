/**
 * Rule form draft, defaults, and pre-commit validation.
 *
 * The form submits complete field state, so the draft keeps every field as
 * text the user typed and converts it into `upsert_rule` parameters only after
 * the client-side checks pass. Validation never touches the bridge: an
 * invalid draft cannot even reach the background, and the background repeats
 * the pattern check before it writes.
 */
import type { PatternType, StyleRule } from "@redesign-anything/shared";
import type { UpsertRuleParams } from "../../user-control";
import { isPatternValid } from "../../user-control/pattern";

/** The pattern types in the order the form offers them. */
export const RULE_PATTERN_TYPES: readonly PatternType[] = [
	"urlpattern",
	"glob",
	"prefix",
	"exact",
	"regex",
];

/** One editable rule, every field held as the user sees it. */
export interface RuleDraft {
	name: string;
	urlPattern: string;
	patternType: PatternType;
	css: string;
	enabled: boolean;
	/** Empty means the rule keeps its stored priority (or has none). */
	priority: string;
}

/** A draft for a new rule with the server's create defaults. */
export function emptyRuleDraft(): RuleDraft {
	return {
		name: "",
		urlPattern: "",
		patternType: "urlpattern",
		css: "",
		enabled: true,
		priority: "",
	};
}

/** Build a draft from one committed record. */
export function ruleDraftFrom(rule: StyleRule): RuleDraft {
	return {
		name: rule.name,
		urlPattern: rule.urlPattern,
		patternType: rule.patternType,
		css: rule.css,
		enabled: rule.enabled,
		priority: rule.priority === undefined ? "" : String(rule.priority),
	};
}

/** A validated draft, or the messages the user must resolve first. */
export type RuleDraftValidation =
	| { ok: true; params: UpsertRuleParams }
	| { ok: false; errors: readonly string[] };

/**
 * Validate one draft and build the commit parameters.
 *
 * `ruleId` is `null` for a create. Required fields are reported in form order
 * so the first message is always the topmost empty field, and the pattern is
 * compiled for its declared type exactly as the matcher will compile it.
 */
export function validateRuleDraft(
	draft: RuleDraft,
	ruleId: string | null,
): RuleDraftValidation {
	const errors: string[] = [];

	const name = draft.name.trim();
	const urlPattern = draft.urlPattern.trim();
	const css = draft.css.trim();

	if (name === "") {
		errors.push("Enter a rule name.");
	}
	if (urlPattern === "") {
		errors.push("Enter a URL pattern.");
	} else if (!isPatternValid(draft.patternType, urlPattern)) {
		errors.push(`The ${draft.patternType} URL pattern is not valid.`);
	}
	if (css === "") {
		errors.push("Enter the rule CSS.");
	}

	const priorityText = draft.priority.trim();
	let priority: number | undefined;
	if (priorityText !== "") {
		priority = Number(priorityText);
		if (!Number.isFinite(priority)) {
			errors.push("Enter the priority as a number.");
		}
	}

	if (errors.length > 0) {
		return { ok: false, errors };
	}

	return {
		ok: true,
		params: {
			...(ruleId === null ? {} : { id: ruleId }),
			name,
			urlPattern,
			patternType: draft.patternType,
			css,
			enabled: draft.enabled,
			...(priority === undefined ? {} : { priority }),
		},
	};
}
