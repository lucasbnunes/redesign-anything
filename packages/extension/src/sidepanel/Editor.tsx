/**
 * Rule create and edit form.
 *
 * The form owns no state of its own: the draft, the validation messages, the
 * external-change notice, the revision selection, and the in-flight flags all
 * arrive from {@link App}, which also performs the commit, the revert, and the
 * undo. Every control is labelled so the interface is usable with a screen
 * reader and with structural tests.
 *
 * The revision region renders stored metadata only. It stays readable while
 * offline; the rollback actions are disabled until the polled connection
 * status reports an open leader socket, because historical CSS exists only on
 * the server.
 */
import { Button } from "@heroui/react/button";
import { Switch } from "@heroui/react/switch";
import type { PatternType, RuleRevision } from "@redesign-anything/shared";
import { MAX_RULE_REVISIONS } from "@redesign-anything/shared";
import CssCodeEditor from "./CssCodeEditor";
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

/** The accessible name of the editor navigation action. */
export const BACK_TO_RULES_LABEL = "Back to rules";

/** The accessible name of the validation summary. */
export const RULE_FORM_ERRORS_LABEL = "Rule form errors";

/** The accessible name of the revision-history region. */
export const REVISION_HISTORY_LABEL = "Revision history";

/** The accessible name of the revision dropdown. */
export const REVISION_SELECT_LABEL = "Revision to restore";

/** The accessible name of the per-revision revert action. */
export const REVERT_REVISION_LABEL = "Restore selected revision";

/** The accessible name of the version-less revert action. */
export const UNDO_REVISION_LABEL = "Undo last CSS change";

/** The text of the empty revision history. */
export const REVISION_EMPTY_LABEL = "This rule has no stored revisions yet.";

/** The explicit explanation shown whenever rollback is unavailable. */
export const REVISION_OFFLINE_MESSAGE =
	"Rollback requires the server. Revert and Undo stay unavailable until the MCP server is connected.";

/** The option label of an empty revision selection. */
const NO_REVISION_LABEL = "Select a revision";

const MONTH_LABELS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
] as const;

/**
 * Render one revision timestamp as a fixed UTC label.
 *
 * A fixed format keeps the same text in every browser locale, which keeps the
 * history deterministic for tests and for users who compare two panels.
 */
export function formatRevisionTimestamp(createdAt: number): string {
	const date = new Date(createdAt);
	if (Number.isNaN(date.getTime())) {
		return String(createdAt);
	}
	const pad = (value: number): string => String(value).padStart(2, "0");
	const month = MONTH_LABELS[date.getUTCMonth()] ?? "";
	return `${pad(date.getUTCDate())} ${month} ${date.getUTCFullYear()}, ${pad(
		date.getUTCHours(),
	)}:${pad(date.getUTCMinutes())} UTC`;
}

/** One revision option: version, timestamp, and the optional summary. */
export function revisionOptionLabel(revision: RuleRevision): string {
	const parts = [
		`Version ${revision.version}`,
		formatRevisionTimestamp(revision.createdAt),
	];
	const summary = revision.summary?.trim() ?? "";
	if (summary !== "") {
		parts.push(summary);
	}
	return parts.join(" · ");
}

/**
 * Select the visible revision history: newest first and bounded.
 *
 * Storage already caps the list, but the sort and the bound are repeated here
 * so an out-of-order or oversized record can never widen the render.
 */
export function revisionHistory(
	revisions: readonly RuleRevision[],
): RuleRevision[] {
	return [...revisions]
		.sort((a, b) => b.version - a.version)
		.slice(0, MAX_RULE_REVISIONS);
}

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
	/** The stored revision metadata of the edited rule, unsorted. */
	revisions: readonly RuleRevision[];
	/** The version the user selected for a targeted revert, if any. */
	revisionSelection: number | null;
	/** The polled leader connection: rollback is connected-only. */
	connected: boolean;
	isSaving: boolean;
	isReverting: boolean;
	onDraftChange(draft: RuleDraft): void;
	onSave(): void;
	onDiscard(): void;
	/** Leave the editor through the shared unsaved-draft guard. */
	onBack(): void;
	onSelectRevision(version: number | null): void;
	/** Revert to one stored revision version. */
	onRevert(version: number): void;
	/** Revert without a version; the leader picks the preceding snapshot. */
	onUndo(): void;
}

const FIELD_BASE =
	"h-9 rounded-lg border border-border-secondary bg-field px-3 text-sm text-field-foreground transition-colors placeholder:text-field-placeholder focus:border-field-border-focus focus:outline-none focus:ring-2 focus:ring-focus/20 disabled:cursor-not-allowed disabled:bg-surface-secondary disabled:text-muted";
const FIELD_CLASS = `${FIELD_BASE} w-full`;
const FIELD_LABEL_CLASS = "text-xs font-medium text-muted";
const FIELD_WRAPPER_CLASS = "flex flex-col gap-2";

export default function RuleEditor({
	session,
	errors,
	externalNotice,
	revisions,
	revisionSelection,
	connected,
	isSaving,
	isReverting,
	onDraftChange,
	onSave,
	onDiscard,
	onBack,
	onSelectRevision,
	onRevert,
	onUndo,
}: RuleEditorProps) {
	const { draft } = session;
	const heading = session.ruleId === null ? "New rule" : "Edit rule";
	const disabled = isSaving || isReverting;
	const history = revisionHistory(revisions);
	const rollbackDisabled = disabled || !connected;

	const update = (patch: Partial<RuleDraft>): void => {
		onDraftChange({ ...draft, ...patch });
	};

	return (
		<section
			aria-label={session.ruleId === null ? "Create rule" : "Edit rule"}
			aria-busy={isSaving}
			className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-4"
		>
			<header className="flex items-center justify-between gap-2">
				<div className="flex min-w-0 items-center gap-2">
					<Button
						size="sm"
						variant="ghost"
						className="rounded-lg px-2 text-muted"
						aria-label={BACK_TO_RULES_LABEL}
						isDisabled={disabled}
						onPress={onBack}
					>
						{BACK_TO_RULES_LABEL}
					</Button>
					<h2 className="text-sm font-medium">{heading}</h2>
				</div>
				{session.baselineVersion === null ? null : (
					<span className="text-xs tabular-nums text-muted">
						Version {session.baselineVersion}
					</span>
				)}
			</header>

			{externalNotice === null ? null : (
				<p
					role="status"
					data-external-change="true"
					className="rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-xs leading-5 text-warning-soft-foreground"
				>
					{externalNotice}
				</p>
			)}

			{errors.length === 0 ? null : (
				<ul
					role="alert"
					aria-label={RULE_FORM_ERRORS_LABEL}
					className="flex flex-col gap-1 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs leading-5 text-danger-soft-foreground"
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
				<span className={FIELD_LABEL_CLASS}>{RULE_CSS_LABEL}</span>
				<CssCodeEditor
					value={draft.css}
					onChange={(css) => update({ css })}
					ariaLabel={RULE_CSS_LABEL}
					readOnly={disabled}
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
						className={`${FIELD_BASE} w-24 tabular-nums`}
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
						<span className="text-xs text-muted">
							{draft.enabled ? "Enabled" : "Disabled"}
						</span>
					</Switch.Content>
				</Switch>
			</div>

			<div className="flex items-center gap-2">
				<Button
					size="sm"
					variant="primary"
					className="rounded-lg"
					aria-label={SAVE_RULE_LABEL}
					isDisabled={disabled}
					onPress={onSave}
				>
					{isSaving ? "Saving…" : "Save"}
				</Button>
				<Button
					size="sm"
					variant="secondary"
					className="rounded-lg"
					aria-label={DISCARD_RULE_LABEL}
					isDisabled={disabled}
					onPress={onDiscard}
				>
					Discard
				</Button>
			</div>

			{session.ruleId === null ? null : (
				<section
					aria-label={REVISION_HISTORY_LABEL}
					className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3"
				>
					<h3 className="text-xs font-medium text-muted">
						{REVISION_HISTORY_LABEL}
					</h3>

					{history.length === 0 ? (
						<p className="text-xs leading-5 text-muted" role="status">
							{REVISION_EMPTY_LABEL}
						</p>
					) : (
						<div className={FIELD_WRAPPER_CLASS}>
							<label
								className={FIELD_LABEL_CLASS}
								htmlFor="sidepanel-rule-revision"
							>
								{REVISION_SELECT_LABEL}
							</label>
							<select
								id="sidepanel-rule-revision"
								aria-label={REVISION_SELECT_LABEL}
								className={FIELD_CLASS}
								value={
									revisionSelection === null ? "" : String(revisionSelection)
								}
								disabled={disabled}
								onChange={(event) =>
									onSelectRevision(
										event.target.value === ""
											? null
											: Number(event.target.value),
									)
								}
							>
								<option value="">{NO_REVISION_LABEL}</option>
								{history.map((revision) => (
									<option key={revision.version} value={revision.version}>
										{revisionOptionLabel(revision)}
									</option>
								))}
							</select>
							<Button
								size="sm"
								variant="secondary"
								className="rounded-lg self-start"
								aria-label={REVERT_REVISION_LABEL}
								isDisabled={rollbackDisabled || revisionSelection === null}
								onPress={() => {
									if (revisionSelection !== null) {
										onRevert(revisionSelection);
									}
								}}
							>
								{isReverting ? "Restoring…" : "Restore revision"}
							</Button>
						</div>
					)}

					<Button
						size="sm"
						variant="secondary"
						className="rounded-lg self-start"
						aria-label={UNDO_REVISION_LABEL}
						isDisabled={rollbackDisabled}
						onPress={onUndo}
					>
						Undo
					</Button>

					{connected ? null : (
						<p
							role="status"
							data-rollback-unavailable="true"
							className="rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-xs leading-5 text-warning-soft-foreground"
						>
							{REVISION_OFFLINE_MESSAGE}
						</p>
					)}
				</section>
			)}
		</section>
	);
}
