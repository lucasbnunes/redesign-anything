/**
 * Rule create and edit form.
 *
 * The form owns no state of its own: the draft, the validation messages, the
 * external-change notice, and the in-flight flag all arrive from {@link App},
 * which also performs the commit. Every control is labelled so the interface
 * is usable with a screen reader and with structural tests.
 *
 * A revision-history control belongs here in the follow-up slice; this form
 * deliberately leaves that region out.
 */
import { Button } from "@heroui/react/button";
import { Switch } from "@heroui/react/switch";
import type { PatternType } from "@redesign-anything/shared";
import type { RuleDraft } from "./lib/rule-form";
import { RULE_PATTERN_TYPES } from "./lib/rule-form";

/** The accessible name of the name field. */
export const RULE_NAME_LABEL = "Rule name";

/** The accessible name of the URL pattern field. */
export const RULE_PATTERN_LABEL = "URL pattern";

/** The accessible name of the pattern-type field. */
export const RULE_PATTERN_TYPE_LABEL = "Pattern type";

/** The accessible name of the CSS field. */
export const RULE_CSS_LABEL = "CSS";

/** The accessible name of the priority field. */
export const RULE_PRIORITY_LABEL = "Priority";

/** The accessible name of the enabled switch. */
export const RULE_ENABLED_LABEL = "Rule enabled";

/** The accessible name of the commit action. */
export const SAVE_RULE_LABEL = "Save rule";

/** The accessible name of the discard action. */
export const DISCARD_RULE_LABEL = "Discard changes";

/** The accessible name of the validation summary. */
export const RULE_FORM_ERRORS_LABEL = "Rule form errors";

/** The human label of each pattern type. */
const PATTERN_TYPE_LABELS: Record<PatternType, string> = {
	urlpattern: "URLPattern",
	glob: "Glob",
	prefix: "Prefix",
	exact: "Exact",
	regex: "Regular expression",
};

/** One open editor: a new rule (`null` id) or one stored rule. */
export interface RuleEditorSession {
	/** The edited rule ID, or `null` for a create. */
	ruleId: string | null;
	draft: RuleDraft;
	/** The stored version the draft previews against, or `null` on create. */
	baselineVersion: number | null;
}

/** Props for {@link RuleEditor}. */
export interface RuleEditorProps {
	session: RuleEditorSession;
	/** Pre-commit validation messages; empty when the draft is committable. */
	errors: readonly string[];
	/** Set when storage changed the edited rule while the editor was open. */
	externalNotice: string | null;
	isSaving: boolean;
	onDraftChange(draft: RuleDraft): void;
	onSave(): void;
	onDiscard(): void;
}

const FIELD_CLASS =
	"w-full rounded-md border border-slate-300 px-2 py-1 text-sm text-slate-900";
const FIELD_LABEL_CLASS = "text-xs font-medium text-slate-700";
const FIELD_WRAPPER_CLASS = "flex flex-col gap-1";

export default function RuleEditor({
	session,
	errors,
	externalNotice,
	isSaving,
	onDraftChange,
	onSave,
	onDiscard,
}: RuleEditorProps) {
	const { draft } = session;
	const heading = session.ruleId === null ? "New rule" : "Edit rule";
	const disabled = isSaving;

	const update = (patch: Partial<RuleDraft>): void => {
		onDraftChange({ ...draft, ...patch });
	};

	return (
		<section
			aria-label={session.ruleId === null ? "Create rule" : "Edit rule"}
			aria-busy={isSaving}
			className="flex flex-col gap-3 rounded-md border border-slate-200 p-3"
		>
			<header className="flex items-baseline justify-between gap-2">
				<h2 className="text-sm font-semibold">{heading}</h2>
				{session.baselineVersion === null ? null : (
					<span className="text-xs text-slate-500">
						Version {session.baselineVersion}
					</span>
				)}
			</header>

			{externalNotice === null ? null : (
				<p
					role="status"
					data-external-change="true"
					className="rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-900"
				>
					{externalNotice}
				</p>
			)}

			{errors.length === 0 ? null : (
				<ul
					role="alert"
					aria-label={RULE_FORM_ERRORS_LABEL}
					className="flex flex-col gap-1 rounded-md bg-red-50 px-3 py-2 text-xs text-red-800"
				>
					{errors.map((message) => (
						<li key={message}>{message}</li>
					))}
				</ul>
			)}

			<div className={FIELD_WRAPPER_CLASS}>
				<label className={FIELD_LABEL_CLASS} htmlFor="sidepanel-rule-name">
					{RULE_NAME_LABEL}
				</label>
				<input
					id="sidepanel-rule-name"
					aria-label={RULE_NAME_LABEL}
					className={FIELD_CLASS}
					value={draft.name}
					disabled={disabled}
					onChange={(event) => update({ name: event.target.value })}
				/>
			</div>

			<div className={FIELD_WRAPPER_CLASS}>
				<label className={FIELD_LABEL_CLASS} htmlFor="sidepanel-rule-pattern">
					{RULE_PATTERN_LABEL}
				</label>
				<input
					id="sidepanel-rule-pattern"
					aria-label={RULE_PATTERN_LABEL}
					className={`${FIELD_CLASS} font-mono`}
					value={draft.urlPattern}
					disabled={disabled}
					onChange={(event) => update({ urlPattern: event.target.value })}
				/>
			</div>

			<div className={FIELD_WRAPPER_CLASS}>
				<label
					className={FIELD_LABEL_CLASS}
					htmlFor="sidepanel-rule-pattern-type"
				>
					{RULE_PATTERN_TYPE_LABEL}
				</label>
				<select
					id="sidepanel-rule-pattern-type"
					aria-label={RULE_PATTERN_TYPE_LABEL}
					className={FIELD_CLASS}
					value={draft.patternType}
					disabled={disabled}
					onChange={(event) =>
						update({ patternType: event.target.value as PatternType })
					}
				>
					{RULE_PATTERN_TYPES.map((type) => (
						<option key={type} value={type}>
							{PATTERN_TYPE_LABELS[type]}
						</option>
					))}
				</select>
			</div>

			<div className={FIELD_WRAPPER_CLASS}>
				<label className={FIELD_LABEL_CLASS} htmlFor="sidepanel-rule-css">
					{RULE_CSS_LABEL}
				</label>
				<textarea
					id="sidepanel-rule-css"
					aria-label={RULE_CSS_LABEL}
					className={`${FIELD_CLASS} font-mono`}
					rows={8}
					value={draft.css}
					disabled={disabled}
					onChange={(event) => update({ css: event.target.value })}
				/>
			</div>

			<div className="flex items-end justify-between gap-3">
				<div className={FIELD_WRAPPER_CLASS}>
					<label
						className={FIELD_LABEL_CLASS}
						htmlFor="sidepanel-rule-priority"
					>
						{RULE_PRIORITY_LABEL}
					</label>
					<input
						id="sidepanel-rule-priority"
						aria-label={RULE_PRIORITY_LABEL}
						className="w-24 rounded-md border border-slate-300 px-2 py-1 text-sm text-slate-900"
						inputMode="numeric"
						value={draft.priority}
						disabled={disabled}
						onChange={(event) => update({ priority: event.target.value })}
					/>
				</div>

				<Switch
					size="sm"
					aria-label={RULE_ENABLED_LABEL}
					isSelected={draft.enabled}
					isDisabled={disabled}
					onChange={(selected: boolean) => update({ enabled: selected })}
				>
					<Switch.Content>
						<Switch.Control>
							<Switch.Thumb />
						</Switch.Control>
						<span className="text-xs text-slate-700">
							{draft.enabled ? "Enabled" : "Disabled"}
						</span>
					</Switch.Content>
				</Switch>
			</div>

			<div className="flex items-center gap-2">
				<Button
					size="sm"
					variant="primary"
					aria-label={SAVE_RULE_LABEL}
					isDisabled={disabled}
					onPress={onSave}
				>
					{isSaving ? "Saving…" : "Save"}
				</Button>
				<Button
					size="sm"
					variant="secondary"
					aria-label={DISCARD_RULE_LABEL}
					isDisabled={disabled}
					onPress={onDiscard}
				>
					Discard
				</Button>
			</div>
		</section>
	);
}
