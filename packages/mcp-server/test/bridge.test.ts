import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionMessage, StyleRule } from "@redesign-anything/shared";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import type { RuleApplication } from "../src/application.js";
import {
	BRIDGE_HOST,
	DEFAULT_BRIDGE_PORT,
	isAllowedOrigin,
	LoopbackBridge,
} from "../src/bridge.js";
import type {
	ExtensionSyncHandler,
	SyncSocket,
} from "../src/extension-sync.js";
import { startRuleServer } from "../src/index.js";
import { delay, waitFor } from "./helpers.js";

interface HttpResponse {
	status: number;
	headers: IncomingHttpHeaders;
	body: string;
}

function sendHttp(
	url: string,
	options: {
		method?: string;
		body?: string;
		origin?: string;
	} = {},
): Promise<HttpResponse> {
	return new Promise((resolve, reject) => {
		const parsed = new URL(url);
		const headers: Record<string, string> = {};
		if (options.body !== undefined) {
			headers["content-type"] = "application/json";
		}
		if (options.origin !== undefined) {
			headers.origin = options.origin;
		}
		const request = httpRequest(
			{
				hostname: parsed.hostname,
				port: parsed.port,
				path: `${parsed.pathname}${parsed.search}`,
				method: options.method ?? "GET",
				headers,
			},
			(response) => {
				const chunks: Buffer[] = [];
				response.on("data", (chunk: Buffer) => chunks.push(chunk));
				response.on("end", () => {
					resolve({
						status: response.statusCode ?? 0,
						headers: response.headers,
						body: Buffer.concat(chunks).toString("utf8"),
					});
				});
			},
		);
		request.on("error", reject);
		if (options.body !== undefined) {
			request.write(options.body);
		}
		request.end();
	});
}

interface RejectedUpgrade {
	status: number;
	message: string;
}

function expectUpgradeRejected(
	url: string,
	origin?: string,
): Promise<RejectedUpgrade> {
	return new Promise((resolve, reject) => {
		const socket =
			origin === undefined
				? new WebSocket(url)
				: new WebSocket(url, { origin });
		socket.on("open", () => {
			socket.terminate();
			reject(new Error("Expected the upgrade to be rejected"));
		});
		socket.on("error", (error) => {
			const match = /Unexpected server response: (\d+)/.exec(error.message);
			resolve({
				status: match === null ? 0 : Number.parseInt(match[1] ?? "", 10),
				message: error.message,
			});
		});
	});
}

interface OpenSocket {
	socket: WebSocket;
	messages: unknown[];
	waitForMessage: (
		predicate: (message: unknown) => boolean,
	) => Promise<unknown>;
	close: () => Promise<void>;
}

async function openSocket(url: string, origin?: string): Promise<OpenSocket> {
	const socket =
		origin === undefined ? new WebSocket(url) : new WebSocket(url, { origin });
	const messages: unknown[] = [];
	socket.on("message", (data) => {
		messages.push(JSON.parse(String(data)) as unknown);
	});
	await new Promise<void>((resolve, reject) => {
		socket.once("open", () => resolve());
		socket.once("error", reject);
	});
	return {
		socket,
		messages,
		waitForMessage: async (predicate) => {
			const deadline = Date.now() + 2_000;
			while (Date.now() < deadline) {
				const found = messages.find(predicate);
				if (found !== undefined) {
					return found;
				}
				await delay(5);
			}
			throw new Error("Timed out waiting for a WebSocket message");
		},
		close: async () => {
			socket.terminate();
		},
	};
}

function createApplication(): {
	application: RuleApplication;
	calls: string[];
} {
	const calls: string[] = [];
	const application: RuleApplication = {
		listRules: async () => {
			calls.push("list_rules");
			return [];
		},
		getRule: async () => {
			calls.push("get_rule");
			throw new Error("not implemented");
		},
		upsertRule: async () => {
			calls.push("upsert_rule");
			throw new Error("not implemented");
		},
		patchRuleCss: async () => {
			calls.push("patch_rule_css");
			throw new Error("not implemented");
		},
		toggleRule: async () => {
			calls.push("toggle_rule");
			throw new Error("not implemented");
		},
		deleteRule: async () => {
			calls.push("delete_rule");
			throw new Error("not implemented");
		},
		revertRule: async () => {
			calls.push("revert_rule");
			throw new Error("not implemented");
		},
		listTabs: async () => {
			calls.push("list_tabs");
			throw new Error("not implemented");
		},
		inspectDom: async () => {
			calls.push("inspect_dom");
			throw new Error("not implemented");
		},
		getComputedStyles: async () => {
			calls.push("get_computed_styles");
			throw new Error("not implemented");
		},
		captureScreenshot: async () => {
			calls.push("capture_screenshot");
			throw new Error("not implemented");
		},
	};
	return { application, calls };
}

function createSync(): {
	sync: ExtensionSyncHandler;
	broadcasts: StyleRule[];
	handled: ExtensionMessage[];
} {
	const broadcasts: StyleRule[] = [];
	const handled: ExtensionMessage[] = [];
	const sockets = new Set<SyncSocket>();
	const sync: ExtensionSyncHandler = {
		add: (socket) => {
			sockets.add(socket);
		},
		remove: (socket) => {
			sockets.delete(socket);
		},
		broadcast: (rule) => {
			broadcasts.push(rule);
		},
		handleMessage: (_socket, message) => {
			handled.push(message);
		},
	};
	return { sync, broadcasts, handled };
}

const bridges: LoopbackBridge[] = [];

afterEach(async () => {
	await Promise.all(bridges.splice(0).map(async (bridge) => bridge.close()));
});

async function startBridge(
	bridgeOptions: { maxBodyBytes?: number } = {},
): Promise<{
	bridge: LoopbackBridge;
	calls: string[];
	sync: ExtensionSyncHandler;
	broadcasts: StyleRule[];
	handled: ExtensionMessage[];
}> {
	const bridge = new LoopbackBridge({
		port: 0,
		...(bridgeOptions.maxBodyBytes === undefined
			? {}
			: { maxBodyBytes: bridgeOptions.maxBodyBytes }),
	});
	await bridge.listen();
	bridges.push(bridge);
	const { application, calls } = createApplication();
	const { sync, broadcasts, handled } = createSync();
	bridge.attach({ application, sync });
	return { bridge, calls, sync, broadcasts, handled };
}

describe("Origin policy", () => {
	it("accepts absent and chrome-extension origins only", () => {
		expect(isAllowedOrigin(undefined)).toBe(true);
		expect(isAllowedOrigin("chrome-extension://abcdefghijklmnop")).toBe(true);
		for (const origin of [
			"http://evil.example",
			"https://evil.example",
			"null",
			"file://local",
			"not a url",
			"",
			"chrome-extension://",
		]) {
			expect(isAllowedOrigin(origin), origin).toBe(false);
		}
	});
});

describe("loopback bridge", () => {
	it("binds only to the loopback interface and serves rpc", async () => {
		const { bridge, calls } = await startBridge();
		expect(bridge.host).toBe(BRIDGE_HOST);
		expect(bridge.port).toBeGreaterThan(0);
		expect(DEFAULT_BRIDGE_PORT).toBe(43120);

		const response = await sendHttp(bridge.rpcUrl, {
			method: "POST",
			body: JSON.stringify({
				protocolVersion: 1,
				operation: "list_rules",
				params: {},
			}),
		});

		expect(response.status).toBe(200);
		expect(JSON.parse(response.body)).toEqual({
			protocolVersion: 1,
			ok: true,
			result: [],
		});
		expect(calls).toEqual(["list_rules"]);
	});

	it("rejects HTTP and HTTPS origins on every endpoint before upgrade", async () => {
		const { bridge, calls, broadcasts } = await startBridge();
		const body = JSON.stringify({
			protocolVersion: 1,
			operation: "list_rules",
			params: {},
		});

		for (const origin of ["http://evil.example", "https://evil.example"]) {
			const rpc = await sendHttp(bridge.rpcUrl, {
				method: "POST",
				body,
				origin,
			});
			expect(rpc.status).toBe(403);
			expect(JSON.parse(rpc.body)).toMatchObject({
				ok: false,
				error: { code: "forbidden_origin" },
			});

			for (const path of ["/ws", "/follower", "/unknown"]) {
				const response = await sendHttp(
					`http://${bridge.host}:${bridge.port}${path}`,
					{ origin },
				);
				expect(response.status).toBe(403);
			}
		}

		for (const path of ["/ws", "/follower"]) {
			const rejected = await expectUpgradeRejected(
				`ws://${bridge.host}:${bridge.port}${path}`,
				"http://evil.example",
			);
			expect(rejected.status).toBe(403);
		}

		expect(calls).toEqual([]);
		expect(broadcasts).toEqual([]);
	});

	it("rejects null and malformed origins", async () => {
		const { bridge } = await startBridge();
		for (const origin of ["null", "garbage"]) {
			const response = await sendHttp(bridge.rpcUrl, {
				method: "POST",
				body: "{}",
				origin,
			});
			expect(response.status).toBe(403);
		}
	});

	it("accepts an extension origin and an absent origin", async () => {
		const { bridge, handled } = await startBridge();

		const extension = await openSocket(
			bridge.extensionUrl,
			"chrome-extension://abcdefghijklmnop",
		);
		extension.socket.send(
			JSON.stringify({
				protocolVersion: 1,
				type: "extension-hello",
				summaries: [],
			}),
		);
		await waitFor(() => handled.length === 1);
		expect(handled[0]).toMatchObject({ type: "extension-hello" });

		const follower = await openSocket(bridge.followerUrl);
		follower.socket.send(
			JSON.stringify({ protocolVersion: 1, type: "follower-hello" }),
		);
		await delay(20);
		expect(bridge.extensionClients).toBe(1);
		expect(bridge.followerClients).toBe(1);

		await extension.close();
		await follower.close();
	});

	it("answers unknown paths with 404 and no state change", async () => {
		const { bridge, calls, handled, broadcasts } = await startBridge();
		const response = await sendHttp(
			`http://${bridge.host}:${bridge.port}/nope`,
		);
		expect(response.status).toBe(404);
		expect(JSON.parse(response.body)).toMatchObject({
			ok: false,
			error: { code: "not_found" },
		});
		expect(calls).toEqual([]);
		expect(handled).toEqual([]);
		expect(broadcasts).toEqual([]);
	});

	it("rejects malformed RPC payloads with a structured error", async () => {
		const { bridge, calls } = await startBridge();

		const invalidJson = await sendHttp(bridge.rpcUrl, {
			method: "POST",
			body: "{",
		});
		expect(invalidJson.status).toBe(400);
		expect(JSON.parse(invalidJson.body)).toMatchObject({
			ok: false,
			error: { code: "invalid_request" },
		});

		const invalidOperation = await sendHttp(bridge.rpcUrl, {
			method: "POST",
			body: JSON.stringify({
				protocolVersion: 1,
				operation: "drop_database",
				params: {},
			}),
		});
		expect(invalidOperation.status).toBe(200);
		expect(JSON.parse(invalidOperation.body)).toMatchObject({
			ok: false,
			error: { code: "invalid_request" },
		});

		expect(calls).toEqual([]);
	});

	it("rejects oversized bodies without invoking the application", async () => {
		const { bridge, calls } = await startBridge({ maxBodyBytes: 64 });
		const response = await sendHttp(bridge.rpcUrl, {
			method: "POST",
			body: JSON.stringify({
				protocolVersion: 1,
				operation: "list_rules",
				params: { padding: "x".repeat(256) },
			}),
		});
		expect(response.status).toBe(413);
		expect(calls).toEqual([]);
	});

	it("serves rule updates to follow-up messages without losing state", async () => {
		const { bridge, handled } = await startBridge();
		const socket = await openSocket(bridge.followerUrl);
		socket.socket.send(
			JSON.stringify({ protocolVersion: 1, type: "follower-hello" }),
		);
		await delay(20);

		// Follower messages are limited to the follower schema.
		socket.socket.send(
			JSON.stringify({
				protocolVersion: 1,
				type: "rule-update",
				rule: { id: "x" },
			}),
		);
		const error = await socket.waitForMessage(
			(message) =>
				typeof message === "object" &&
				message !== null &&
				(message as { type?: string }).type === "protocol-error",
		);
		expect(error).toMatchObject({ code: "invalid-message" });
		expect(handled).toEqual([]);
		await socket.close();
	});
});

describe("non-EADDRINUSE bind failures", () => {
	it("stay fatal instead of selecting follower mode", async () => {
		const dataDir = await mkdtemp(join(tmpdir(), "redesign-bridge-"));
		try {
			await expect(
				startRuleServer({ dataDir, port: 70_000 }),
			).rejects.toBeInstanceOf(RangeError);
		} finally {
			await rm(dataDir, { recursive: true, force: true });
		}
	});
});
