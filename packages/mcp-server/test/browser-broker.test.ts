/**
 * Integration tests for the leader-side browser broker at the bridge boundary.
 *
 * Every test uses a real loopback bridge and real WebSocket peers, so request
 * correlation, disconnects, and payload budgets are exercised at the same
 * boundary production uses.
 */
import type { ExtensionMessage, StyleRule } from "@redesign-anything/shared";
import { afterEach, describe, expect, it } from "vitest";
import type { RuleApplication } from "../src/application.js";
import { LoopbackBridge } from "../src/bridge.js";
import type {
	ExtensionSyncHandler,
	SyncSocket,
} from "../src/extension-sync.js";
import {
	computedStylesResult,
	inspectDomResult,
	listTabsResult,
	openExtension,
	PNG_DATA,
	screenshotResult,
} from "./browser-helpers.js";
import { delay, waitFor } from "./helpers.js";

function createApplication(): RuleApplication {
	const unavailable = async (): Promise<never> => {
		throw new Error("not implemented");
	};
	return {
		listRules: async () => [],
		getRule: unavailable,
		upsertRule: unavailable,
		patchRuleCss: unavailable,
		toggleRule: unavailable,
		deleteRule: unavailable,
		revertRule: unavailable,
		listTabs: unavailable,
		inspectDom: unavailable,
		getComputedStyles: unavailable,
		captureScreenshot: unavailable,
	};
}

function createSync(): {
	sync: ExtensionSyncHandler;
	broadcasts: StyleRule[];
	handled: ExtensionMessage[];
} {
	const broadcasts: StyleRule[] = [];
	const handled: ExtensionMessage[] = [];
	const sockets = new Set<SyncSocket>();
	return {
		sync: {
			add: (socket) => {
				sockets.add(socket);
			},
			remove: (socket) => {
				sockets.delete(socket);
			},
			broadcast: (rule) => {
				broadcasts.push(rule);
				// Mirror the real sync layer: committed records reach every peer.
				const payload = JSON.stringify({
					protocolVersion: 1,
					type: "rule-update",
					rule,
				});
				for (const socket of sockets) {
					socket.send(payload);
				}
			},
			handleMessage: (_socket, message) => {
				handled.push(message);
			},
		},
		broadcasts,
		handled,
	};
}

const bridges: LoopbackBridge[] = [];

afterEach(async () => {
	for (const bridge of bridges.splice(0)) {
		await bridge.close();
	}
});

async function startBridge(
	options: {
		maxBrowserResponseBytes?: number;
		browserRequestTimeoutMs?: number;
	} = {},
): Promise<{
	bridge: LoopbackBridge;
	broadcasts: StyleRule[];
	handled: ExtensionMessage[];
}> {
	const bridge = new LoopbackBridge({
		port: 0,
		...(options.maxBrowserResponseBytes === undefined
			? {}
			: { maxBrowserResponseBytes: options.maxBrowserResponseBytes }),
		...(options.browserRequestTimeoutMs === undefined
			? {}
			: { browserRequestTimeoutMs: options.browserRequestTimeoutMs }),
	});
	await bridge.listen();
	bridges.push(bridge);
	const { sync, broadcasts, handled } = createSync();
	bridge.attach({ application: createApplication(), sync });
	return { bridge, broadcasts, handled };
}

const testRule: StyleRule = {
	id: "rule-browser",
	name: "Browser rule",
	urlPattern: "https://example.com/*",
	patternType: "glob",
	css: "body { color: red; }",
	enabled: true,
	version: 1,
	updatedAt: 1_000,
	revisions: [{ version: 1, createdAt: 1_000 }],
};

describe("browser broker over the bridge", () => {
	it("correlates concurrent out-of-order responses", async () => {
		const { bridge } = await startBridge();
		const extension = await openExtension(bridge.extensionUrl);

		const inspection = bridge.browser.inspectDom({ maxDepth: 2 });
		const listing = bridge.browser.listTabs({});
		const requests = await extension.waitForRequests(2);
		const inspectRequest = requests.find(
			(request) => request.operation === "inspect_dom",
		);
		const listRequest = requests.find(
			(request) => request.operation === "list_tabs",
		);
		expect(inspectRequest).toBeDefined();
		expect(listRequest).toBeDefined();
		if (inspectRequest === undefined || listRequest === undefined) {
			return;
		}
		expect(inspectRequest.requestId).not.toBe(listRequest.requestId);
		expect(inspectRequest.params).toEqual({
			maxDepth: 2,
			includeAttributes: false,
		});

		// Answer the later request first: only correlation can keep them apart.
		extension.respondResult(listRequest, listTabsResult(42));
		extension.respondResult(inspectRequest, inspectDomResult("main"));

		await expect(inspection).resolves.toEqual(inspectDomResult("main"));
		await expect(listing).resolves.toEqual(listTabsResult(42));
		expect(bridge.browser.pendingCount).toBe(0);

		await extension.close();
	});

	it("rejects browser calls when two extensions are connected", async () => {
		const { bridge } = await startBridge();
		const first = await openExtension(bridge.extensionUrl);
		const second = await openExtension(bridge.extensionUrl);
		await waitFor(() => bridge.extensionClients === 2);

		await expect(bridge.browser.listTabs({})).rejects.toMatchObject({
			code: "ambiguous_extension",
		});
		await expect(
			bridge.browser.captureScreenshot({ disableRedesign: false }),
		).rejects.toMatchObject({ code: "ambiguous_extension" });

		// Neither peer may receive a request; selection is never by insertion
		// order.
		await delay(50);
		expect(first.requests).toEqual([]);
		expect(second.requests).toEqual([]);

		await first.close();
		await second.close();
	});

	it("fails the call without a connected extension", async () => {
		const { bridge } = await startBridge();
		await expect(
			bridge.browser.inspectDom({ maxDepth: 1 }),
		).rejects.toMatchObject({ code: "extension_unavailable" });
	});

	it("rejects a mismatched or malformed response", async () => {
		const { bridge } = await startBridge();
		const extension = await openExtension(bridge.extensionUrl);

		const mismatched = bridge.browser.inspectDom({ maxDepth: 1 });
		const firstRequest = await extension.waitForRequest();
		// The response is valid, but for the wrong operation.
		extension.respondResult(firstRequest, listTabsResult());
		await expect(mismatched).rejects.toMatchObject({
			code: "protocol_error",
		});

		const malformed = bridge.browser.listTabs({});
		const secondRequest = await extension.waitForRequest(
			(request) => request.requestId !== firstRequest.requestId,
		);
		extension.respondResult(secondRequest, { operation: "list_tabs" });
		await expect(malformed).rejects.toMatchObject({
			code: "protocol_error",
		});

		// The connection survives both failures.
		const healthy = bridge.browser.listTabs({});
		const thirdRequest = await extension.waitForRequest(
			(request) => request !== firstRequest && request !== secondRequest,
		);
		extension.respondResult(thirdRequest);
		await expect(healthy).resolves.toEqual(listTabsResult());

		await extension.close();
	});

	it("forwards extension error codes unchanged", async () => {
		const { bridge } = await startBridge();
		const extension = await openExtension(bridge.extensionUrl);

		const capture = bridge.browser.captureScreenshot({ disableRedesign: true });
		const request = await extension.waitForRequest();
		extension.respondError(
			request.requestId,
			"target_restricted",
			"The tab cannot host the content script",
		);

		await expect(capture).rejects.toMatchObject({
			code: "target_restricted",
			message: "The tab cannot host the content script",
		});
		await extension.close();
	});

	it("rejects an oversized response and keeps the bridge usable", async () => {
		const { bridge } = await startBridge({ maxBrowserResponseBytes: 400 });
		const extension = await openExtension(bridge.extensionUrl);

		const oversized = bridge.browser.listTabs({});
		const firstRequest = await extension.waitForRequest();
		extension.respondResult(firstRequest, {
			operation: "list_tabs",
			tabs: Array.from({ length: 12 }, (_value, index) => ({
				tabId: index + 1,
				windowId: 1,
				url: `https://example.com/${"x".repeat(40)}/${index}`,
				title: `Tab ${index}`,
				active: index === 0,
				matchedRuleIds: [],
			})),
		});
		await expect(oversized).rejects.toMatchObject({
			code: "result_too_large",
		});

		// Rule synchronization still works after the rejected response.
		expect(bridge.extensionClients).toBe(1);
		expect(bridge.browser.pendingCount).toBe(0);

		const healthy = bridge.browser.captureScreenshot({
			disableRedesign: false,
		});
		const secondRequest = await extension.waitForRequest(
			(request) => request.requestId !== firstRequest.requestId,
		);
		extension.respondResult(secondRequest, screenshotResult());
		await expect(healthy).resolves.toEqual(screenshotResult());

		await extension.close();
	});

	it("rejects pending calls when the selected socket closes", async () => {
		const { bridge } = await startBridge();
		const extension = await openExtension(bridge.extensionUrl);

		const pending = bridge.browser.inspectDom({ maxDepth: 3 });
		await extension.waitForRequest();
		await extension.close();

		await expect(pending).rejects.toMatchObject({
			code: "extension_unavailable",
		});
		expect(bridge.browser.pendingCount).toBe(0);
	});

	it("times out a call the extension never answers", async () => {
		const { bridge } = await startBridge({ browserRequestTimeoutMs: 60 });
		const extension = await openExtension(bridge.extensionUrl);

		await expect(bridge.browser.listTabs({})).rejects.toMatchObject({
			code: "request_timeout",
		});
		expect(bridge.browser.pendingCount).toBe(0);
		await extension.close();
	});

	it("answers unknown request IDs with a protocol error only", async () => {
		const { bridge } = await startBridge();
		const extension = await openExtension(bridge.extensionUrl);

		extension.respond({
			protocolVersion: 1,
			type: "browser-response",
			requestId: "missing-request",
			ok: true,
			result: listTabsResult(),
		});
		await waitFor(() =>
			extension.messages.some(
				(message) =>
					typeof message === "object" &&
					message !== null &&
					(message as { type?: string }).type === "protocol-error",
			),
		);
		expect(bridge.extensionClients).toBe(1);

		await extension.close();
	});

	it("leaves synchronization untouched while a browser call is pending", async () => {
		const { bridge, broadcasts, handled } = await startBridge();
		const extension = await openExtension(bridge.extensionUrl);

		extension.socket.send(
			JSON.stringify({
				protocolVersion: 1,
				type: "extension-hello",
				summaries: [],
			}),
		);
		await waitFor(() => handled.length === 1);

		const pending = bridge.browser.getComputedStyles({ selector: "#hero" });
		const request = await extension.waitForRequest();
		expect(request).toMatchObject({ operation: "get_computed_styles" });

		bridge.broadcastRule(testRule);
		await waitFor(() =>
			extension.messages.some(
				(message) =>
					typeof message === "object" &&
					message !== null &&
					(message as { type?: string }).type === "rule-update",
			),
		);
		expect(broadcasts).toEqual([testRule]);
		expect(handled.map((message) => message.type)).toEqual(["extension-hello"]);

		extension.respondResult(request, computedStylesResult());
		await expect(pending).resolves.toEqual(computedStylesResult());
		await extension.close();
	});

	it("keeps the HTTP request-body limit separate from the browser budget", async () => {
		const bridge = new LoopbackBridge({ port: 0, maxBodyBytes: 64 });
		await bridge.listen();
		bridges.push(bridge);
		const { sync } = createSync();
		bridge.attach({ application: createApplication(), sync });

		// The screenshot response is far above the 64-byte HTTP body limit, so
		// only a separate WebSocket budget can carry it.
		const responseBytes = Buffer.byteLength(
			JSON.stringify(screenshotResult(PNG_DATA)),
		);
		expect(responseBytes).toBeGreaterThan(64);

		const extension = await openExtension(bridge.extensionUrl);
		const capture = bridge.browser.captureScreenshot({
			disableRedesign: false,
		});
		const request = await extension.waitForRequest();
		extension.respondResult(request, screenshotResult(PNG_DATA));
		await expect(capture).resolves.toMatchObject({
			mimeType: "image/png",
			data: PNG_DATA,
		});
		await extension.close();
	});
});
