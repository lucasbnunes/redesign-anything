/**
 * Serialized screenshot jobs for the background worker.
 *
 * Chrome allows only a few `captureVisibleTab` calls per second, so one
 * service owns a single queue and a monotonic quota gate. Every job records
 * the previously active tab, acquires temporary page controls through the
 * content capture controller, waits for the double-animation-frame
 * acknowledgement, captures, validates the PNG, and restores everything in
 * `finally`.
 */
import {
	type CaptureScreenshotParams,
	type CaptureScreenshotResult,
	PngBase64Schema,
} from "@redesign-anything/shared";
import { BROWSER_ERROR_CODES, BrowserOperationError } from "./browser-errors";
import type { ContentClient } from "./content-client";
import type { BrowserTargetResolver } from "./target-resolver";
import type {
	BrowserTabsApiLike,
	BrowserWindowsApiLike,
	Clock,
	ResolvedBrowserTarget,
} from "./types";

/** The minimum spacing between actual visible-tab capture starts. */
export const CAPTURE_MIN_INTERVAL_MS = 550;

/** The settle time after activating a background target. */
export const CAPTURE_SETTLE_MS = 50;

/** The bounded wait for a capture restore acknowledgement. */
export const CAPTURE_RESTORE_TIMEOUT_MS = 3_000;

const PNG_DATA_URL_PREFIX = "data:image/png;base64,";

/** Injectable screenshot-service dependencies. */
export interface ScreenshotServiceOptions {
	resolver: BrowserTargetResolver;
	tabs: BrowserTabsApiLike;
	/** `chrome.windows`; the capture gate reads the owning window's state. */
	windows: BrowserWindowsApiLike;
	content: ContentClient;
	clock: Clock;
	/** Monotonic milliseconds; tests inject a fake clock. */
	now: () => number;
	minIntervalMs?: number;
	settleMs?: number;
	restoreTimeoutMs?: number;
}

function isPositiveInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/**
 * Convert a Chrome PNG data URL into the shared screenshot payload.
 *
 * Anything that is not a base64 PNG fails here, so a JPEG or truncated value
 * never reaches the leader.
 */
export function decodePngDataUrl(raw: unknown): {
	data: string;
	mimeType: "image/png";
} {
	if (typeof raw !== "string" || !raw.startsWith(PNG_DATA_URL_PREFIX)) {
		throw new BrowserOperationError(
			BROWSER_ERROR_CODES.captureFailed,
			"Chrome did not return a PNG image",
		);
	}

	const data = raw.slice(PNG_DATA_URL_PREFIX.length);
	if (!PngBase64Schema.safeParse(data).success) {
		throw new BrowserOperationError(
			BROWSER_ERROR_CODES.captureFailed,
			"Chrome returned an invalid PNG image",
		);
	}

	return { data, mimeType: "image/png" };
}

/**
 * The single-owner screenshot queue.
 *
 * Jobs run one at a time in arrival order. The queue intentionally accepts
 * only validated parameters; schema validation belongs to the dispatcher so
 * an invalid request never consumes a quota slot.
 */
export class ScreenshotService {
	readonly #resolver: BrowserTargetResolver;
	readonly #tabs: BrowserTabsApiLike;
	readonly #windows: BrowserWindowsApiLike;
	readonly #content: ContentClient;
	readonly #clock: Clock;
	readonly #now: () => number;
	readonly #minIntervalMs: number;
	readonly #settleMs: number;
	readonly #restoreTimeoutMs: number;

	#tail: Promise<void> = Promise.resolve();

	/** Start time of the most recent actual visible-tab capture attempt. */
	#lastCaptureStart: number | null = null;

	constructor(options: ScreenshotServiceOptions) {
		this.#resolver = options.resolver;
		this.#tabs = options.tabs;
		this.#windows = options.windows;
		this.#content = options.content;
		this.#clock = options.clock;
		this.#now = options.now;
		this.#minIntervalMs = options.minIntervalMs ?? CAPTURE_MIN_INTERVAL_MS;
		this.#settleMs = options.settleMs ?? CAPTURE_SETTLE_MS;
		this.#restoreTimeoutMs =
			options.restoreTimeoutMs ?? CAPTURE_RESTORE_TIMEOUT_MS;
	}

	/**
	 * Queue one capture and resolve with its image payload.
	 *
	 * Rejection never leaves a later job waiting on a rejected predecessor.
	 */
	capture(params: CaptureScreenshotParams): Promise<CaptureScreenshotResult> {
		const job = this.#tail.then(() => this.#run(params));
		this.#tail = job.then(
			() => undefined,
			() => undefined,
		);
		return job;
	}

	async #run(
		params: CaptureScreenshotParams,
	): Promise<CaptureScreenshotResult> {
		const target = await this.#resolver.resolve(params.tabId);
		await this.#assertTargetVisible(target);
		const previousActiveTabId = await this.#activeTabId(target.windowId);
		const shouldActivate = previousActiveTabId !== target.tabId;

		let activated = false;
		let prepareRequestId: string | null = null;

		try {
			if (shouldActivate) {
				await this.#activate(target);
				activated = true;
				await this.#delay(this.#settleMs);
			}

			await this.#reserveQuotaSlot();

			prepareRequestId = this.#content.createRequestId("capture-prepare");
			const requestId = prepareRequestId;
			await this.#content.request(
				target.tabId,
				"capture_prepare",
				{ disableRedesign: params.disableRedesign },
				{
					requestId,
					onLateResult: () => {
						// The acknowledgement arrived after our deadline. Release the
						// capture it created so no suppression survives the job.
						void this.#restore(target.tabId, requestId);
					},
				},
			);

			const raw = await this.#capture(target.windowId);
			const image = decodePngDataUrl(raw);
			return {
				operation: "capture_screenshot",
				data: image.data,
				mimeType: image.mimeType,
			};
		} finally {
			if (prepareRequestId !== null) {
				await this.#restore(target.tabId, prepareRequestId);
			}
			if (activated && previousActiveTabId !== null) {
				await this.#restoreActivation(previousActiveTabId);
			}
		}
	}

	/**
	 * Reject a target Chrome reports as hidden.
	 *
	 * This is a one-way gate: only a positive hidden signal rejects. An
	 * unknown or unreadable window state never blocks the capture, because the
	 * paint barrier remains the backstop and cannot make things worse.
	 *
	 * It runs before any tab activation, quota reservation, content request,
	 * or stored state change, so a rejection leaves the browser untouched.
	 */
	async #assertTargetVisible(target: ResolvedBrowserTarget): Promise<void> {
		if (target.visible === false) {
			throw new BrowserOperationError(
				BROWSER_ERROR_CODES.captureTargetHidden,
				`Tab ${target.tabId} is not visible in its window, so the capture cannot see the page. Show the window that contains this tab, then retry. No page or tab state was changed.`,
			);
		}

		let state: Awaited<ReturnType<BrowserWindowsApiLike["get"]>>["state"];
		try {
			state = (await this.#windows.get(target.windowId)).state;
		} catch {
			// Chrome could not report the window: not a positive hidden signal.
			return;
		}
		if (state === "minimized") {
			throw new BrowserOperationError(
				BROWSER_ERROR_CODES.captureTargetHidden,
				`The window for tab ${target.tabId} is minimized, so the capture cannot see the page. Show the window, then retry. No page or tab state was changed.`,
			);
		}
	}

	/**
	 * Wait until the quota allows another capture start.
	 *
	 * Only a real `captureVisibleTab` attempt records a timestamp, so a job
	 * that fails during resolution, activation, or preparation does not
	 * consume a slot.
	 */
	async #reserveQuotaSlot(): Promise<void> {
		if (this.#lastCaptureStart === null) {
			return;
		}
		const elapsed = this.#now() - this.#lastCaptureStart;
		if (elapsed < this.#minIntervalMs) {
			await this.#delay(this.#minIntervalMs - elapsed);
		}
	}

	async #capture(windowId: number): Promise<string> {
		this.#lastCaptureStart = this.#now();
		try {
			return await this.#tabs.captureVisibleTab(windowId, { format: "png" });
		} catch (error) {
			const detail =
				error instanceof Error ? error.message.trim() : String(error).trim();
			throw new BrowserOperationError(
				BROWSER_ERROR_CODES.captureFailed,
				detail === ""
					? "Chrome could not capture the visible tab"
					: `Chrome could not capture the visible tab: ${detail}`,
			);
		}
	}

	async #activeTabId(windowId: number): Promise<number | null> {
		let tabs: Awaited<ReturnType<BrowserTabsApiLike["query"]>>;
		try {
			tabs = await this.#tabs.query({ windowId, active: true });
		} catch {
			throw new BrowserOperationError(
				BROWSER_ERROR_CODES.targetUnavailable,
				"The target window is no longer available",
			);
		}

		const active = tabs.find((tab) => tab.active === true);
		return active !== undefined && isPositiveInteger(active.id)
			? active.id
			: null;
	}

	async #activate(target: ResolvedBrowserTarget): Promise<void> {
		try {
			await this.#tabs.update(target.tabId, { active: true });
		} catch {
			throw new BrowserOperationError(
				BROWSER_ERROR_CODES.targetUnavailable,
				`Tab ${target.tabId} could not be activated`,
			);
		}
	}

	/**
	 * Restore the tab that was active before the capture started.
	 *
	 * The tab is loaded first: when it no longer exists, no other tab is
	 * selected in its place and the remaining restoration still runs.
	 */
	async #restoreActivation(tabId: number): Promise<void> {
		try {
			await this.#tabs.get(tabId);
		} catch {
			return;
		}
		try {
			await this.#tabs.update(tabId, { active: true });
		} catch {
			// A tab that vanished between the read and the update stays closed.
		}
	}

	/**
	 * Release one prepared capture, ignoring every restoration failure.
	 *
	 * The prepare request ID is echoed, so a restore from an older job cannot
	 * release a newer capture in the same page.
	 */
	async #restore(tabId: number, prepareRequestId: string): Promise<boolean> {
		try {
			await this.#content.request(
				tabId,
				"capture_restore",
				{ prepareRequestId },
				{ timeoutMs: this.#restoreTimeoutMs },
			);
			return true;
		} catch {
			return false;
		}
	}

	#delay(ms: number): Promise<void> {
		return new Promise<void>((resolve) => {
			this.#clock.setTimeout(resolve, ms);
		});
	}
}
