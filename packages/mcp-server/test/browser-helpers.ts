/**
 * Test helpers for browser operations over the leader's extension socket.
 *
 * A fake extension speaks the real `/ws` protocol: it records every
 * `browser-request` and answers with the response shape under test.
 */
import type {
	BrowserOperation,
	BrowserRequestMessage,
	BrowserResult,
	CaptureScreenshotResult,
	GetComputedStylesResult,
	InspectDomResult,
	ListTabsResult,
} from "@redesign-anything/shared";
import { WebSocket } from "ws";
import { delay } from "./helpers.js";

/** A valid one-pixel PNG, base64 encoded. */
export const PNG_DATA =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export function listTabsResult(tabId = 7): ListTabsResult {
	return {
		operation: "list_tabs",
		tabs: [
			{
				tabId,
				windowId: 1,
				url: `https://example.com/tab-${tabId}`,
				title: `Tab ${tabId}`,
				active: true,
				matchedRuleIds: [],
			},
		],
	};
}

export function inspectDomResult(tag = "body"): InspectDomResult {
	return {
		operation: "inspect_dom",
		root: { tag, classes: [], children: [] },
		truncated: false,
	};
}

export function computedStylesResult(): GetComputedStylesResult {
	return {
		operation: "get_computed_styles",
		matches: [
			{
				computedStyles: { display: "block" },
				inlineStyles: {},
				rect: { width: 100, height: 20, top: 0, left: 0 },
			},
		],
		truncated: false,
	};
}

export function screenshotResult(data = PNG_DATA): CaptureScreenshotResult {
	return { operation: "capture_screenshot", data, mimeType: "image/png" };
}

/**
 * A canonical successful result for one operation.
 */
export function resultFor(operation: BrowserOperation): BrowserResult {
	switch (operation) {
		case "list_tabs":
			return listTabsResult();
		case "inspect_dom":
			return inspectDomResult();
		case "get_computed_styles":
			return computedStylesResult();
		case "capture_screenshot":
			return screenshotResult();
	}
}

/**
 * A connected fake extension with helpers to answer browser requests.
 */
export interface FakeExtension {
	socket: WebSocket;
	/** Every inbound message, in arrival order. */
	messages: unknown[];
	/** Every inbound browser request, in arrival order. */
	requests: BrowserRequestMessage[];
	/** Send any raw response payload for protocol-level tests. */
	respond(response: unknown): void;
	respondResult(request: BrowserRequestMessage, result?: unknown): void;
	respondError(requestId: string, code: string, message: string): void;
	waitForRequest(
		predicate?: (request: BrowserRequestMessage) => boolean,
	): Promise<BrowserRequestMessage>;
	waitForRequests(count: number): Promise<BrowserRequestMessage[]>;
	requestsOfType(operation: BrowserOperation): BrowserRequestMessage[];
	close(): Promise<void>;
}

/**
 * Connect a fake extension to a bridge's `/ws` endpoint.
 */
export async function openExtension(url: string): Promise<FakeExtension> {
	const socket = new WebSocket(url);
	const messages: unknown[] = [];
	const requests: BrowserRequestMessage[] = [];
	socket.on("message", (data) => {
		const parsed = JSON.parse(String(data)) as unknown;
		messages.push(parsed);
		if (
			typeof parsed === "object" &&
			parsed !== null &&
			(parsed as { type?: string }).type === "browser-request"
		) {
			requests.push(parsed as BrowserRequestMessage);
		}
	});
	await new Promise<void>((resolve, reject) => {
		socket.once("open", () => resolve());
		socket.once("error", reject);
	});

	const waitForRequests = async (
		count: number,
	): Promise<BrowserRequestMessage[]> => {
		const deadline = Date.now() + 3_000;
		while (requests.length < count) {
			if (Date.now() > deadline) {
				throw new Error(`Timed out waiting for ${count} browser requests`);
			}
			await delay(5);
		}
		return [...requests];
	};

	return {
		socket,
		messages,
		requests,
		respond: (response) => {
			socket.send(JSON.stringify(response));
		},
		respondResult: (request, result) => {
			socket.send(
				JSON.stringify({
					protocolVersion: 1,
					type: "browser-response",
					requestId: request.requestId,
					ok: true,
					result: result ?? resultFor(request.operation),
				}),
			);
		},
		respondError: (requestId, code, message) => {
			socket.send(
				JSON.stringify({
					protocolVersion: 1,
					type: "browser-response",
					requestId,
					ok: false,
					error: { code, message },
				}),
			);
		},
		waitForRequest: async (predicate) => {
			const deadline = Date.now() + 3_000;
			while (Date.now() < deadline) {
				const found = requests.find((request) => predicate?.(request) ?? true);
				if (found !== undefined) {
					return found;
				}
				await delay(5);
			}
			throw new Error("Timed out waiting for a browser request");
		},
		waitForRequests,
		requestsOfType: (operation) =>
			requests.filter((request) => request.operation === operation),
		close: async () => {
			socket.terminate();
		},
	};
}
