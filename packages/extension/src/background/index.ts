/**
 * MV3 background service worker entry.
 *
 * This module is the only place that touches the real `chrome` namespace and
 * the global `WebSocket`. All synchronization and browser-operation logic
 * lives in injectable modules that unit tests exercise with structural fakes.
 */
import {
	type BrowserChromeLike,
	createBrowserRuntime,
} from "./browser-runtime";
import { createSyncController } from "./sync-controller";
import type { ChromeLike, WebSocketLike } from "./types";

const chromeApi = chrome as unknown as ChromeLike & BrowserChromeLike;

const controller = createSyncController({
	chrome: chromeApi,
	createWebSocket: (url) => new WebSocket(url) as unknown as WebSocketLike,
	browser: createBrowserRuntime(chromeApi),
});

void controller.start();
