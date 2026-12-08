import { writeFile } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { PreviewRuleParams, StyleRule } from "@redesign-anything/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RuleApplication } from "../src/application.js";
import {
	createFetchRpcSend,
	createFollowerApplication,
	createLeaderApplication,
	handleRpcRequest,
} from "../src/application.js";
import type { BrowserApplication } from "../src/browser-broker.js";
import { BrowserServiceError } from "../src/browser-broker.js";
import { LeaderExtensionSync } from "../src/extension-sync.js";
import { startRuleServer } from "../src/index.js";
import { createRuleMcpServer } from "../src/server.js";
import { RuleService } from "../src/service.js";
import { RuleStorage } from "../src/storage.js";
import {
	computedStylesResult,
	inspectDomResult,
	listTabsResult,
	PNG_DATA,
	screenshotResult,
} from "./browser-helpers.js";
import { createTempDir, delay, removeTempDir, waitFor } from "./helpers.js";

interface Fixture {
	dataDir: string;
	storage: RuleStorage;
	service: RuleService;
	application: RuleApplication;
	close: () => Promise<void>;
}

const fixtures: Fixture[] = [];
const handles: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
	await Promise.all(
		handles.splice(0).map(async (handle) => {
			await handle.close();
		}),
	);
	await Promise.all(
		fixtures.splice(0).map(async (fixture) => {
			fixture.service.close();
			await removeTempDir(fixture.dataDir);
		}),
	);
});

async function createFixture(now?: number): Promise<Fixture> {
	const dataDir = await createTempDir("redesign-server-");
	const storage = await RuleStorage.open({ dataDir });
	const service = new RuleService(
		storage,
		now === undefined ? {} : { now: () => now },
	);
	const fixture: Fixture = {
		dataDir,
		storage,
		service,
		application: createLeaderApplication(service),
		close: async () => {
			service.close();
			await removeTempDir(dataDir);
		},
	};
	fixtures.push(fixture);
	return fixture;
}

interface ConnectedServer {
	client: Client;
	server: McpServer;
	close: () => Promise<void>;
}

async function connectServer(
	application: RuleApplication,
): Promise<ConnectedServer> {
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	const server = createRuleMcpServer(application);
	const client = new Client({ name: "test-client", version: "0.0.0" });
	await Promise.all([
		server.connect(serverTransport),
		client.connect(clientTransport),
	]);
	const connected: ConnectedServer = {
		client,
		server,
		close: async () => {
			await client.close();
			await server.close();
		},
	};
	handles.push(connected);
	return connected;
}

function payloadOf(result: CallToolResult): Record<string, unknown> {
	expect(result.isError).toBeFalsy();
	expect(result.structuredContent).toBeDefined();
	return result.structuredContent as Record<string, unknown>;
}

function ruleOf(result: CallToolResult): StyleRule {
	return payloadOf(result).rule as StyleRule;
}

const createInput = {
	id: "test-rule",
	name: "Example",
	urlPattern: "https://example.com/*",
	patternType: "glob",
	css: "body { color: red; margin: 0; }",
} as const;

describe("MCP tool discovery", () => {
	it("lists all twelve tools with their required input fields", async () => {
		const fixture = await createFixture();
		const { client } = await connectServer(fixture.application);

		const { tools } = await client.listTools();

		expect(tools.map((tool) => tool.name).sort()).toEqual([
			"capture_screenshot",
			"delete_rule",
			"get_computed_styles",
			"get_rule",
			"inspect_dom",
			"list_rules",
			"list_tabs",
			"patch_rule_css",
			"preview_rule",
			"revert_rule",
			"toggle_rule",
			"upsert_rule",
		]);

		const required = Object.fromEntries(
			tools.map((tool) => [
				tool.name,
				((tool.inputSchema.required as string[] | undefined) ?? []).sort(),
			]),
		);
		expect(required).toEqual({
			capture_screenshot: [],
			delete_rule: ["id"],
			get_computed_styles: ["selector"],
			get_rule: ["id"],
			inspect_dom: [],
			list_rules: [],
			list_tabs: [],
			patch_rule_css: ["id", "patches"],
			preview_rule: ["id"],
			revert_rule: ["id"],
			toggle_rule: ["enabled", "id"],
			upsert_rule: ["css", "name", "urlPattern"],
		});
	});
});

describe("MCP rule tool results", () => {
	async function exerciseTools(
		application: RuleApplication,
	): Promise<Record<string, unknown>> {
		const { client } = await connectServer(application);

		const created = await client.callTool({
			name: "upsert_rule",
			arguments: createInput,
		});
		const rule = ruleOf(created as CallToolResult);
		expect(rule.version).toBe(1);

		const listed = await client.callTool({
			name: "list_rules",
			arguments: { url: "https://example.com/page" },
		});
		const summaries = payloadOf(listed as CallToolResult).rules;
		expect(summaries).toEqual([
			{ id: rule.id, updatedAt: rule.updatedAt, version: rule.version },
		]);

		const fetched = await client.callTool({
			name: "get_rule",
			arguments: { id: rule.id },
		});
		expect(ruleOf(fetched as CallToolResult)).toEqual(rule);

		const patched = await client.callTool({
			name: "patch_rule_css",
			arguments: {
				id: rule.id,
				patches: [{ search: "color: red", replacement: "color: blue" }],
			},
		});
		const patchedRule = ruleOf(patched as CallToolResult);
		expect(patchedRule.css).toBe("body { color: blue; margin: 0; }");
		expect(patchedRule.version).toBe(2);

		const toggled = await client.callTool({
			name: "toggle_rule",
			arguments: { id: rule.id, enabled: false },
		});
		const disabledRule = ruleOf(toggled as CallToolResult);
		expect(disabledRule.enabled).toBe(false);
		expect(disabledRule.version).toBe(3);

		const reverted = await client.callTool({
			name: "revert_rule",
			arguments: { id: rule.id, version: 1 },
		});
		const revertedRule = ruleOf(reverted as CallToolResult);
		expect(revertedRule.css).toBe("body { color: red; margin: 0; }");
		expect(revertedRule.version).toBe(4);

		const deleted = await client.callTool({
			name: "delete_rule",
			arguments: { id: rule.id },
		});
		const tombstone = ruleOf(deleted as CallToolResult);
		expect(tombstone.deletedAt).toBeDefined();
		expect(tombstone.version).toBe(5);

		const afterDelete = await client.callTool({
			name: "list_rules",
			arguments: { includeDisabled: true },
		});
		expect(payloadOf(afterDelete as CallToolResult).rules).toEqual([]);

		return {
			rule,
			patchedRule,
			disabledRule,
			revertedRule,
			tombstone,
		};
	}

	it("returns the documented payload for every tool", async () => {
		const fixture = await createFixture();
		await exerciseTools(fixture.application);
	});

	it("returns the same results through the follower application", async () => {
		const leaderFixture = await createFixture(1_000_000);
		const followerFixture = await createFixture(1_000_000);
		const requests: unknown[] = [];
		const followerApplication = createFollowerApplication(async (request) => {
			requests.push(request);
			return handleRpcRequest(followerFixture.application, request);
		});

		const leaderResults = await exerciseTools(leaderFixture.application);
		const followerResults = await exerciseTools(followerApplication);

		expect(followerResults).toEqual(leaderResults);
		expect(requests.length).toBeGreaterThan(0);
		for (const request of requests) {
			expect(request).toMatchObject({
				protocolVersion: 1,
				operation: expect.any(String),
				params: expect.any(Object),
			});
			const params = (request as { params: Record<string, unknown> }).params;
			expect(Object.values(params)).not.toContain(undefined);
		}
	});

	it("returns equivalent error codes through the follower application", async () => {
		const leaderFixture = await createFixture();
		const followerApplication = createFollowerApplication(async (request) =>
			handleRpcRequest(leaderFixture.application, request),
		);

		await expect(
			leaderFixture.application.getRule({ id: "missing" }),
		).rejects.toMatchObject({ code: "rule_not_found" });
		await expect(
			followerApplication.getRule({ id: "missing" }),
		).rejects.toMatchObject({ code: "rule_not_found" });

		await expect(
			followerApplication.patchRuleCss({
				id: "missing",
				patches: [{ search: "a", replacement: "b" }],
			}),
		).rejects.toMatchObject({ code: "rule_not_found" });
	});

	it("returns the preview payload without changing the stored rule", async () => {
		const fixture = await createFixture(1_000_000);
		const broadcastPreview = vi.fn();
		const application = createLeaderApplication(fixture.service, undefined, {
			size: 1,
			broadcastPreview,
		});
		const { client } = await connectServer(application);

		const created = ruleOf(
			(await client.callTool({
				name: "upsert_rule",
				arguments: createInput,
			})) as CallToolResult,
		);

		const preview = (await client.callTool({
			name: "preview_rule",
			arguments: {
				id: created.id,
				css: "body { color: blue; }",
			},
		})) as CallToolResult;

		expect(payloadOf(preview)).toEqual({
			id: created.id,
			baseVersion: 1,
			cleared: false,
		});
		expect(broadcastPreview).toHaveBeenCalledWith(created.id, {
			css: "body { color: blue; }",
			baseVersion: 1,
		});
		expect(
			ruleOf(
				(await client.callTool({
					name: "get_rule",
					arguments: { id: created.id },
				})) as CallToolResult,
			),
		).toEqual(created);
	});

	it("serializes both the JSON text and structured content", async () => {
		const fixture = await createFixture();
		const { client } = await connectServer(fixture.application);

		const result = (await client.callTool({
			name: "upsert_rule",
			arguments: createInput,
		})) as CallToolResult;

		expect(payloadOf(result)).toEqual({
			rule: ruleOf(result),
		});
		const text = result.content[0];
		expect(text).toMatchObject({ type: "text" });
		if (text?.type === "text") {
			expect(JSON.parse(text.text)).toEqual(result.structuredContent);
		}
	});
});

describe("MCP rule tool validation", () => {
	it("rejects a missing required field without changing state", async () => {
		const fixture = await createFixture();
		const { client } = await connectServer(fixture.application);

		const result = (await client.callTool({
			name: "upsert_rule",
			arguments: { name: "Example", css: "body {}" },
		})) as CallToolResult;

		expect(result.isError).toBe(true);
		expect(result.content[0]).toMatchObject({ type: "text" });
		const text = result.content[0];
		if (text?.type === "text") {
			expect(text.text).toMatch(/urlPattern/);
		}
		expect(fixture.storage.listRules()).toEqual([]);
	});

	it("rejects an unsupported pattern type", async () => {
		const fixture = await createFixture();
		const { client } = await connectServer(fixture.application);

		const result = (await client.callTool({
			name: "upsert_rule",
			arguments: { ...createInput, patternType: "wildcard" },
		})) as CallToolResult;

		expect(result.isError).toBe(true);
		expect(fixture.storage.listRules()).toEqual([]);
	});

	it("rejects an invalid numeric value", async () => {
		const fixture = await createFixture();
		const { client } = await connectServer(fixture.application);

		const result = (await client.callTool({
			name: "upsert_rule",
			arguments: { ...createInput, priority: "high" },
		})) as CallToolResult;

		expect(result.isError).toBe(true);
		expect(fixture.storage.listRules()).toEqual([]);
	});

	it("rejects an invalid patch payload", async () => {
		const fixture = await createFixture();
		await fixture.service.upsertRule(createInput);
		const { client } = await connectServer(fixture.application);

		const result = (await client.callTool({
			name: "patch_rule_css",
			arguments: { id: createInput.id, patches: "not-an-array" },
		})) as CallToolResult;

		expect(result.isError).toBe(true);
		expect(fixture.storage.getRule(createInput.id)?.version).toBe(1);
	});

	it("maps service failures to tool errors with their code", async () => {
		const fixture = await createFixture();
		const { client } = await connectServer(fixture.application);

		const result = (await client.callTool({
			name: "get_rule",
			arguments: { id: "missing" },
		})) as CallToolResult;

		expect(result.isError).toBe(true);
		const text = result.content[0];
		if (text?.type === "text") {
			expect(text.text).toContain("rule_not_found");
		}
	});

	it("reports the failing patch index as a tool error", async () => {
		const fixture = await createFixture();
		await fixture.service.upsertRule(createInput);
		const { client } = await connectServer(fixture.application);

		const result = (await client.callTool({
			name: "patch_rule_css",
			arguments: {
				id: createInput.id,
				patches: [{ search: "absent", replacement: "x" }],
			},
		})) as CallToolResult;

		expect(result.isError).toBe(true);
		const text = result.content[0];
		if (text?.type === "text") {
			expect(text.text).toContain("patch_conflict");
			expect(text.text).toContain("failingIndex");
		}
	});
});

describe("leader preview delivery", () => {
	it("broadcasts set and clear messages to connected extension sockets", async () => {
		const fixture = await createFixture(1_000_000);
		const created = await fixture.service.upsertRule(createInput);
		const sent: string[] = [];
		const sync = new LeaderExtensionSync(fixture.storage);
		const socket = {
			send: (data: string) => {
				sent.push(data);
			},
			close: () => undefined,
		};
		sync.add(socket);
		const application = createLeaderApplication(
			fixture.service,
			undefined,
			sync,
		);

		const setResult = await application.previewRule({
			id: created.id,
			css: "body { color: blue; }",
		});
		const clearResult = await application.previewRule({
			id: created.id,
			clear: true,
		});

		expect(setResult).toEqual({
			id: created.id,
			baseVersion: 1,
			cleared: false,
		});
		expect(clearResult).toEqual({
			id: created.id,
			baseVersion: 1,
			cleared: true,
		});
		expect(sent.map((payload) => JSON.parse(payload))).toEqual([
			{
				protocolVersion: 1,
				type: "preview-update",
				ruleId: created.id,
				entry: { css: "body { color: blue; }", baseVersion: 1 },
			},
			{
				protocolVersion: 1,
				type: "preview-update",
				ruleId: created.id,
				entry: null,
			},
		]);
		expect(fixture.storage.getRule(created.id)).toEqual(created);
	});

	it("returns a structured error when no extension is connected", async () => {
		const fixture = await createFixture();
		const created = await fixture.service.upsertRule(createInput);
		const application = createLeaderApplication(
			fixture.service,
			undefined,
			new LeaderExtensionSync(fixture.storage),
		);

		await expect(
			application.previewRule({
				id: created.id,
				css: "body { color: blue; }",
			}),
		).rejects.toMatchObject({
			code: "extension_unavailable",
			message: expect.stringContaining("extension"),
		});
		expect(fixture.storage.getRule(created.id)).toEqual(created);
	});
});

describe("follower RPC forwarding", () => {
	it("posts validated envelopes through the fetch-based transport", async () => {
		const fixture = await createFixture(1_000_000);
		const calls: Array<{ input: unknown; init?: RequestInit }> = [];
		const fetchImplementation = (async (
			input: unknown,
			init?: RequestInit,
		): Promise<Response> => {
			calls.push({ input, init });
			const request = JSON.parse(String(init?.body));
			const response = await handleRpcRequest(fixture.application, request);
			return new Response(JSON.stringify(response), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}) as typeof fetch;
		const follower = createFollowerApplication(
			createFetchRpcSend("http://127.0.0.1:43120/rpc", fetchImplementation),
		);

		const created = await follower.upsertRule({
			id: "fetch-rule",
			name: "Fetched",
			urlPattern: "https://example.com/*",
			patternType: "glob",
			css: "body {}",
		});

		expect(created.id).toBe("fetch-rule");
		expect(calls).toHaveLength(1);
		const call = calls[0];
		expect(String(call?.input)).toBe("http://127.0.0.1:43120/rpc");
		expect(call?.init?.method).toBe("POST");
		expect(
			(call?.init?.headers as Record<string, string> | undefined)?.[
				"content-type"
			],
		).toBe("application/json");
		expect(JSON.parse(String(call?.init?.body))).toMatchObject({
			protocolVersion: 1,
			operation: "upsert_rule",
			params: { id: "fetch-rule" },
		});
	});

	it("reports an HTTP rejection from the fetch transport as rpc_unavailable", async () => {
		const fetchImplementation = (async () =>
			new Response("forbidden", { status: 403 })) as typeof fetch;
		const follower = createFollowerApplication(
			createFetchRpcSend("http://127.0.0.1:43120/rpc", fetchImplementation),
		);

		await expect(follower.listRules({})).rejects.toMatchObject({
			code: "rpc_unavailable",
		});
	});

	it("reports an unavailable leader as rpc_unavailable", async () => {
		const follower = createFollowerApplication(async () => {
			throw new Error("connection refused");
		});

		await expect(follower.listRules({})).rejects.toMatchObject({
			code: "rpc_unavailable",
		});
	});

	it("rejects an invalid leader response as a protocol error", async () => {
		const follower = createFollowerApplication(async () => ({ nope: true }));

		await expect(follower.listRules({})).rejects.toMatchObject({
			code: "protocol_error",
		});
	});

	it("validates leader results before they reach MCP", async () => {
		const follower = createFollowerApplication(async () => ({
			protocolVersion: 1,
			ok: true,
			result: { not: "a rule" },
		}));

		await expect(follower.getRule({ id: "x" })).rejects.toMatchObject({
			code: "protocol_error",
		});
	});

	it("forwards preview_rule with identical validation results", async () => {
		const fixture = await createFixture(1_000_000);
		const created = await fixture.service.upsertRule(createInput);
		const sent: string[] = [];
		const sync = new LeaderExtensionSync(fixture.storage);
		sync.add({
			send: (data: string) => {
				sent.push(data);
			},
			close: () => undefined,
		});
		const leader = createLeaderApplication(fixture.service, undefined, sync);
		const requests: unknown[] = [];
		const follower = createFollowerApplication(async (request) => {
			requests.push(request);
			return handleRpcRequest(leader, request);
		});

		await expect(
			follower.previewRule({
				id: created.id,
				css: "body { color: blue; }",
			}),
		).resolves.toEqual({
			id: created.id,
			baseVersion: 1,
			cleared: false,
		});
		await expect(
			follower.previewRule({ id: created.id, clear: true }),
		).resolves.toEqual({
			id: created.id,
			baseVersion: 1,
			cleared: true,
		});
		await expect(
			follower.previewRule({
				id: created.id,
				css: "body { }",
				clear: true,
			} as unknown as PreviewRuleParams),
		).rejects.toMatchObject({ code: "invalid_params" });

		expect(
			requests.map((request) => (request as { operation?: string }).operation),
		).toEqual(["preview_rule", "preview_rule", "preview_rule"]);
		expect(sent).toHaveLength(2);
	});

	it("returns invalid parameter errors from the RPC dispatcher", async () => {
		const fixture = await createFixture();
		const response = await handleRpcRequest(fixture.application, {
			protocolVersion: 1,
			operation: "toggle_rule",
			params: { id: "x" },
		});

		expect(response).toMatchObject({
			ok: false,
			error: { code: "invalid_params" },
		});
		expect(fixture.storage.listRules()).toEqual([]);
	});
});

describe("startRuleServer wiring", () => {
	it("commits external stylesheet edits through the rule service", async () => {
		const dataDir = await createTempDir("redesign-wiring-");
		const onCommitted = vi.fn();
		const handle = await startRuleServer({
			dataDir,
			debounceMs: 50,
			onCommitted,
			port: 0,
		});
		handles.push(handle);
		const storage = handle.storage;
		const service = handle.service;
		expect(storage).toBeDefined();
		expect(service).toBeDefined();
		if (storage === undefined || service === undefined) {
			return;
		}

		const created = await service.upsertRule(createInput);
		expect(created.version).toBe(1);
		await delay(300);

		const edited = "body { color: green; }";
		await writeFile(storage.stylesheetPath(created.id), edited, "utf8");

		await waitFor(() => storage.getRule(created.id)?.version === 2, 3_000);
		const updated = storage.getRule(created.id);
		expect(updated?.css).toBe(edited);
		expect(updated?.revisions.at(-1)?.summary).toBe("External stylesheet edit");
		expect(await storage.readHistorySnapshot(created.id, 2)).toBe(edited);
		expect(onCommitted).toHaveBeenCalledTimes(2);
		expect(onCommitted).toHaveBeenLastCalledWith(updated);
	});
});

interface BrowserCalls {
	operation: string;
	params: unknown;
}

/**
 * A leader browser delegate with canonical results and recorded parameters.
 */
function createBrowserApplication(
	overrides: Partial<BrowserApplication> = {},
): { browser: BrowserApplication; calls: BrowserCalls[] } {
	const calls: BrowserCalls[] = [];
	const browser: BrowserApplication = {
		listTabs: async (params) => {
			calls.push({ operation: "list_tabs", params });
			return listTabsResult(11);
		},
		inspectDom: async (params) => {
			calls.push({ operation: "inspect_dom", params });
			return inspectDomResult("main");
		},
		getComputedStyles: async (params) => {
			calls.push({ operation: "get_computed_styles", params });
			return computedStylesResult();
		},
		captureScreenshot: async (params) => {
			calls.push({ operation: "capture_screenshot", params });
			return screenshotResult();
		},
		...overrides,
	};
	return { browser, calls };
}

describe("MCP browser tool results", () => {
	async function connectBrowser(
		options: { overrides?: Partial<BrowserApplication> } = {},
	): Promise<{
		client: Client;
		calls: BrowserCalls[];
	}> {
		const fixture = await createFixture(1_000_000);
		const { browser, calls } = createBrowserApplication(options.overrides);
		const application = createLeaderApplication(fixture.service, browser);
		const { client } = await connectServer(application);
		return { client, calls };
	}

	it("returns text plus structured content for each inspection tool", async () => {
		const { client, calls } = await connectBrowser();

		const tabs = (await client.callTool({
			name: "list_tabs",
			arguments: {},
		})) as CallToolResult;
		expect(payloadOf(tabs)).toEqual(listTabsResult(11));
		const tabsText = tabs.content[0];
		if (tabsText?.type === "text") {
			expect(JSON.parse(tabsText.text)).toEqual(tabs.structuredContent);
		}

		const dom = (await client.callTool({
			name: "inspect_dom",
			arguments: { selector: "#hero", includeAttributes: true },
		})) as CallToolResult;
		expect(payloadOf(dom)).toEqual(inspectDomResult("main"));
		expect(calls[1]).toEqual({
			operation: "inspect_dom",
			params: {
				selector: "#hero",
				maxDepth: 6,
				includeAttributes: true,
			},
		});

		const styles = (await client.callTool({
			name: "get_computed_styles",
			arguments: { selector: ".card" },
		})) as CallToolResult;
		expect(payloadOf(styles)).toEqual(computedStylesResult());
		const styleParams = calls[2]?.params as {
			selector: string;
			properties: string[];
		};
		expect(styleParams.selector).toBe(".card");
		expect(styleParams.properties).toContain("display");
	});

	it("returns a single image block for capture_screenshot", async () => {
		const { client, calls } = await connectBrowser();

		const result = (await client.callTool({
			name: "capture_screenshot",
			arguments: { disableRedesign: true },
		})) as CallToolResult;

		expect(result.isError).toBeFalsy();
		expect(result.content).toHaveLength(1);
		expect(result.content[0]).toEqual({
			type: "image",
			data: PNG_DATA,
			mimeType: "image/png",
		});
		expect(result.structuredContent).toBeUndefined();
		expect(calls[0]).toEqual({
			operation: "capture_screenshot",
			params: { disableRedesign: true },
		});
	});

	it("maps browser failures to tool errors with their code", async () => {
		const { client } = await connectBrowser({
			overrides: {
				inspectDom: async () => {
					throw new BrowserServiceError(
						"target_restricted",
						"The tab cannot host the content script",
					);
				},
			},
		});

		const result = (await client.callTool({
			name: "inspect_dom",
			arguments: {},
		})) as CallToolResult;

		expect(result.isError).toBe(true);
		const text = result.content[0];
		if (text?.type === "text") {
			expect(text.text).toContain("target_restricted");
			expect(text.text).toContain("cannot host");
		}
	});

	it("forwards capture_target_hidden with its code and message unchanged", async () => {
		const message =
			"Tab 7 is not visible, so the capture cannot see the page. Show the window that contains this tab, then retry. No page or tab state was changed.";
		const { client } = await connectBrowser({
			overrides: {
				captureScreenshot: async () => {
					throw new BrowserServiceError("capture_target_hidden", message);
				},
			},
		});

		const result = (await client.callTool({
			name: "capture_screenshot",
			arguments: { tabId: 7 },
		})) as CallToolResult;

		expect(result.isError).toBe(true);
		const text = result.content[0];
		if (text?.type === "text") {
			expect(text.text).toBe(`capture_target_hidden: ${message}`);
		}
	});

	it("rejects invalid browser arguments before reaching the extension", async () => {
		const { client, calls } = await connectBrowser();

		const tooDeep = (await client.callTool({
			name: "inspect_dom",
			arguments: { maxDepth: 99 },
		})) as CallToolResult;
		expect(tooDeep.isError).toBe(true);

		const missingSelector = (await client.callTool({
			name: "get_computed_styles",
			arguments: {},
		})) as CallToolResult;
		expect(missingSelector.isError).toBe(true);

		const unknownOperation = (await client.callTool({
			name: "capture_screenshot",
			arguments: { tabId: -1 },
		})) as CallToolResult;
		expect(unknownOperation.isError).toBe(true);

		expect(calls).toEqual([]);
	});
});

describe("browser tool follower forwarding", () => {
	it("forwards all four browser operations and validates the results", async () => {
		const fixture = await createFixture(1_000_000);
		const { browser } = createBrowserApplication();
		const leader = createLeaderApplication(fixture.service, browser);
		const requests: unknown[] = [];
		const follower = createFollowerApplication(async (request) => {
			requests.push(request);
			return handleRpcRequest(leader, request);
		});

		expect(await follower.listTabs({})).toEqual(listTabsResult(11));
		expect(await follower.inspectDom({ maxDepth: 2 })).toEqual(
			inspectDomResult("main"),
		);
		expect(await follower.getComputedStyles({ selector: "#hero" })).toEqual(
			computedStylesResult(),
		);
		expect(await follower.captureScreenshot({ disableRedesign: true })).toEqual(
			screenshotResult(),
		);

		expect(
			requests.map((request) => (request as { operation?: string }).operation),
		).toEqual([
			"list_tabs",
			"inspect_dom",
			"get_computed_styles",
			"capture_screenshot",
		]);
	});

	it("rejects a result that does not match the requested operation", async () => {
		const follower = createFollowerApplication(async () => ({
			protocolVersion: 1,
			ok: true,
			result: inspectDomResult(),
		}));

		await expect(follower.listTabs({})).rejects.toMatchObject({
			code: "protocol_error",
		});
	});

	it("rejects a malformed browser result before MCP sees it", async () => {
		const follower = createFollowerApplication(async () => ({
			protocolVersion: 1,
			ok: true,
			result: { operation: "list_tabs", tabs: "not-an-array" },
		}));

		await expect(follower.listTabs({})).rejects.toMatchObject({
			code: "protocol_error",
		});
	});

	it("preserves browser error codes from the leader", async () => {
		const fixture = await createFixture(1_000_000);
		const { browser } = createBrowserApplication({
			captureScreenshot: async () => {
				throw new BrowserServiceError(
					"capture_timeout",
					"The paint barrier did not complete",
				);
			},
		});
		const leader = createLeaderApplication(fixture.service, browser);
		const follower = createFollowerApplication(async (request) =>
			handleRpcRequest(leader, request),
		);

		await expect(
			follower.captureScreenshot({ disableRedesign: false }),
		).rejects.toMatchObject({
			code: "capture_timeout",
			message: "The paint barrier did not complete",
		});
	});
});
