/**
 * Background dispatch for leader-to-extension browser requests.
 *
 * Every request is validated against the shared contract before it can touch
 * Chrome, is routed to exactly one resolved tab (except `list_tabs`), and is
 * answered with a validated success or a structured error. A request whose
 * ID cannot be recovered is returned as `null` so the socket layer can report
 * a protocol error instead of inventing a correlation.
 */
import {
	BrowserRequestIdSchema,
	type BrowserRequestMessage,
	BrowserRequestMessageSchema,
	type BrowserResponseMessage,
	BrowserResultSchema,
	type BrowserSuccessResponseMessage,
	PROTOCOL_VERSION,
	type RpcError,
} from "@redesign-anything/shared";
import {
	BROWSER_ERROR_CODES,
	BrowserOperationError,
	browserErrorCode,
	browserErrorMessage,
} from "./browser-errors";
import type { ContentClient } from "./content-client";
import { listTabs } from "./list-tabs";
import type { ScreenshotService } from "./screenshot-service";
import type { RulesStorageAdapter } from "./storage";
import type { BrowserTargetResolver } from "./target-resolver";
import type { BrowserTabsApiLike } from "./types";

/** The socket-facing browser request handler. */
export interface BrowserRequestHandler {
	/**
	 * Handle one raw message from the leader.
	 *
	 * @returns a validated response, or `null` when the request ID is not
	 *   recoverable and no correlated response can exist.
	 */
	handle(raw: unknown): Promise<BrowserResponseMessage | null>;
}

/** Injectable dispatcher dependencies. */
export interface BrowserDispatcherOptions {
	tabs: BrowserTabsApiLike;
	storage: RulesStorageAdapter;
	resolver: BrowserTargetResolver;
	content: ContentClient;
	screenshots: ScreenshotService;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Recover a request ID from a payload that failed validation.
 *
 * The ID itself is validated with the shared schema, so a malformed envelope
 * cannot smuggle an unreadable correlation value into a response.
 */
function recoverRequestId(raw: unknown): string | null {
	if (!isRecord(raw) || raw.type !== "browser-request") {
		return null;
	}
	const parsed = BrowserRequestIdSchema.safeParse(raw.requestId);
	return parsed.success ? parsed.data : null;
}

function errorResponse(
	requestId: string,
	error: RpcError,
): BrowserResponseMessage {
	return {
		protocolVersion: PROTOCOL_VERSION,
		type: "browser-response",
		requestId,
		ok: false,
		error,
	};
}

function successResponse(
	requestId: string,
	result: BrowserSuccessResponseMessage["result"],
): BrowserSuccessResponseMessage {
	return {
		protocolVersion: PROTOCOL_VERSION,
		type: "browser-response",
		requestId,
		ok: true,
		result,
	};
}

/**
 * Route one validated request to its implementation.
 */
class BrowserDispatcher implements BrowserRequestHandler {
	readonly #tabs: BrowserTabsApiLike;
	readonly #storage: RulesStorageAdapter;
	readonly #resolver: BrowserTargetResolver;
	readonly #content: ContentClient;
	readonly #screenshots: ScreenshotService;

	constructor(options: BrowserDispatcherOptions) {
		this.#tabs = options.tabs;
		this.#storage = options.storage;
		this.#resolver = options.resolver;
		this.#content = options.content;
		this.#screenshots = options.screenshots;
	}

	async handle(raw: unknown): Promise<BrowserResponseMessage | null> {
		const parsed = BrowserRequestMessageSchema.safeParse(raw);
		if (!parsed.success) {
			const requestId = recoverRequestId(raw);
			if (requestId === null) {
				return null;
			}
			const issue = parsed.error.issues[0];
			return errorResponse(requestId, {
				code: BROWSER_ERROR_CODES.invalidRequest,
				message: issue?.message ?? "The browser request is not valid",
			});
		}

		const request = parsed.data;
		try {
			const result = await this.#execute(request);
			const validated = BrowserResultSchema.safeParse(result);
			if (
				!validated.success ||
				validated.data.operation !== request.operation
			) {
				throw new BrowserOperationError(
					BROWSER_ERROR_CODES.invalidResponse,
					"The browser operation returned an invalid result",
				);
			}
			return successResponse(request.requestId, validated.data);
		} catch (error) {
			return errorResponse(request.requestId, {
				code: browserErrorCode(error),
				message: browserErrorMessage(error),
			});
		}
	}

	async #execute(request: BrowserRequestMessage): Promise<unknown> {
		switch (request.operation) {
			case "list_tabs":
				return listTabs({ tabs: this.#tabs, storage: this.#storage });
			case "inspect_dom": {
				const target = await this.#resolver.resolve(request.params.tabId);
				return this.#content.request(
					target.tabId,
					"inspect_dom",
					request.params,
				);
			}
			case "get_computed_styles": {
				const target = await this.#resolver.resolve(request.params.tabId);
				return this.#content.request(
					target.tabId,
					"get_computed_styles",
					request.params,
				);
			}
			case "capture_screenshot":
				return this.#screenshots.capture(request.params);
			default:
				throw new BrowserOperationError(
					BROWSER_ERROR_CODES.unsupportedOperation,
					"This browser operation is not supported",
				);
		}
	}
}

/** Create the background browser request dispatcher. */
export function createBrowserDispatcher(
	options: BrowserDispatcherOptions,
): BrowserRequestHandler {
	return new BrowserDispatcher(options);
}
