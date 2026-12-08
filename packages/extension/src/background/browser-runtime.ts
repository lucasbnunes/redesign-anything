/**
 * Compose the background browser-operation stack from the real Chrome API.
 *
 * The service-worker entry stays thin by delegating here; every collaborator
 * is injectable so tests can supply structural fakes, a fake clock, and a
 * fake monotonic time source.
 */
import {
	type BrowserRequestHandler,
	createBrowserDispatcher,
} from "./browser-dispatch";
import { ContentClient } from "./content-client";
import { ScreenshotService } from "./screenshot-service";
import { RulesStorageAdapter } from "./storage";
import { BrowserTargetResolver } from "./target-resolver";
import type {
	BrowserTabsApiLike,
	BrowserWindowsApiLike,
	ChromeLike,
	Clock,
} from "./types";
import { systemClock } from "./types";

/** The Chrome surface browser operations need in addition to synchronization. */
export type BrowserChromeLike = {
	storage: ChromeLike["storage"];
	tabs: BrowserTabsApiLike;
	windows: BrowserWindowsApiLike;
};

/** Injectable browser-stack overrides. */
export interface BrowserRuntimeOptions {
	clock?: Clock;
	now?: () => number;
	requestTimeoutMs?: number;
	minCaptureIntervalMs?: number;
	settleMs?: number;
}

function monotonicNow(): number {
	return globalThis.performance.now();
}

/** Build the dispatcher the socket layer answers browser requests with. */
export function createBrowserRuntime(
	chrome: BrowserChromeLike,
	options: BrowserRuntimeOptions = {},
): BrowserRequestHandler {
	const clock = options.clock ?? systemClock;
	const now = options.now ?? monotonicNow;
	const tabs = chrome.tabs;

	const content = new ContentClient({
		sendMessage: (tabId, message) => tabs.sendMessage(tabId, message),
		clock,
		...(options.requestTimeoutMs === undefined
			? {}
			: { requestTimeoutMs: options.requestTimeoutMs }),
	});
	const resolver = new BrowserTargetResolver(tabs);
	const screenshots = new ScreenshotService({
		resolver,
		tabs,
		windows: chrome.windows,
		content,
		clock,
		now,
		...(options.minCaptureIntervalMs === undefined
			? {}
			: { minIntervalMs: options.minCaptureIntervalMs }),
		...(options.settleMs === undefined ? {} : { settleMs: options.settleMs }),
	});

	return createBrowserDispatcher({
		tabs,
		storage: new RulesStorageAdapter({ storage: chrome.storage }),
		resolver,
		content,
		screenshots,
	});
}
