/**
 * End-to-end browser forwarding: followers never open an extension socket,
 * and a replacement leader serves browser calls once one extension reconnects.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { handleRpcRequest } from "../src/application.js";
import type { RuleServerHandle } from "../src/index.js";
import { startRuleServer } from "../src/index.js";
import {
	computedStylesResult,
	inspectDomResult,
	listTabsResult,
	openExtension,
	PNG_DATA,
	screenshotResult,
} from "./browser-helpers.js";
import { getFreePort, waitFor } from "./helpers.js";

const handles: RuleServerHandle[] = [];
const directories: string[] = [];

afterEach(async () => {
	for (const handle of handles.splice(0)) {
		await handle.close();
	}
	for (const directory of directories.splice(0)) {
		await rm(directory, { recursive: true, force: true });
	}
});

async function createDataDir(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "redesign-browser-forward-"));
	directories.push(directory);
	return directory;
}

async function start(
	options: Parameters<typeof startRuleServer>[0],
): Promise<RuleServerHandle> {
	const handle = await startRuleServer(options);
	handles.push(handle);
	return handle;
}

describe("browser operations through a follower", () => {
	it("forwards every operation without owning an extension socket", async () => {
		const port = await getFreePort();
		const dataDir = await createDataDir();
		const leader = await start({ dataDir, port });
		const leaderBridge = leader.bridge;
		expect(leaderBridge).toBeDefined();
		if (leaderBridge === undefined) {
			return;
		}

		const extension = await openExtension(leaderBridge.extensionUrl);
		await waitFor(() => leaderBridge.extensionClients === 1);

		const follower = await start({ dataDir, port });
		expect(follower.role).toBe("follower");
		await waitFor(() => follower.followerConnected);
		// The follower never opens its own extension connection.
		expect(follower.bridge).toBeUndefined();

		const forwardedTabs = follower.application.listTabs({});
		const tabsRequest = await extension.waitForRequest(
			(request) => request.operation === "list_tabs",
		);
		extension.respondResult(tabsRequest, listTabsResult(23));
		expect(await forwardedTabs).toEqual(listTabsResult(23));

		const forwardedDom = follower.application.inspectDom({ maxDepth: 3 });
		const domRequest = await extension.waitForRequest(
			(request) => request.operation === "inspect_dom",
		);
		expect(domRequest.params).toMatchObject({ maxDepth: 3 });
		extension.respondResult(domRequest, inspectDomResult("section"));
		expect(await forwardedDom).toEqual(inspectDomResult("section"));

		const forwardedStyles = follower.application.getComputedStyles({
			selector: "#hero",
		});
		const stylesRequest = await extension.waitForRequest(
			(request) => request.operation === "get_computed_styles",
		);
		extension.respondResult(stylesRequest, computedStylesResult());
		expect(await forwardedStyles).toEqual(computedStylesResult());

		const forwardedImage = follower.application.captureScreenshot({
			disableRedesign: true,
		});
		const imageRequest = await extension.waitForRequest(
			(request) => request.operation === "capture_screenshot",
		);
		extension.respondResult(imageRequest, screenshotResult(PNG_DATA));
		expect(await forwardedImage).toEqual(screenshotResult(PNG_DATA));

		// Direct leader calls share the same socket and correlation map.
		const directTabs = leader.application.listTabs({});
		const directRequest = await extension.waitForRequest(
			(request) =>
				request.operation === "list_tabs" &&
				request.requestId !== tabsRequest.requestId,
		);
		extension.respondResult(directRequest, listTabsResult(24));
		expect(await directTabs).toEqual(listTabsResult(24));

		await extension.close();
		await waitFor(() => leaderBridge.extensionClients === 0);

		await expect(follower.application.listTabs({})).rejects.toMatchObject({
			code: "extension_unavailable",
		});

		const unknown = await handleRpcRequest(leader.application, {
			protocolVersion: 1,
			operation: "launch_missiles",
			params: {},
		});
		expect(unknown).toMatchObject({
			ok: false,
			error: { code: "invalid_request" },
		});
	});

	it("serves browser calls after failover and extension reconnection", async () => {
		const port = await getFreePort();
		const dataDir = await createDataDir();
		const first = await start({ dataDir, port, electionJitterMs: () => 50 });
		const second = await start({ dataDir, port, electionJitterMs: () => 50 });
		expect(first.role).toBe("leader");
		expect(second.role).toBe("follower");
		await waitFor(() => second.followerConnected);

		const firstBridge = first.bridge;
		expect(firstBridge).toBeDefined();
		if (firstBridge === undefined) {
			return;
		}
		const firstExtension = await openExtension(firstBridge.extensionUrl);
		await waitFor(() => firstBridge.extensionClients === 1);
		const forwardedBefore = second.application.listTabs({});
		const firstRequest = await firstExtension.waitForRequest();
		firstExtension.respondResult(firstRequest);
		expect(await forwardedBefore).toEqual(listTabsResult());

		await firstExtension.close();
		await first.close();

		await waitFor(() => second.role === "leader", 5_000);
		const replacement = second.bridge;
		expect(replacement).toBeDefined();
		if (replacement === undefined) {
			return;
		}

		// No extension is connected to the replacement leader yet.
		await expect(second.application.listTabs({})).rejects.toMatchObject({
			code: "extension_unavailable",
		});

		const reconnected = await openExtension(replacement.extensionUrl);
		await waitFor(() => replacement.extensionClients === 1);

		const direct = second.application.inspectDom({ maxDepth: 2 });
		const directRequest = await reconnected.waitForRequest();
		reconnected.respondResult(directRequest, inspectDomResult("article"));
		expect(await direct).toEqual(inspectDomResult("article"));

		const later = await start({ dataDir, port, electionJitterMs: () => 50 });
		expect(later.role).toBe("follower");
		await waitFor(() => later.followerConnected, 5_000);
		expect(later.bridge).toBeUndefined();

		const forwarded = later.application.captureScreenshot({
			disableRedesign: false,
		});
		const forwardedRequest = await reconnected.waitForRequest(
			(request) => request.operation === "capture_screenshot",
		);
		reconnected.respondResult(forwardedRequest, screenshotResult(PNG_DATA));
		expect(await forwarded).toEqual(screenshotResult(PNG_DATA));

		await reconnected.close();
	});
});
