/**
 * Side Panel rule manager interface.
 *
 * The component is a presentation layer only: the state controller reads the
 * active tab and storage, and the user-control bridge performs every mutation.
 * No optimistic write exists here; a switch stays disabled until the
 * background response is committed and the snapshot is read again.
 *
 * The editor keeps one draft in React state and streams the draft CSS to the
 * ephemeral `cssPreviews` key through a debounced {@link PreviewWriter}, which
 * never mutates a rule. Saving is the only path that calls `upsert_rule`, and
 * it removes the preview entry only after the committed record is confirmed.
 * Revert and Undo only forward a `revert_rule` request while the polled
 * connection is open; the restored rule arrives through the sync broadcast and
 * a failed request changes nothing locally.
 */
import { Button } from "@heroui/react/button";
import { Spinner } from "@heroui/react/spinner";
import { Switch } from "@heroui/react/switch";
import type { StyleRule } from "@redesign-anything/shared";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import {
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { useResolvedTheme } from "../theme/ThemeProvider";
import type { UserControlClient, UserControlResponse } from "../user-control";
import RuleEditor, { type RuleEditorSession } from "./Editor";
import type { SidePanelChromeAdapter } from "./lib/chrome-adapter";
import { DEFAULT_PREVIEW_DEBOUNCE_MS, PreviewWriter } from "./lib/preview";
import {
	emptyRuleDraft,
	isDraftDirty,
	type RuleDraft,
	ruleDraftFrom,
	validateRuleDraft,
} from "./lib/rule-form";
import {
	boundSidePanelMessage,
	groupRules,
	SidePanelStateController,
	selectPageRules,
} from "./lib/sidepanel-state";

/** The default status poll interval while the panel is open. */
export const DEFAULT_STATUS_POLL_INTERVAL_MS = 1_500;

/** The exact badge text for an open leader socket. */
export const CONNECTED_LABEL = "Connected";

/** The exact badge text for every other connection state. */
export const OFFLINE_LABEL = "Offline — Local Mode";

/** The accessible name of the rule creation affordance. */
export const NEW_RULE_LABEL = "New rule";

/** The accessible name of the list error retry action. */
export const RETRY_LABEL = "Retry loading rules";

/** The accessible name of the rule view tablist. */
export const RULE_VIEW_TABLIST_LABEL = "Rule views";

/** The visible label of the page-matching rule view. */
export const THIS_PAGE_TAB_LABEL = "This page";

/** The visible label of the complete rule view. */
export const ALL_RULES_TAB_LABEL = "All rules";

/** The accessible name of the unsaved-draft confirmation region. */
export const LEAVE_CONFIRMATION_LABEL = "Unsaved changes";

/** The confirmation action that discards the draft and leaves the editor. */
export const LEAVE_WITHOUT_SAVING_LABEL = "Leave without saving";

/** The confirmation action that keeps the editor and the draft. */
export const KEEP_EDITING_LABEL = "Keep editing";

/** The rule list view selected in the Side Panel. */
export type RuleListView = "page" | "all";

/** One in-flight action. Only its own controls are disabled. */
type PendingAction =
	| { kind: "rule"; ruleId: string }
	| { kind: "delete"; ruleId: string }
	| { kind: "retry" }
	| null;

/** Props for {@link App}. */
export interface AppProps {
	bridge: UserControlClient;
	adapter: Pick<
		SidePanelChromeAdapter,
		"read" | "subscribe" | "writePreview" | "removePreview"
	>;
	statusPollIntervalMs?: number;
	/** The quiet period before a draft preview reaches the page. */
	previewDebounceMs?: number;
}

function isSuccessful(
	response: UserControlResponse,
): response is Extract<UserControlResponse, { ok: true }> {
	return response.ok;
}

/** The accessible name of one rule's enablement switch. */
export function ruleSwitchLabel(name: string, urlPattern: string): string {
	return `Enable ${name.trim() === "" ? urlPattern : name}`;
}

/** The visible name of a rule, falling back to its pattern. */
export function ruleDisplayName(rule: StyleRule): string {
	return rule.name.trim() === "" ? "Untitled rule" : rule.name;
}

/** The accessible name of one rule's edit action. */
export function editRuleLabel(rule: StyleRule): string {
	return `Edit ${ruleDisplayName(rule)}`;
}

/** The accessible name of one rule's delete action. */
export function deleteRuleLabel(rule: StyleRule): string {
	return `Delete ${ruleDisplayName(rule)}`;
}

/** The accessible name of the confirmation action for one rule. */
export function confirmDeleteLabel(rule: StyleRule): string {
	return `Confirm delete ${ruleDisplayName(rule)}`;
}

/** The accessible name of the cancel action for one rule. */
export function cancelDeleteLabel(rule: StyleRule): string {
	return `Cancel delete ${ruleDisplayName(rule)}`;
}

export default function App({
	bridge,
	adapter,
	statusPollIntervalMs = DEFAULT_STATUS_POLL_INTERVAL_MS,
	previewDebounceMs = DEFAULT_PREVIEW_DEBOUNCE_MS,
}: AppProps) {
	const [controller] = useState(
		() => new SidePanelStateController({ adapter }),
	);
	const snapshot = useSyncExternalStore(
		controller.subscribe,
		controller.getSnapshot,
		controller.getSnapshot,
	);
	const resolvedTheme = useResolvedTheme();

	const [previewWriter] = useState(
		() => new PreviewWriter({ adapter, delayMs: previewDebounceMs }),
	);

	const [connected, setConnected] = useState<boolean | null>(null);
	const [statusError, setStatusError] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [pending, setPending] = useState<PendingAction>(null);

	const [editor, setEditor] = useState<RuleEditorSession | null>(null);
	const [listView, setListView] = useState<RuleListView>("page");
	const [pendingNavigation, setPendingNavigation] =
		useState<RuleListView | null>(null);
	const [formErrors, setFormErrors] = useState<readonly string[]>([]);
	const [externalNotice, setExternalNotice] = useState<string | null>(null);
	const [revisionSelection, setRevisionSelection] = useState<number | null>(
		null,
	);
	const [isSaving, setIsSaving] = useState(false);
	const [isReverting, setIsReverting] = useState(false);
	const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(
		null,
	);

	const statusGeneration = useRef(0);
	const alive = useRef(true);
	const savingRef = useRef(false);
	const revertingRef = useRef(false);
	const pageTabRef = useRef<HTMLButtonElement | null>(null);
	const allTabRef = useRef<HTMLButtonElement | null>(null);
	const snapshotRef = useRef(snapshot);
	snapshotRef.current = snapshot;

	useEffect(() => {
		alive.current = true;
		controller.start();
		return () => {
			alive.current = false;
			// A pending draft must not reach storage after the panel is gone;
			// the panel's page hide handler clears any committed entry.
			previewWriter.dispose();
			controller.dispose();
		};
	}, [controller, previewWriter]);

	/**
	 * Ask the background for its confirmed connection state.
	 *
	 * Overlapping polls are ordered by generation so a slower earlier reply
	 * cannot overwrite a newer one. A failed query keeps the last confirmed
	 * state and surfaces a bounded error instead of inventing a status.
	 */
	const queryConnection = useCallback(async (): Promise<void> => {
		const generation = ++statusGeneration.current;
		const response = await bridge.connectionStatus();
		if (!alive.current || generation !== statusGeneration.current) {
			return;
		}

		if (
			isSuccessful(response) &&
			response.result.operation === "connection_status"
		) {
			setConnected(response.result.connected);
			setStatusError(null);
			return;
		}

		setStatusError(
			boundSidePanelMessage(
				isSuccessful(response)
					? "The background returned an unexpected connection status"
					: response.error.message,
			),
		);
	}, [bridge]);

	useEffect(() => {
		void queryConnection();
		const timer = setInterval(() => {
			void queryConnection();
		}, statusPollIntervalMs);
		return () => {
			clearInterval(timer);
		};
	}, [queryConnection, statusPollIntervalMs]);

	const handleRuleChange = useCallback(
		async (ruleId: string, enabled: boolean): Promise<void> => {
			setPending({ kind: "rule", ruleId });
			setActionError(null);
			try {
				const response = await bridge.setRuleEnabled(ruleId, enabled);
				if (!isSuccessful(response)) {
					setActionError(boundSidePanelMessage(response.error.message));
				} else if (response.result.operation !== "set_rule_enabled") {
					setActionError("The background returned an unexpected rule result");
				}
			} finally {
				// The committed value is read back from storage, never assumed.
				await controller.refresh();
				if (alive.current) {
					setPending(null);
				}
			}
		},
		[bridge, controller],
	);

	const handleRetry = useCallback((): void => {
		setPending({ kind: "retry" });
		setActionError(null);
		void controller.refresh().finally(() => {
			if (alive.current) {
				setPending(null);
			}
		});
	}, [controller]);

	/** Open the form for a new rule or for one stored rule. */
	const openEditor = useCallback(
		(rule: StyleRule | null): void => {
			// Any draft of a previous editor must not leak into the new one.
			previewWriter.cancel();
			setFormErrors([]);
			setExternalNotice(null);
			setRevisionSelection(null);
			setActionError(null);
			setConfirmingDeleteId(null);
			setPendingNavigation(null);
			setEditor(
				rule === null
					? {
							ruleId: null,
							draft: emptyRuleDraft(),
							baselineVersion: null,
						}
					: {
							ruleId: rule.id,
							draft: ruleDraftFrom(rule),
							baselineVersion: rule.version,
						},
			);
		},
		[previewWriter],
	);

	const handleDraftChange = useCallback((draft: RuleDraft): void => {
		setEditor((current) =>
			current === null ? current : { ...current, draft },
		);
	}, []);

	/**
	 * Stream the draft CSS to the ephemeral overlay.
	 *
	 * Only an existing rule has a baseline version, so a create draft never
	 * writes a preview: the overlay compares `baseVersion` with a committed
	 * version that does not exist yet. A draft that equals the stored CSS has
	 * nothing to overlay, so any earlier entry is removed instead.
	 */
	useEffect(() => {
		if (
			editor === null ||
			editor.ruleId === null ||
			editor.baselineVersion === null
		) {
			return;
		}

		const current = snapshotRef.current;
		const stored =
			current.status === "ready"
				? current.rules.find((rule) => rule.id === editor.ruleId)
				: undefined;
		if (
			stored !== undefined &&
			stored.version === editor.baselineVersion &&
			stored.css === editor.draft.css
		) {
			previewWriter.cancel();
			void previewWriter.remove(editor.ruleId);
			return;
		}

		previewWriter.schedule(
			editor.ruleId,
			editor.baselineVersion,
			editor.draft.css,
		);
	}, [editor, previewWriter]);

	/**
	 * Notice when storage changes the rule being edited.
	 *
	 * The draft is kept and the baseline version moves to the stored one, so
	 * the preview stays applicable and the next commit applies the draft to
	 * the latest record. A stale or equal version is our own commit landing
	 * and needs no notice.
	 */
	useEffect(() => {
		if (editor === null || editor.ruleId === null) {
			return;
		}
		if (snapshot.status !== "ready") {
			return;
		}

		const stored = snapshot.rules.find((rule) => rule.id === editor.ruleId);
		if (stored === undefined || stored.deletedAt !== undefined) {
			previewWriter.cancel();
			setEditor(null);
			setPendingNavigation(null);
			setFormErrors([]);
			setExternalNotice(null);
			setActionError(
				boundSidePanelMessage("The rule was deleted outside the editor."),
			);
			return;
		}
		if (
			editor.baselineVersion !== null &&
			stored.version <= editor.baselineVersion
		) {
			return;
		}

		setEditor((current) =>
			current === null ||
			current.ruleId !== stored.id ||
			current.baselineVersion === stored.version
				? current
				: { ...current, baselineVersion: stored.version },
		);
		setExternalNotice(
			`This rule changed outside the editor (now version ${stored.version}). Your draft is kept; saving applies it to the latest stored rule.`,
		);
	}, [editor, previewWriter, snapshot]);

	const handleSave = useCallback(async (): Promise<void> => {
		const session = editor;
		if (session === null || savingRef.current) {
			return;
		}

		const validation = validateRuleDraft(session.draft, session.ruleId);
		if (!validation.ok) {
			// Nothing reaches the bridge: required fields and pattern validity
			// are decided here first.
			setFormErrors(validation.errors);
			setActionError(null);
			return;
		}
		setFormErrors([]);
		setActionError(null);

		// Drop the scheduled preview first so no trailing write lands after
		// the commit with the old base version.
		previewWriter.cancel();
		savingRef.current = true;
		setIsSaving(true);
		try {
			const response = await bridge.upsertRule(validation.params);
			if (!isSuccessful(response)) {
				// The draft stays on the page: the commit changed nothing.
				setActionError(boundSidePanelMessage(response.error.message));
				return;
			}
			if (response.result.operation !== "upsert_rule") {
				setActionError("The background returned an unexpected rule result");
				return;
			}

			const committed = response.result.rule;
			// Order matters: the commit is confirmed before the overlay goes
			// away, so the page never falls back to stale CSS mid-commit.
			if (session.ruleId !== null) {
				await previewWriter.remove(committed.id);
			}
			await controller.refresh();
			if (!alive.current) {
				return;
			}

			setExternalNotice(null);
			setRevisionSelection(null);
			setPendingNavigation(null);
			if (session.ruleId === null) {
				// A created rule needs no further editing here.
				setEditor(null);
				return;
			}
			setEditor({
				ruleId: committed.id,
				draft: ruleDraftFrom(committed),
				baselineVersion: committed.version,
			});
		} finally {
			savingRef.current = false;
			if (alive.current) {
				setIsSaving(false);
			}
		}
	}, [bridge, controller, editor, previewWriter]);

	/**
	 * Revert the edited rule through the leader.
	 *
	 * Rollback is connected-only: historical CSS lives on the server, so an
	 * offline press reports the requirement instead of queueing work. The
	 * restored rule arrives through the normal synchronization broadcast; the
	 * refresh that follows only reads whatever has already landed, and a failed
	 * request changes no local state at all.
	 */
	const handleRevert = useCallback(
		async (version?: number): Promise<void> => {
			const session = editor;
			if (session === null || session.ruleId === null) {
				return;
			}
			if (revertingRef.current) {
				return;
			}
			if (connected !== true) {
				setActionError(
					boundSidePanelMessage(
						"Rollback requires the server. Connect to the MCP server and try again.",
					),
				);
				return;
			}

			setActionError(null);
			revertingRef.current = true;
			setIsReverting(true);
			try {
				const response = await bridge.revertRule(
					version === undefined
						? { ruleId: session.ruleId }
						: { ruleId: session.ruleId, version },
				);
				if (!isSuccessful(response)) {
					setActionError(boundSidePanelMessage(response.error.message));
					return;
				}
				if (response.result.operation !== "revert_rule") {
					setActionError("The background returned an unexpected revert result");
					return;
				}

				// The revision list moves on; a stale selection would target a
				// version the user has already left behind.
				setRevisionSelection(null);
				await controller.refresh();
			} finally {
				revertingRef.current = false;
				if (alive.current) {
					setIsReverting(false);
				}
			}
		},
		[bridge, connected, controller, editor],
	);

	const handleDiscard = useCallback(async (): Promise<void> => {
		const session = editor;
		if (session === null) {
			return;
		}
		if (session.ruleId !== null) {
			await previewWriter.remove(session.ruleId);
		}
		if (!alive.current) {
			return;
		}
		setEditor(null);
		setPendingNavigation(null);
		setFormErrors([]);
		setExternalNotice(null);
	}, [editor, previewWriter]);

	const storedRuleFor = useCallback(
		(ruleId: string | null): StyleRule | undefined => {
			if (ruleId === null) {
				return undefined;
			}
			const current = snapshotRef.current;
			if (current.status !== "ready") {
				return undefined;
			}
			return current.rules.find((rule) => rule.id === ruleId);
		},
		[],
	);

	const closeEditorForNavigation = useCallback(
		async (view: RuleListView): Promise<void> => {
			await handleDiscard();
			if (!alive.current) {
				return;
			}
			setRevisionSelection(null);
			setPendingNavigation(null);
			setListView(view);
		},
		[handleDiscard],
	);

	const requestNavigate = useCallback(
		(view: RuleListView): void => {
			if (editor === null) {
				setPendingNavigation(null);
				setListView(view);
				return;
			}
			if (
				!isDraftDirty(editor.draft, editor.ruleId, storedRuleFor(editor.ruleId))
			) {
				void closeEditorForNavigation(view);
				return;
			}
			setPendingNavigation(view);
		},
		[closeEditorForNavigation, editor, storedRuleFor],
	);

	const handleConfirmLeave = useCallback((): void => {
		if (pendingNavigation === null) {
			return;
		}
		void closeEditorForNavigation(pendingNavigation);
	}, [closeEditorForNavigation, pendingNavigation]);

	const handleCancelLeave = useCallback((): void => {
		setPendingNavigation(null);
	}, []);

	const handleBackToRules = useCallback((): void => {
		requestNavigate(listView);
	}, [listView, requestNavigate]);

	const handleTabKeyDown = useCallback(
		(event: ReactKeyboardEvent<HTMLButtonElement>): void => {
			let next: RuleListView | null = null;
			if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
				next = listView === "page" ? "all" : "page";
			} else if (event.key === "Home") {
				next = "page";
			} else if (event.key === "End") {
				next = "all";
			}
			if (next === null) {
				return;
			}
			event.preventDefault();
			requestNavigate(next);
			(next === "page" ? pageTabRef : allTabRef).current?.focus();
		},
		[listView, requestNavigate],
	);

	const handleDelete = useCallback(
		async (ruleId: string): Promise<void> => {
			setPending({ kind: "delete", ruleId });
			setActionError(null);
			try {
				const response = await bridge.deleteRule(ruleId);
				if (!isSuccessful(response)) {
					// The confirmation stays open so the user can retry or cancel.
					setActionError(boundSidePanelMessage(response.error.message));
				} else if (response.result.operation !== "delete_rule") {
					setActionError("The background returned an unexpected delete result");
				} else {
					setConfirmingDeleteId(null);
				}
			} finally {
				// The tombstone is read back from storage, never assumed.
				await controller.refresh();
				if (alive.current) {
					setPending(null);
				}
			}
		},
		[bridge, controller],
	);

	const errorMessage =
		actionError ??
		statusError ??
		(snapshot.status === "error" ? snapshot.message : null);
	const ruleCount =
		snapshot.status === "ready"
			? snapshot.groups.reduce((total, group) => total + group.rules.length, 0)
			: 0;
	const pageRules =
		snapshot.status === "ready"
			? selectPageRules(snapshot.rules, snapshot.tab)
			: [];
	const pageGroups = groupRules(pageRules);
	const visibleGroups =
		listView === "all" && snapshot.status === "ready"
			? snapshot.groups
			: pageGroups;
	const selectedTabId = `sidepanel-tab-${listView}`;
	const editedRule =
		editor !== null && editor.ruleId !== null && snapshot.status === "ready"
			? snapshot.rules.find((rule) => rule.id === editor.ruleId)
			: undefined;

	return (
		<main className="flex min-h-screen w-full flex-col gap-4 bg-background p-4 text-sm text-foreground">
			<header className="flex items-start justify-between gap-3">
				<div className="flex min-w-0 items-center gap-2">
					<img
						aria-hidden="true"
						alt=""
						src={
							resolvedTheme === "dark"
								? "/monochrome-light.svg"
								: "/monochrome-dark.svg"
						}
						className="size-8 shrink-0"
					/>
					<div className="min-w-0">
						<h1 className="text-base font-medium leading-tight">
							Redesign Anything
						</h1>
						<p className="mt-0.5 text-xs text-muted">Rule manager</p>
					</div>
				</div>
				{connected === null ? (
					<span className="text-xs text-muted" role="status">
						Checking connection…
					</span>
				) : (
					<span
						role="status"
						aria-live="polite"
						className="flex shrink-0 items-center gap-1.5 text-xs text-muted"
					>
						<span
							aria-hidden="true"
							className={
								connected
									? "size-1.5 rounded-full bg-success"
									: "size-1.5 rounded-full bg-warning"
							}
						/>
						{connected ? CONNECTED_LABEL : OFFLINE_LABEL}
					</span>
				)}
			</header>

			<div
				role="tablist"
				aria-label={RULE_VIEW_TABLIST_LABEL}
				className="flex items-stretch gap-1 border-b border-border"
			>
				<button
					ref={pageTabRef}
					type="button"
					role="tab"
					id="sidepanel-tab-page"
					aria-label={THIS_PAGE_TAB_LABEL}
					aria-selected={listView === "page"}
					aria-controls="sidepanel-tabpanel"
					tabIndex={listView === "page" ? 0 : -1}
					onClick={() => requestNavigate("page")}
					onKeyDown={handleTabKeyDown}
					className={
						listView === "page"
							? "border-b-2 border-[var(--tab-underline)] px-3 py-2 text-sm font-medium text-foreground transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
							: "border-b-2 border-transparent px-3 py-2 text-sm text-muted transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
					}
				>
					{THIS_PAGE_TAB_LABEL}
					{snapshot.status === "ready" ? (
						<span
							aria-hidden="true"
							className="ml-1 text-xs tabular-nums text-muted"
						>
							({pageRules.length})
						</span>
					) : null}
				</button>
				<button
					ref={allTabRef}
					type="button"
					role="tab"
					id="sidepanel-tab-all"
					aria-label={ALL_RULES_TAB_LABEL}
					aria-selected={listView === "all"}
					aria-controls="sidepanel-tabpanel"
					tabIndex={listView === "all" ? 0 : -1}
					onClick={() => requestNavigate("all")}
					onKeyDown={handleTabKeyDown}
					className={
						listView === "all"
							? "border-b-2 border-[var(--tab-underline)] px-3 py-2 text-sm font-medium text-foreground transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
							: "border-b-2 border-transparent px-3 py-2 text-sm text-muted transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
					}
				>
					{ALL_RULES_TAB_LABEL}
					{snapshot.status === "ready" ? (
						<span
							aria-hidden="true"
							className="ml-1 text-xs tabular-nums text-muted"
						>
							({ruleCount})
						</span>
					) : null}
				</button>
			</div>

			{pendingNavigation === null ? null : (
				<fieldset
					aria-label={LEAVE_CONFIRMATION_LABEL}
					className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning-soft p-3"
				>
					<p className="text-xs leading-5 text-warning-soft-foreground">
						Leave the editor and discard your unsaved changes?
					</p>
					<div className="flex items-center gap-2">
						<Button
							size="sm"
							variant="danger"
							className="rounded-lg"
							aria-label={LEAVE_WITHOUT_SAVING_LABEL}
							onPress={handleConfirmLeave}
						>
							{LEAVE_WITHOUT_SAVING_LABEL}
						</Button>
						<Button
							size="sm"
							variant="secondary"
							className="rounded-lg"
							aria-label={KEEP_EDITING_LABEL}
							onPress={handleCancelLeave}
						>
							{KEEP_EDITING_LABEL}
						</Button>
					</div>
				</fieldset>
			)}

			{errorMessage !== null ? (
				<div className="flex flex-col gap-2">
					<p
						role="alert"
						className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs leading-5 text-danger-soft-foreground"
					>
						{errorMessage}
					</p>
					{snapshot.status === "error" ? (
						<Button
							size="sm"
							variant="secondary"
							className="rounded-lg"
							aria-label={RETRY_LABEL}
							isDisabled={pending?.kind === "retry"}
							onPress={handleRetry}
						>
							{pending?.kind === "retry" ? "Retrying…" : "Retry"}
						</Button>
					) : null}
				</div>
			) : null}

			<section
				role="tabpanel"
				id="sidepanel-tabpanel"
				aria-labelledby={selectedTabId}
				className="flex flex-col gap-4"
			>
				{editor === null ? (
					<>
						<div className="flex items-center justify-between gap-3">
							<Button
								size="sm"
								variant="primary"
								className="rounded-lg"
								aria-label={NEW_RULE_LABEL}
								isDisabled={isSaving}
								onPress={() => openEditor(null)}
							>
								{NEW_RULE_LABEL}
							</Button>
							{snapshot.status === "ready" && listView === "all" ? (
								<span className="text-xs tabular-nums text-muted">
									{ruleCount} {ruleCount === 1 ? "rule" : "rules"}
								</span>
							) : null}
						</div>

						{snapshot.status === "loading" ? (
							<p className="flex items-center gap-2 text-muted" role="status">
								<Spinner size="sm" aria-hidden="true" />
								Loading rules…
							</p>
						) : null}

						{snapshot.status === "ready" ? (
							listView === "page" && snapshot.tab.kind !== "eligible" ? (
								<p className="text-xs leading-5 text-muted" role="status">
									Page context is unavailable, so no rules are listed here. All
									rules stays available.
								</p>
							) : (
								<>
									{listView === "page" ? (
										<div className="flex flex-col gap-1">
											<h2 className="break-words font-mono text-sm font-medium">
												{snapshot.tab.kind === "eligible"
													? snapshot.tab.tab.origin
													: ""}
											</h2>
											<p className="text-xs leading-5 tabular-nums text-muted">
												{pageRules.length}{" "}
												{pageRules.length === 1
													? "rule matches"
													: "rules match"}{" "}
												this page.
											</p>
										</div>
									) : snapshot.tab.kind === "eligible" ? (
										<p className="text-xs leading-5 text-muted">
											Highlighted rules match{" "}
											<span className="break-words font-mono">
												{snapshot.tab.tab.origin}
											</span>
											.
										</p>
									) : (
										<p className="text-xs leading-5 text-muted" role="status">
											This page cannot be controlled, so no rule is highlighted.
											Rule management stays available.
										</p>
									)}

									{visibleGroups.length === 0 ? (
										<p className="text-sm leading-5 text-muted">
											{listView === "page"
												? "No rules match this page."
												: "No rules yet. Create a rule to get started."}
										</p>
									) : (
										<div className="flex flex-col gap-5">
											{visibleGroups.map((group, index) => {
												const headingId = `sidepanel-group-${index}`;
												return (
													<section
														key={group.key}
														aria-labelledby={headingId}
														className="flex flex-col gap-2"
														aria-busy={
															pending?.kind === "rule" ? true : undefined
														}
													>
														<h2
															id={headingId}
															className={
																listView === "page"
																	? "sr-only"
																	: "break-words text-xs font-medium text-muted"
															}
														>
															{group.label}
														</h2>
														<ul className="flex flex-col gap-2">
															{group.rules.map((rule) => {
																const matching =
																	snapshot.highlightedRuleIds.includes(rule.id);
																const confirming =
																	confirmingDeleteId === rule.id;
																const deleting =
																	pending?.kind === "delete" &&
																	pending.ruleId === rule.id;
																// Enabled (active) border outranks the matched
																// border; the matched fill still shows inside it.
																const cardClassName = rule.enabled
																	? matching
																		? "flex flex-col gap-2 rounded-xl border border-[var(--card-active-border)] bg-[var(--card-matched-bg)] px-3 py-3"
																		: "flex flex-col gap-2 rounded-xl border border-[var(--card-active-border)] bg-surface px-3 py-3"
																	: matching
																		? "flex flex-col gap-2 rounded-xl border border-[var(--card-matched-border)] bg-[var(--card-matched-bg)] px-3 py-3"
																		: "flex flex-col gap-2 rounded-xl border border-border bg-surface px-3 py-3";
																return (
																	<li
																		key={rule.id}
																		data-matching={
																			matching ? "true" : undefined
																		}
																		aria-current={matching ? "true" : undefined}
																		className={cardClassName}
																	>
																		<div className="flex items-center justify-between gap-3">
																			<p
																				data-rule-name="true"
																				className="min-w-0 truncate font-medium"
																			>
																				{ruleDisplayName(rule)}
																			</p>
																			<Switch
																				size="sm"
																				aria-label={ruleSwitchLabel(
																					rule.name,
																					rule.urlPattern,
																				)}
																				isSelected={rule.enabled}
																				isDisabled={
																					(pending?.kind === "rule" &&
																						pending.ruleId === rule.id) ||
																					deleting
																				}
																				onChange={(selected: boolean) =>
																					void handleRuleChange(
																						rule.id,
																						selected,
																					)
																				}
																			>
																				<Switch.Content>
																					<Switch.Control>
																						<Switch.Thumb />
																					</Switch.Control>
																					<span className="sr-only">
																						{rule.enabled
																							? "Disable rule"
																							: "Enable rule"}
																					</span>
																				</Switch.Content>
																			</Switch>
																		</div>
																		<p className="break-words font-mono text-xs leading-5 text-muted">
																			{rule.urlPattern}
																		</p>
																		<div className="flex items-center justify-between gap-3">
																			<p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5 text-muted">
																				<span>
																					{rule.enabled
																						? "Enabled"
																						: "Disabled"}
																				</span>
																				{matching ? (
																					<>
																						<span
																							aria-hidden="true"
																							className="text-muted/60"
																						>
																							·
																						</span>
																						<span className="flex items-center gap-1.5 rounded-full bg-[var(--badge-matched-bg)] px-1.5 py-0.5 font-medium leading-4 text-[var(--badge-matched-fg)]">
																							Matches this page
																						</span>
																					</>
																				) : null}
																			</p>
																			<div className="flex shrink-0 items-center gap-1">
																				<Button
																					size="sm"
																					variant="ghost"
																					className="rounded-lg px-2 text-muted"
																					aria-label={editRuleLabel(rule)}
																					isDisabled={deleting}
																					onPress={() => openEditor(rule)}
																				>
																					Edit
																				</Button>
																				<Button
																					size="sm"
																					variant="ghost"
																					className="rounded-lg px-2 text-muted hover:text-danger"
																					aria-label={deleteRuleLabel(rule)}
																					isDisabled={deleting}
																					onPress={() =>
																						setConfirmingDeleteId((current) =>
																							current === rule.id
																								? null
																								: rule.id,
																						)
																					}
																				>
																					Delete
																				</Button>
																			</div>
																		</div>

																		{confirming ? (
																			<fieldset
																				aria-label={`Delete rule ${ruleDisplayName(rule)}`}
																				className="flex flex-col gap-2 border-t border-border pt-3"
																			>
																				<p className="text-xs leading-5 text-danger">
																					Delete “{ruleDisplayName(rule)}”? It
																					stops applying on every open page and
																					cannot be undone here.
																				</p>
																				<div className="flex items-center gap-2">
																					<Button
																						size="sm"
																						variant="danger"
																						className="rounded-lg"
																						aria-label={confirmDeleteLabel(
																							rule,
																						)}
																						isDisabled={deleting}
																						onPress={() =>
																							void handleDelete(rule.id)
																						}
																					>
																						{deleting
																							? "Deleting…"
																							: "Delete rule"}
																					</Button>
																					<Button
																						size="sm"
																						variant="secondary"
																						className="rounded-lg"
																						aria-label={cancelDeleteLabel(rule)}
																						isDisabled={deleting}
																						onPress={() =>
																							setConfirmingDeleteId(null)
																						}
																					>
																						Cancel
																					</Button>
																				</div>
																			</fieldset>
																		) : null}
																	</li>
																);
															})}
														</ul>
													</section>
												);
											})}
										</div>
									)}
								</>
							)
						) : null}
					</>
				) : (
					<>
						<RuleEditor
							session={editor}
							errors={formErrors}
							externalNotice={externalNotice}
							revisions={editedRule?.revisions ?? []}
							revisionSelection={revisionSelection}
							connected={connected === true}
							isSaving={isSaving}
							isReverting={isReverting}
							onDraftChange={handleDraftChange}
							onSave={() => void handleSave()}
							onDiscard={() => void handleDiscard()}
							onBack={handleBackToRules}
							onSelectRevision={setRevisionSelection}
							onRevert={(version) => void handleRevert(version)}
							onUndo={() => void handleRevert()}
						/>
						<p className="text-xs leading-5 text-muted" role="status">
							CSS changes preview on matching pages immediately. Nothing is
							stored until you save.
						</p>
					</>
				)}
			</section>
		</main>
	);
}
