/**
 * MV3 background service worker entry.
 *
 * This module is the only place that touches the real `chrome` namespace and
 * the global `WebSocket`. All synchronization, browser-operation, and
 * user-control logic lives in injectable modules that unit tests exercise
 * with structural fakes.
 */

import { UserControlController } from "../user-control/controller";
import { createUserControlDispatcher } from "../user-control/dispatch";
import { systemRpcFetch } from "../user-control/rpc";
import { createChromeUserControlStorage } from "../user-control/storage";
import {
	type BrowserChromeLike,
	createBrowserRuntime,
} from "./browser-runtime";
import { createSyncController } from "./sync-controller";
import type { ChromeLike, WebSocketLike } from "./types";
import {
	createSyncConnectionFacade,
	registerUserControlRuntime,
} from "./user-control-runtime";

const chromeApi = chrome as unknown as ChromeLike & BrowserChromeLike;

const controller = createSyncController({
	chrome: chromeApi,
	createWebSocket: (url) => new WebSocket(url) as unknown as WebSocketLike,
	browser: createBrowserRuntime(chromeApi),
});

const userControl = new UserControlController({
	storage: createChromeUserControlStorage(chromeApi),
	connection: createSyncConnectionFacade(controller),
	// Flushing drains rules the sync controller has not uploaded yet; the
	// transport reaches the leader's existing loopback `/rpc` endpoint.
	flushSource: controller,
	rpcFetch: systemRpcFetch,
});

// An unavailable runtime ID fails closed: no sender can prove it belongs to
// this extension, so every request is rejected instead of trusted.
registerUserControlRuntime({
	chrome: chromeApi,
	handler: createUserControlDispatcher({
		control: userControl,
		connection: createSyncConnectionFacade(controller),
		extensionId: chromeApi.runtime?.id ?? "",
	}),
});

void controller.start();
