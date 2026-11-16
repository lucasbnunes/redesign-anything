import { describe, expect, it } from "vitest";
import {
	USER_CONTROL_MESSAGE_TYPE,
	USER_CONTROL_RESPONSE_TYPE,
} from "../user-control/contract";
import type { UserControlRequestHandler } from "../user-control/dispatch";
import { FakeChrome } from "./test/fakes";
import {
	createSyncConnectionFacade,
	registerUserControlRuntime,
} from "./user-control-runtime";

interface FakeSource {
	connected: boolean;
	wakes: number;
	wake(): void;
}

function fakeSource(connected: boolean): FakeSource {
	const source: FakeSource = {
		connected,
		wakes: 0,
		wake(): void {
			source.wakes += 1;
		},
	};
	return source;
}

function requestMessage(): Record<string, unknown> {
	return {
		type: USER_CONTROL_MESSAGE_TYPE,
		requestId: "request-1",
		operation: "connection_status",
		params: {},
	};
}

function rejectingHandler(handled?: () => void): UserControlRequestHandler {
	return {
		async handle() {
			handled?.();
			return {
				type: USER_CONTROL_RESPONSE_TYPE,
				requestId: "request-1",
				ok: false,
				error: { code: "invalid_request", message: "invalid" },
			};
		},
	};
}

describe("createSyncConnectionFacade", () => {
	it("reports the existing controller state without changing it", () => {
		const source = fakeSource(false);
		const facade = createSyncConnectionFacade(source);

		expect(facade.status()).toBe(false);
		source.connected = true;
		expect(facade.status()).toBe(true);
		expect(source.wakes).toBe(0);
	});

	it("reconnects through one idempotent wake call", () => {
		const source = fakeSource(false);
		const facade = createSyncConnectionFacade(source);

		expect(facade.reconnect()).toBe(false);
		expect(source.wakes).toBe(1);

		// A second request forwards one more wake; the socket owner decides
		// that an active connection must not be duplicated.
		source.connected = true;
		expect(facade.reconnect()).toBe(true);
		expect(source.wakes).toBe(2);
	});
});

describe("registerUserControlRuntime", () => {
	it("answers its own message type asynchronously", async () => {
		const chrome = new FakeChrome();
		const seen: unknown[] = [];
		const handler: UserControlRequestHandler = {
			async handle(raw) {
				seen.push(raw);
				return {
					type: USER_CONTROL_RESPONSE_TYPE,
					requestId: "request-1",
					ok: true,
					result: { operation: "connection_status", connected: true },
				};
			},
		};
		const runtime = registerUserControlRuntime({ chrome, handler });

		const response = await new Promise<unknown>((resolve) => {
			chrome.messageEvent.emit(
				requestMessage(),
				{ id: "extension-id" },
				resolve,
			);
		});

		expect(seen).toHaveLength(1);
		expect(response).toMatchObject({
			type: USER_CONTROL_RESPONSE_TYPE,
			ok: true,
			result: { connected: true },
		});
		runtime.dispose();
	});

	it("returns true synchronously for its own message type", () => {
		const chrome = new FakeChrome();
		const runtime = registerUserControlRuntime({
			chrome,
			handler: rejectingHandler(),
		});

		const [listener] = chrome.messageEvent.listeners;
		expect(listener?.(requestMessage(), {}, () => undefined)).toBe(true);

		runtime.dispose();
	});

	it("ignores messages owned by other listeners", () => {
		const chrome = new FakeChrome();
		let handled = 0;
		const runtime = registerUserControlRuntime({
			chrome,
			handler: rejectingHandler(() => {
				handled += 1;
			}),
		});

		const [listener] = chrome.messageEvent.listeners;
		expect(listener?.({ type: "redesign-anything:content-request" }, {})).toBe(
			undefined,
		);
		expect(handled).toBe(0);

		runtime.dispose();
	});

	it("removes its listener on dispose", () => {
		const chrome = new FakeChrome();
		const runtime = registerUserControlRuntime({
			chrome,
			handler: rejectingHandler(),
		});
		expect(chrome.messageEvent.listeners).toHaveLength(1);

		runtime.dispose();
		expect(chrome.messageEvent.listeners).toHaveLength(0);
	});
});
