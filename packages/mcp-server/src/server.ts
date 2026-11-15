import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type {
	CallToolResult,
	Implementation,
} from "@modelcontextprotocol/sdk/types.js";
import type { RuleApplication } from "./application.js";
import {
	ListRulesParamsSchema,
	PatchRuleCssParamsSchema,
	RevertRuleParamsSchema,
	RuleIdParamsSchema,
	ToggleRuleParamsSchema,
	UpsertRuleParamsSchema,
} from "./application.js";
import { RuleServiceError } from "./service.js";

/**
 * MCP server identity reported during initialization.
 */
export const MCP_SERVER_INFO: Implementation = {
	name: "redesign-anything",
	version: "0.1.0",
};

/**
 * The seven rule management tools exposed over stdio.
 */
export const RULE_TOOL_NAMES = [
	"list_rules",
	"get_rule",
	"upsert_rule",
	"patch_rule_css",
	"toggle_rule",
	"delete_rule",
	"revert_rule",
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
 * Map a service failure to an MCP tool error with its stable code.
 */
function errorResult(error: unknown): CallToolResult {
	const serviceError =
		error instanceof RuleServiceError
			? error
			: new RuleServiceError(
					"internal_error",
					error instanceof Error ? error.message : String(error),
				);
	const details =
		serviceError.details === undefined
			? ""
			: ` (${JSON.stringify(serviceError.details)})`;
	return {
		content: [
			{
				type: "text",
				text: `${serviceError.code}: ${serviceError.message}${details}`,
			},
		],
		isError: true,
	};
}
