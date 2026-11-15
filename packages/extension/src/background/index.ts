/**
 * MV3 background service worker entry.
 *
 * This module is the only place that touches the real `chrome` namespace and
 * the global `WebSocket`. All synchronization logic lives in injectable
 * modules that unit tests exercise with structural fakes.
 */
import { createSyncController } from "./sync-controller";
import type { ChromeLike, WebSocketLike } from "./types";

const controller = createSyncController({
	chrome: chrome as unknown as ChromeLike,
	createWebSocket: (url) => new WebSocket(url) as unknown as WebSocketLike,
});

void controller.start();
