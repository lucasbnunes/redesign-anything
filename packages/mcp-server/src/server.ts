import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type {
	CallToolResult,
	Implementation,
} from "@modelcontextprotocol/sdk/types.js";
import {
	CaptureScreenshotParamsSchema,
	GetComputedStylesParamsSchema,
	InspectDomParamsSchema,
	ListTabsParamsSchema,
	PreviewRuleParamsSchema,
} from "@redesign-anything/shared";
import type { RuleApplication } from "./application.js";
import {
	ListRulesParamsSchema,
	PatchRuleCssParamsSchema,
	RevertRuleParamsSchema,
	RuleIdParamsSchema,
	ToggleRuleParamsSchema,
	toCodedFailure,
	UpsertRuleParamsSchema,
} from "./application.js";

/**
 * MCP server identity reported during initialization.
 */
export const MCP_SERVER_INFO: Implementation = {
	name: "redesign-anything",
	version: "0.1.0",
};

/**
 * The eight rule management tools exposed over stdio.
 */
export const RULE_TOOL_NAMES = [
	"list_rules",
	"get_rule",
	"upsert_rule",
	"patch_rule_css",
	"toggle_rule",
	"delete_rule",
	"revert_rule",
	"preview_rule",
] as const;

/**
 * The four browser tools exposed beside the rule tools.
 *
 * Inspection tools return JSON text plus structured content, while
 * `capture_screenshot` returns a single image block.
 */
export const BROWSER_TOOL_NAMES = [
	"list_tabs",
	"inspect_dom",
	"get_computed_styles",
	"capture_screenshot",
] as const;

/**
 * Every MCP tool this build registers.
 */
export const MCP_TOOL_NAMES = [
	...RULE_TOOL_NAMES,
	...BROWSER_TOOL_NAMES,
] as const;

/**
 * Build an MCP server whose tools all delegate to one application.
 *
 * Registrations carry the same Zod schemas the RPC envelope validates, so the
 * discovered JSON Schema already states every required field and rejects
 * invalid input before a handler runs.
 */
export function createRuleMcpServer(
	application: RuleApplication,
	serverInfo: Implementation = MCP_SERVER_INFO,
): McpServer {
	const server = new McpServer(serverInfo);

	server.registerTool(
		"list_rules",
		{
			description:
				"List rule summaries. Optionally restrict to rules matching a URL and include disabled rules. Deleted rules are always hidden.",
			inputSchema: ListRulesParamsSchema,
		},
		async (input) => {
			try {
				return payloadResult({ rules: await application.listRules(input) });
			} catch (error) {
				return errorResult(error);
			}
		},
	);

	server.registerTool(
		"get_rule",
		{
			description:
				"Return one complete rule, including its CSS and revision metadata.",
			inputSchema: RuleIdParamsSchema,
		},
		async (input) => {
			try {
				return payloadResult({ rule: await application.getRule(input) });
			} catch (error) {
				return errorResult(error);
			}
		},
	);

	server.registerTool(
		"upsert_rule",
		{
			description:
				"Create a rule (generated ID when none is supplied) or update an existing non-deleted rule. Rejects deleted IDs.",
			inputSchema: UpsertRuleParamsSchema,
		},
		async (input) => {
			try {
				return payloadResult({ rule: await application.upsertRule(input) });
			} catch (error) {
				return errorResult(error);
			}
		},
	);

	server.registerTool(
		"patch_rule_css",
		{
			description:
				"Apply ordered literal search-and-replace patches atomically. Any search block that does not match exactly once fails the whole call.",
			inputSchema: PatchRuleCssParamsSchema,
		},
		async (input) => {
			try {
				return payloadResult({
					rule: await application.patchRuleCss(input),
				});
			} catch (error) {
				return errorResult(error);
			}
		},
	);

	server.registerTool(
		"toggle_rule",
		{
			description:
				"Enable or disable a rule without changing its CSS or URL matching fields.",
			inputSchema: ToggleRuleParamsSchema,
		},
		async (input) => {
			try {
				return payloadResult({ rule: await application.toggleRule(input) });
			} catch (error) {
				return errorResult(error);
			}
		},
	);

	server.registerTool(
		"delete_rule",
		{
			description:
				"Delete a rule, remove its active stylesheet, and retain its tombstone for synchronization.",
			inputSchema: RuleIdParamsSchema,
		},
		async (input) => {
			try {
				return payloadResult({ rule: await application.deleteRule(input) });
			} catch (error) {
				return errorResult(error);
			}
		},
	);

	server.registerTool(
		"revert_rule",
		{
			description:
				"Restore CSS from a historical version, or from the preceding revision when the version is omitted, as a new rule version.",
			inputSchema: RevertRuleParamsSchema,
		},
		async (input) => {
			try {
				return payloadResult({ rule: await application.revertRule(input) });
			} catch (error) {
				return errorResult(error);
			}
		},
	);

	server.registerTool(
		"preview_rule",
		{
			description:
				"Show candidate CSS for an existing rule on matching open pages without committing it. Set css to replace the ephemeral preview, or clear: true to restore the committed CSS. The rule's version, revisions, and timestamp do not change; commit through patch_rule_css or upsert_rule. Requires a connected extension.",
			inputSchema: PreviewRuleParamsSchema,
		},
		async (input) => {
			try {
				return payloadResult({ ...(await application.previewRule(input)) });
			} catch (error) {
				return errorResult(error);
			}
		},
	);

	server.registerTool(
		"list_tabs",
		{
			description:
				"List browser tabs with their numeric Chrome tab IDs, URL, title, activation state, and the IDs of enabled rules that match each URL.",
			inputSchema: ListTabsParamsSchema,
		},
		async (input) => {
			try {
				return payloadResult(await application.listTabs(input));
			} catch (error) {
				return errorResult(error);
			}
		},
	);

	server.registerTool(
		"inspect_dom",
		{
			description:
				"Serialize the rendered DOM of a tab, or of a selector inside it, with bounded depth, text previews, and safe attributes. Runs on the active tab when tabId is omitted.",
			inputSchema: InspectDomParamsSchema,
		},
		async (input) => {
			try {
				return payloadResult(await application.inspectDom(input));
			} catch (error) {
				return errorResult(error);
			}
		},
	);

	server.registerTool(
		"get_computed_styles",
		{
			description:
				"Return computed styles, inline declarations, and bounding rectangles for up to ten elements matching a selector. Runs on the active tab when tabId is omitted.",
			inputSchema: GetComputedStylesParamsSchema,
		},
		async (input) => {
			try {
				return payloadResult(await application.getComputedStyles(input));
			} catch (error) {
				return errorResult(error);
			}
		},
	);

	server.registerTool(
		"capture_screenshot",
		{
			description:
				"Capture the visible area of a tab as a PNG image. Set disableRedesign to true to hide injected redesign presentation in the image.",
			inputSchema: CaptureScreenshotParamsSchema,
		},
		async (input) => {
			try {
				const screenshot = await application.captureScreenshot(input);
				return {
					content: [
						{
							type: "image",
							data: screenshot.data,
							mimeType: screenshot.mimeType,
						},
					],
				};
			} catch (error) {
				return errorResult(error);
			}
		},
	);

	return server;
}

/**
 * Connect a rule MCP server to a transport.
 *
 * Defaults to stdio; tests pass a linked in-memory transport.
 */
export async function startRuleMcpServer(
	application: RuleApplication,
	transport = new StdioServerTransport(),
): Promise<McpServer> {
	const server = createRuleMcpServer(application);
	await server.connect(transport);
	return server;
}

/**
 * Serialize a successful payload as JSON text plus structured content.
 */
function payloadResult(payload: Record<string, unknown>): CallToolResult {
	return {
		content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
		structuredContent: payload,
	};
}

/**
 * Map a service or browser failure to an MCP tool error with its stable code.
 */
function errorResult(error: unknown): CallToolResult {
	const failure = toCodedFailure(error);
	const details =
		failure.details === undefined
			? ""
			: ` (${JSON.stringify(failure.details)})`;
	return {
		content: [
			{
				type: "text",
				text: `${failure.code}: ${failure.message}${details}`,
			},
		],
		isError: true,
	};
}
