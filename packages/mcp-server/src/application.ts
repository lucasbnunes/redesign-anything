import type {
	BrowserOperation,
	BrowserResult,
	CaptureScreenshotResult,
	CssPreviewEntry,
	GetComputedStylesResult,
	InspectDomResult,
	ListTabsResult,
	PreviewRuleParams,
	PreviewRuleResult,
	RpcOperation,
	RpcRequest,
	RpcResponse,
	RuleSummary,
	StyleRule,
} from "@redesign-anything/shared";
import {
	CaptureScreenshotParamsSchema,
	GetComputedStylesParamsSchema,
	InspectDomParamsSchema,
	ListTabsParamsSchema,
	PatternTypeSchema,
	PROTOCOL_VERSION,
	PreviewRuleParamsSchema,
	PreviewRuleResultSchema,
	RpcRequestSchema,
	RpcResponseSchema,
	RuleSummarySchema,
	StyleRuleSchema,
} from "@redesign-anything/shared";
import { z } from "zod";
import {
	BROWSER_BROKER_ERROR_CODES,
	type BrowserApplication,
	BrowserServiceError,
	createUnavailableBrowserApplication,
	parseBrowserResult,
} from "./browser-broker.js";
import type {
	DeleteRuleInput,
	ListRulesQuery,
	PatchRuleCssInput,
	RevertRuleInput,
	RuleService,
	RuleServiceErrorCode,
	ToggleRuleInput,
	UpsertRuleInput,
} from "./service.js";
import { RuleServiceError } from "./service.js";

/**
 * The leader's ephemeral preview transport.
 *
 * The leader sync layer implements this; keeping it structural lets rule-only
 * tests omit an extension connection without importing WebSocket machinery.
 */
export interface PreviewDelivery {
	/** Number of connected extension peers. */
	readonly size: number;
	/** Send one set or clear message to every connected extension. */
	broadcastPreview(ruleId: string, entry: CssPreviewEntry | null): void;
}

/**
 * The single application interface behind every MCP rule and browser tool.
 *
 * Both the leader (local service plus browser broker) and the follower (leader
 * RPC) implement it, so validation, version semantics, revisions, browser
 * correlation, and error mapping cannot drift between process roles.
 */
export interface RuleApplication extends BrowserApplication {
	listRules(input: ListRulesQuery): Promise<RuleSummary[]>;
	getRule(input: { id: string }): Promise<StyleRule>;
	upsertRule(input: UpsertRuleInput): Promise<StyleRule>;
	patchRuleCss(input: PatchRuleCssInput): Promise<StyleRule>;
	toggleRule(input: ToggleRuleInput): Promise<StyleRule>;
	deleteRule(input: DeleteRuleInput): Promise<StyleRule>;
	revertRule(input: RevertRuleInput): Promise<StyleRule>;
	previewRule(input: PreviewRuleParams): Promise<PreviewRuleResult>;
}

/**
 * The validated parameters accepted by `list_rules`.
 */
export const ListRulesParamsSchema = z.object({
	url: z.string().min(1).optional(),
	includeDisabled: z.boolean().optional(),
});

/**
 * The validated parameters accepted by `get_rule` and `delete_rule`.
 */
export const RuleIdParamsSchema = z.object({
	id: z.string().min(1),
});

/**
 * The validated parameters accepted by `upsert_rule`.
 */
export const UpsertRuleParamsSchema = z.object({
	id: z.string().min(1).optional(),
	name: z.string(),
	urlPattern: z.string().min(1),
	patternType: PatternTypeSchema.optional(),
	css: z.string(),
	enabled: z.boolean().optional(),
	priority: z.number().optional(),
});

/**
 * The validated parameters accepted by `patch_rule_css`.
 */
export const PatchRuleCssParamsSchema = z.object({
	id: z.string().min(1),
	patches: z.array(
		z.object({
			search: z.string(),
			replacement: z.string(),
		}),
	),
});

/**
 * The validated parameters accepted by `toggle_rule`.
 */
export const ToggleRuleParamsSchema = z.object({
	id: z.string().min(1),
	enabled: z.boolean(),
});

/**
 * The validated parameters accepted by `revert_rule`.
 */
export const RevertRuleParamsSchema = z.object({
	id: z.string().min(1),
	version: z.number().int().positive().optional(),
});

const RuleListResultSchema = z.array(RuleSummarySchema);

/**
 * Return the leader application backed by the local rule service and broker.
 *
 * The browser delegate is the bridge's broker, which owns the extension
 * socket; a caller without a bridge gets structured
 * `extension_unavailable` failures instead of a missing method.
 */
export function createLeaderApplication(
	service: RuleService,
	browser: BrowserApplication = createUnavailableBrowserApplication(),
	preview: PreviewDelivery | undefined = undefined,
): RuleApplication {
	return {
		listRules: async (input) => service.listRules(input),
		getRule: async (input) => service.getRule(input.id),
		upsertRule: async (input) => service.upsertRule(input),
		patchRuleCss: async (input) => service.patchRuleCss(input),
		toggleRule: async (input) => service.toggleRule(input),
		deleteRule: async (input) => service.deleteRule(input),
		revertRule: async (input) => service.revertRule(input),
		previewRule: async (input) => {
			// Resolve against the authoritative store first so unknown and
			// tombstoned IDs report their rule failure even with no extension.
			const resolution = service.previewRule(input);
			if (preview === undefined || preview.size === 0) {
				throw new BrowserServiceError(
					BROWSER_BROKER_ERROR_CODES.extensionUnavailable,
					"No browser extension is connected to show the preview",
				);
			}
			preview.broadcastPreview(resolution.id, resolution.entry);
			return {
				id: resolution.id,
				baseVersion: resolution.baseVersion,
				cleared: resolution.entry === null,
			};
		},
		listTabs: async (input) => browser.listTabs(input),
		inspectDom: async (input) => browser.inspectDom(input),
		getComputedStyles: async (input) => browser.getComputedStyles(input),
		captureScreenshot: async (input) => browser.captureScreenshot(input),
	};
}

/**
 * Sends one validated envelope to the leader and resolves its response.
 *
 * Group 5 supplies the loopback HTTP transport; tests supply an in-process
 * dispatcher. Implementations may throw transport errors; the follower
 * application wraps them as `rpc_unavailable`.
 */
export type RpcSend = (request: RpcRequest) => Promise<unknown>;

/**
 * Create a `fetch`-based {@link RpcSend} for the leader's `/rpc` endpoint.
 *
 * The bridge (group 5) owns binding, election, and Origin policy; this helper
 * only posts a validated envelope and returns the decoded response. Any
 * transport failure, non-2xx status, or non-JSON body is thrown and surfaces
 * through the follower application as `rpc_unavailable`.
 */
export function createFetchRpcSend(
	endpoint: string,
	fetchImplementation: typeof fetch = fetch,
): RpcSend {
	return async (request) => {
		const response = await fetchImplementation(endpoint, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(request),
		});
		const body = await response.text();
		if (!response.ok) {
			throw new Error(`Leader RPC returned HTTP ${response.status}: ${body}`);
		}
		try {
			return JSON.parse(body) as unknown;
		} catch {
			throw new Error("Leader RPC response was not valid JSON");
		}
	};
}

/**
 * Build the follower application that forwards to the leader's `/rpc`.
 *
 * Every call builds the same validated envelope a leader would accept, then
 * validates the response before it reaches MCP. Leader errors become
 * {@link RuleServiceError} values with the original code and details.
 */
export function createFollowerApplication(send: RpcSend): RuleApplication {
	const call = async (
		operation: RpcOperation,
		params: Record<string, unknown>,
	): Promise<unknown> => {
		const request: RpcRequest = {
			protocolVersion: PROTOCOL_VERSION,
			operation,
			params,
		};
		RpcRequestSchema.parse(request);

		let rawResponse: unknown;
		try {
			rawResponse = await send(request);
		} catch (error) {
			throw new RuleServiceError(
				"rpc_unavailable",
				`Leader RPC failed: ${errorMessage(error)}`,
			);
		}

		const parsed = RpcResponseSchema.safeParse(rawResponse);
		if (!parsed.success) {
			throw new RuleServiceError(
				"protocol_error",
				`Leader returned an invalid RPC response: ${parsed.error.message}`,
			);
		}

		const response = parsed.data;
		if (!response.ok) {
			throw new RuleServiceError(
				// The leader defines the code namespace; forward it unchanged so
				// both roles report the same failure.
				response.error.code as RuleServiceErrorCode,
				response.error.message,
				response.error.details,
			);
		}
		return response.result;
	};

	const ruleResult = (value: unknown, id: string): StyleRule => {
		const parsed = StyleRuleSchema.safeParse(value);
		if (!parsed.success) {
			throw new RuleServiceError(
				"protocol_error",
				`Leader returned an invalid rule for ${JSON.stringify(id)}: ${parsed.error.message}`,
			);
		}
		return parsed.data;
	};

	const summariesResult = (value: unknown): RuleSummary[] => {
		const parsed = RuleListResultSchema.safeParse(value);
		if (!parsed.success) {
			throw new RuleServiceError(
				"protocol_error",
				`Leader returned invalid rule summaries: ${parsed.error.message}`,
			);
		}
		return parsed.data;
	};

	const previewResult = (value: unknown): PreviewRuleResult => {
		const parsed = PreviewRuleResultSchema.safeParse(value);
		if (!parsed.success) {
			throw new RuleServiceError(
				"protocol_error",
				`Leader returned an invalid preview result: ${parsed.error.message}`,
			);
		}
		return parsed.data;
	};

	/**
	 * Forward one browser operation and validate its operation-specific result.
	 *
	 * The leader owns the extension connection, so a follower never opens one;
	 * it only proves the payload matches the operation it requested.
	 */
	const browserResult = async (
		operation: BrowserOperation,
		params: Record<string, unknown>,
	): Promise<BrowserResult> => {
		const parsed = parseBrowserResult(operation, await call(operation, params));
		if (!parsed.ok) {
			throw new RuleServiceError(
				"protocol_error",
				`Leader returned an invalid ${operation} result: ${parsed.message}`,
			);
		}
		return parsed.result;
	};

	return {
		listRules: async (input) =>
			summariesResult(await call("list_rules", toParams(input))),
		getRule: async (input) =>
			ruleResult(await call("get_rule", toParams(input)), input.id),
		upsertRule: async (input) =>
			ruleResult(await call("upsert_rule", toParams(input)), input.id ?? ""),
		patchRuleCss: async (input) =>
			ruleResult(await call("patch_rule_css", toParams(input)), input.id),
		toggleRule: async (input) =>
			ruleResult(await call("toggle_rule", toParams(input)), input.id),
		deleteRule: async (input) =>
			ruleResult(await call("delete_rule", toParams(input)), input.id),
		revertRule: async (input) =>
			ruleResult(await call("revert_rule", toParams(input)), input.id),
		previewRule: async (input) =>
			previewResult(await call("preview_rule", toParams(input))),
		listTabs: async (input) =>
			(await browserResult("list_tabs", toParams(input))) as ListTabsResult,
		inspectDom: async (input) =>
			(await browserResult("inspect_dom", toParams(input))) as InspectDomResult,
		getComputedStyles: async (input) =>
			(await browserResult(
				"get_computed_styles",
				toParams(input),
			)) as GetComputedStylesResult,
		captureScreenshot: async (input) =>
			(await browserResult(
				"capture_screenshot",
				toParams(input),
			)) as CaptureScreenshotResult,
	};
}

/**
 * Apply one already-authenticated RPC envelope to an application.
 *
 * This is the shared server side of the leader `/rpc` endpoint: the bridge
 * only needs to read the bounded body, call this function, and serialize the
 * response. Malformed envelopes, invalid operation parameters, and service
 * failures all become structured {@link RpcResponse} values.
 */
export async function handleRpcRequest(
	application: RuleApplication,
	request: unknown,
): Promise<RpcResponse> {
	const parsed = RpcRequestSchema.safeParse(request);
	if (!parsed.success) {
		return errorResponse(
			"invalid_request",
			`Invalid RPC request: ${parsed.error.message}`,
		);
	}

	try {
		const result = await dispatchOperation(
			application,
			parsed.data.operation,
			parsed.data.params,
		);
		return { protocolVersion: PROTOCOL_VERSION, ok: true, result };
	} catch (error) {
		const failure = toCodedFailure(error);
		return errorResponse(failure.code, failure.message, failure.details);
	}
}

/**
 * A failure that already carries a stable wire code.
 *
 * Rule and browser failures share one namespace over `/rpc` and MCP, so the
 * mapper never rewrites an extension code such as `capture_timeout`.
 */
export interface CodedFailure {
	readonly code: string;
	readonly message: string;
	readonly details: unknown;
}

/**
 * Preserve rule and browser error codes; wrap anything else as internal.
 */
export function toCodedFailure(error: unknown): CodedFailure {
	if (
		error instanceof RuleServiceError ||
		error instanceof BrowserServiceError
	) {
		return error;
	}
	return new RuleServiceError("internal_error", errorMessage(error));
}

async function dispatchOperation(
	application: RuleApplication,
	operation: RpcOperation,
	params: Record<string, unknown>,
): Promise<unknown> {
	switch (operation) {
		case "list_rules":
			return application.listRules(
				parseParams(ListRulesParamsSchema, operation, params),
			);
		case "get_rule":
			return application.getRule(
				parseParams(RuleIdParamsSchema, operation, params),
			);
		case "upsert_rule":
			return application.upsertRule(
				parseParams(UpsertRuleParamsSchema, operation, params),
			);
		case "patch_rule_css":
			return application.patchRuleCss(
				parseParams(PatchRuleCssParamsSchema, operation, params),
			);
		case "toggle_rule":
			return application.toggleRule(
				parseParams(ToggleRuleParamsSchema, operation, params),
			);
		case "delete_rule":
			return application.deleteRule(
				parseParams(RuleIdParamsSchema, operation, params),
			);
		case "revert_rule":
			return application.revertRule(
				parseParams(RevertRuleParamsSchema, operation, params),
			);
		case "preview_rule":
			return application.previewRule(
				parseParams(PreviewRuleParamsSchema, operation, params),
			);
		case "list_tabs":
			return application.listTabs(
				parseParams(ListTabsParamsSchema, operation, params),
			);
		case "inspect_dom":
			return application.inspectDom(
				parseParams(InspectDomParamsSchema, operation, params),
			);
		case "get_computed_styles":
			return application.getComputedStyles(
				parseParams(GetComputedStylesParamsSchema, operation, params),
			);
		case "capture_screenshot":
			return application.captureScreenshot(
				parseParams(CaptureScreenshotParamsSchema, operation, params),
			);
	}
}

function parseParams<T>(
	schema: z.ZodType<T>,
	operation: string,
	params: Record<string, unknown>,
): T {
	const parsed = schema.safeParse(params);
	if (!parsed.success) {
		throw new RuleServiceError(
			"invalid_params",
			`Invalid parameters for ${operation}: ${parsed.error.message}`,
		);
	}
	return parsed.data;
}

function errorResponse(
	code: string,
	message: string,
	details?: unknown,
): RpcResponse {
	return {
		protocolVersion: PROTOCOL_VERSION,
		ok: false,
		error:
			details === undefined ? { code, message } : { code, message, details },
	};
}

/**
 * Omit undefined keys so the envelope only carries supplied parameters.
 */
function toParams(input: object): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(input).filter(([, value]) => value !== undefined),
	);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
