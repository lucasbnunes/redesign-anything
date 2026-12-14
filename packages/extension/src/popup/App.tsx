/**
 * Toolbar Popup interface.
 *
 * The component is a presentation layer only: the state controller reads the
 * active tab and storage, and the user-control bridge performs every mutation.
 * No optimistic write exists here; a control stays disabled until the
 * background response is committed and the snapshot is read again.
 */
import { Button } from "@heroui/react/button";
import { Spinner } from "@heroui/react/spinner";
import { Switch } from "@heroui/react/switch";
import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { useResolvedTheme } from "../theme/ThemeProvider";
import type { UserControlClient, UserControlResponse } from "../user-control";
import type { PopupChromeAdapter } from "./lib/chrome-adapter";
import {
	boundPopupMessage,
	isOriginPaused,
	PopupStateController,
	selectMatchingRules,
} from "./lib/popup-state";

/** The default status poll interval while the Popup is open. */
export const DEFAULT_STATUS_POLL_INTERVAL_MS = 1_500;

/** The exact badge text for an open leader socket. */
export const CONNECTED_LABEL = "Connected";

/** The exact badge text for every other connection state. */
export const OFFLINE_LABEL = "Offline — Local Mode";

/** The accessible name of the origin master toggle. */
export const ORIGIN_TOGGLE_LABEL = "Pause redesign on this site";

/** The accessible name of the Side Panel action. */
export const SIDE_PANEL_LABEL = "Open in Side Panel";

/** One in-flight action. Only its own controls are disabled. */
type PendingAction =
	| { kind: "reconnect" }
	| { kind: "origin" }
	| { kind: "rule"; ruleId: string }
	| { kind: "side-panel" }
	| null;

/** Props for {@link App}. */
export interface AppProps {
	bridge: UserControlClient;
	adapter: Pick<PopupChromeAdapter, "read" | "subscribe" | "openSidePanel">;
	statusPollIntervalMs?: number;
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

export default function App({
	bridge,
	adapter,
	statusPollIntervalMs = DEFAULT_STATUS_POLL_INTERVAL_MS,
}: AppProps) {
	const [controller] = useState(() => new PopupStateController({ adapter }));
	const snapshot = useSyncExternalStore(
		controller.subscribe,
		controller.getSnapshot,
		controller.getSnapshot,
	);
	const resolvedTheme = useResolvedTheme();

	const [connected, setConnected] = useState<boolean | null>(null);
	const [statusError, setStatusError] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [pending, setPending] = useState<PendingAction>(null);

	const statusGeneration = useRef(0);
	const alive = useRef(true);

	useEffect(() => {
		alive.current = true;
		controller.start();
		return () => {
			alive.current = false;
			controller.dispose();
		};
	}, [controller]);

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
			boundPopupMessage(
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

	const refreshSnapshot = useCallback(async (): Promise<void> => {
		await controller.refresh();
	}, [controller]);

	const handleReconnect = useCallback(async (): Promise<void> => {
		setPending({ kind: "reconnect" });
		setActionError(null);

		let failure: string | null = null;
		try {
			const response = await bridge.reconnect();
			if (!isSuccessful(response)) {
				failure = response.error.message;
			} else if (response.result.operation !== "reconnect") {
				failure = "The background returned an unexpected reconnect result";
			}
		} finally {
			// The reconnect reply describes the state before the attempt
			// lands, so the confirmed status is pulled again afterwards.
			await queryConnection();
			setPending(null);
			if (failure !== null) {
				setActionError(boundPopupMessage(failure));
			}
		}
	}, [bridge, queryConnection]);

	const handleOriginChange = useCallback(
		async (paused: boolean): Promise<void> => {
			if (snapshot.status !== "ready" || snapshot.tab.kind !== "eligible") {
				return;
			}

			const { origin } = snapshot.tab.tab;
			setPending({ kind: "origin" });
			setActionError(null);
			try {
				const response = await bridge.setOriginPaused(origin, paused);
				if (!isSuccessful(response)) {
					setActionError(boundPopupMessage(response.error.message));
				} else if (response.result.operation !== "set_origin_paused") {
					setActionError("The background returned an unexpected origin result");
				}
			} finally {
				// The committed value is read back from storage, never assumed.
				await refreshSnapshot();
				setPending(null);
			}
		},
		[bridge, refreshSnapshot, snapshot],
	);

	const handleRuleChange = useCallback(
		async (ruleId: string, enabled: boolean): Promise<void> => {
			setPending({ kind: "rule", ruleId });
			setActionError(null);
			try {
				const response = await bridge.setRuleEnabled(ruleId, enabled);
				if (!isSuccessful(response)) {
					setActionError(boundPopupMessage(response.error.message));
				} else if (response.result.operation !== "set_rule_enabled") {
					setActionError("The background returned an unexpected rule result");
				}
			} finally {
				await refreshSnapshot();
				setPending(null);
			}
		},
		[bridge, refreshSnapshot],
	);

	/**
	 * Open the Side Panel for the current tab.
	 *
	 * The browser call runs synchronously inside the activation handler so the
	 * trusted user gesture survives. A rejected call reports an error and
	 * leaves rule and origin state untouched.
	 */
	const handleOpenSidePanel = useCallback((): void => {
		if (snapshot.status !== "ready" || snapshot.tab.kind !== "eligible") {
			return;
		}

		const { tabId } = snapshot.tab.tab;
		setPending({ kind: "side-panel" });
		setActionError(null);

		const opening = adapter.openSidePanel(tabId);
		void opening.then(
			() => {
				if (alive.current) {
					setPending(null);
				}
			},
			(error: unknown) => {
				if (!alive.current) {
					return;
				}
				setPending(null);
				setActionError(
					boundPopupMessage(
						`The Side Panel could not be opened: ${String(error)}`,
					),
				);
			},
		);
	}, [adapter, snapshot]);

	const eligibleTab =
		snapshot.status === "ready" && snapshot.tab.kind === "eligible"
			? snapshot.tab.tab
			: null;

	const matchingRules = useMemo(
		() =>
			snapshot.status === "ready" && snapshot.tab.kind === "eligible"
				? selectMatchingRules(snapshot.rules, snapshot.tab.tab.url)
				: [],
		[snapshot],
	);

	const originPaused =
		snapshot.status === "ready" && eligibleTab !== null
			? isOriginPaused(snapshot.pausedOrigins, eligibleTab.origin)
			: false;

	const errorMessage = actionError ?? statusError;

	return (
		<main className="flex min-h-[15rem] w-[22.5rem] flex-col gap-4 bg-background p-4 text-sm text-foreground">
			<header className="flex items-center justify-between gap-3">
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
					<h1 className="text-base font-medium leading-tight">
						Redesign Anything
					</h1>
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
				className="flex items-center gap-2"
				aria-busy={pending?.kind === "reconnect"}
			>
				<Button
					size="sm"
					variant="secondary"
					className="rounded-lg"
					aria-label="Reconnect"
					isDisabled={pending?.kind === "reconnect"}
					onPress={() => void handleReconnect()}
				>
					Reconnect
				</Button>
				<span className="text-xs text-muted">Local changes work offline</span>
			</div>

			{errorMessage !== null ? (
				<p
					role="alert"
					className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs leading-5 text-danger-soft-foreground"
				>
					{errorMessage}
				</p>
			) : null}

			{snapshot.status === "loading" ? (
				<p className="flex items-center gap-2 text-muted" role="status">
					<Spinner size="sm" aria-hidden="true" />
					Loading the active tab…
				</p>
			) : null}

			{snapshot.status === "error" ? (
				<p role="alert" className="text-xs text-danger">
					{snapshot.message}
				</p>
			) : null}

			{snapshot.status === "ready" && eligibleTab === null ? (
				<section aria-labelledby="page-heading" className="flex flex-col gap-2">
					<h2 id="page-heading" className="text-sm font-medium">
						This page
					</h2>
					<p className="text-muted">
						This page cannot be controlled. Open a regular HTTP(S) page to pause
						redesigns and manage its rules.
					</p>
					<Button
						size="sm"
						variant="secondary"
						className="w-fit rounded-lg"
						aria-label={SIDE_PANEL_LABEL}
						isDisabled
					>
						{SIDE_PANEL_LABEL}
					</Button>
				</section>
			) : null}

			{snapshot.status === "ready" && eligibleTab !== null ? (
				<>
					<section
						aria-labelledby="site-heading"
						className="flex flex-col gap-2"
						aria-busy={pending?.kind === "origin"}
					>
						<h2 id="site-heading" className="text-sm font-medium">
							Active site
						</h2>
						<p className="break-all font-mono text-xs text-muted">
							{eligibleTab.origin}
						</p>
						<Switch
							size="sm"
							aria-label={ORIGIN_TOGGLE_LABEL}
							isSelected={originPaused}
							isDisabled={pending?.kind === "origin"}
							onChange={(selected: boolean) =>
								void handleOriginChange(selected)
							}
						>
							<Switch.Content>
								<Switch.Control>
									<Switch.Thumb />
								</Switch.Control>
								<span>
									{originPaused
										? "Redesigns paused on this site"
										: "Redesigns active on this site"}
								</span>
							</Switch.Content>
						</Switch>
					</section>

					<section
						aria-labelledby="rules-heading"
						className="flex flex-col gap-2"
						aria-busy={pending?.kind === "rule" ? true : undefined}
					>
						<h2 id="rules-heading" className="text-sm font-medium">
							Matching rules{" "}
							<span className="tabular-nums text-muted">
								({matchingRules.length})
							</span>
						</h2>
						{matchingRules.length === 0 ? (
							<p className="text-muted">
								No rules match this page. Use an MCP agent to create one.
							</p>
						) : (
							<ul className="flex flex-col gap-2">
								{matchingRules.map((rule) => (
									<li
										key={rule.id}
										className="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface px-3 py-2"
									>
										<div className="min-w-0">
											<p className="truncate font-medium">
												{rule.name.trim() === "" ? "Untitled rule" : rule.name}
											</p>
											<p className="break-all font-mono text-xs text-muted">
												{rule.urlPattern}
											</p>
										</div>
										<Switch
											size="sm"
											aria-label={ruleSwitchLabel(rule.name, rule.urlPattern)}
											isSelected={rule.enabled}
											isDisabled={
												pending?.kind === "rule" && pending.ruleId === rule.id
											}
											onChange={(selected: boolean) =>
												void handleRuleChange(rule.id, selected)
											}
										>
											<Switch.Content>
												<Switch.Control>
													<Switch.Thumb />
												</Switch.Control>
											</Switch.Content>
										</Switch>
									</li>
								))}
							</ul>
						)}
					</section>

					<div
						className="flex justify-end"
						aria-busy={pending?.kind === "side-panel" ? true : undefined}
					>
						<Button
							size="sm"
							variant="primary"
							className="rounded-lg"
							aria-label={SIDE_PANEL_LABEL}
							isDisabled={pending?.kind === "side-panel"}
							onPress={handleOpenSidePanel}
						>
							{SIDE_PANEL_LABEL}
						</Button>
					</div>
				</>
			) : null}
		</main>
	);
}
