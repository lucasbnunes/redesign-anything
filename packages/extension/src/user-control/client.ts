/**
 * Typed client for the extension-local user-control bridge.
 *
 * Content scripts and the Popup only send messages; the background registers
 * the listener. This client builds validated requests, correlates the reply,
 * and converts a transport failure or an unusable reply into the same bounded
 * error shape every other failure uses, so callers always receive a
 * {@link UserControlResponse}.
 */
import {
	type RevertRuleParams,
	type UpsertRuleParams,
	USER_CONTROL_ERROR_CODES,
	USER_CONTROL_MESSAGE_TYPE,
	USER_CONTROL_RESPONSE_TYPE,
	type UserControlRequest,
	type UserControlResponse,
	UserControlResponseSchema,
} from "./contract";

/** The `chrome.runtime.sendMessage` surface behind an adapter. */
export interface UserControlTransport {
	sendMessage(message: unknown): Promise<unknown>;
}

/** Injectable client dependencies. */
export interface UserControlClientOptions {
	transport: UserControlTransport;
	/** Override the request ID source in tests. */
	createRequestId?: () => string;
}

/** The bridge used by the floating toggle and the Popup. */
export interface UserControlClient {
	/** Send a caller-built request and validate the reply. */
	request(request: UserControlRequest): Promise<UserControlResponse>;
	/** Query whether the background socket is connected. */
	connectionStatus(): Promise<UserControlResponse>;
	/** Ask the background for an immediate connection attempt. */
	reconnect(): Promise<UserControlResponse>;
	/** Add or remove one exact origin in `pausedOrigins`. */
	setOriginPaused(
		origin: string,
		paused: boolean,
	): Promise<UserControlResponse>;
	/** Set one stored rule's `enabled` value. */
	setRuleEnabled(
		ruleId: string,
		enabled: boolean,
	): Promise<UserControlResponse>;
	/** Create a rule, or update the one with the matching ID. */
	upsertRule(params: UpsertRuleParams): Promise<UserControlResponse>;
	/** Tombstone one stored rule and keep its record for synchronization. */
	deleteRule(ruleId: string): Promise<UserControlResponse>;
	/** Revert one rule through the connected leader; connected-only. */
	revertRule(params: RevertRuleParams): Promise<UserControlResponse>;
}

let fallbackSequence = 0;

/**
 * Create a bounded correlation ID.
 *
 * `crypto.randomUUID` needs a secure context, which an HTTP page content
 * script does not always have, so the fallback only has to be unique within
 * the extension session.
 */
function defaultRequestId(): string {
	const crypto = globalThis.crypto;
	if (typeof crypto?.randomUUID === "function") {
		return crypto.randomUUID();
	}
	fallbackSequence += 1;
	return `uc-${Date.now().toString(36)}-${fallbackSequence}-${Math.random()
		.toString(36)
		.slice(2, 10)}`;
}

class BridgeClient implements UserControlClient {
	readonly #transport: UserControlTransport;
	readonly #createRequestId: () => string;

	constructor(options: UserControlClientOptions) {
		this.#transport = options.transport;
		this.#createRequestId = options.createRequestId ?? defaultRequestId;
	}

	async request(request: UserControlRequest): Promise<UserControlResponse> {
		let raw: unknown;
		try {
			raw = await this.#transport.sendMessage(request);
		} catch (error) {
			return this.#failure(
				request.requestId,
				USER_CONTROL_ERROR_CODES.bridgeUnavailable,
				`The background could not be reached: ${String(error)}`,
			);
		}

		const parsed = UserControlResponseSchema.safeParse(raw);
		if (!parsed.success || parsed.data.requestId !== request.requestId) {
			return this.#failure(
				request.requestId,
				USER_CONTROL_ERROR_CODES.invalidResponse,
				"The background returned an unusable user-control response",
			);
		}

		return parsed.data;
	}

	connectionStatus(): Promise<UserControlResponse> {
		return this.request({
			type: USER_CONTROL_MESSAGE_TYPE,
			requestId: this.#createRequestId(),
			operation: "connection_status",
			params: {},
		});
	}

	reconnect(): Promise<UserControlResponse> {
		return this.request({
			type: USER_CONTROL_MESSAGE_TYPE,
			requestId: this.#createRequestId(),
			operation: "reconnect",
			params: {},
		});
	}

	setOriginPaused(
		origin: string,
		paused: boolean,
	): Promise<UserControlResponse> {
		return this.request({
			type: USER_CONTROL_MESSAGE_TYPE,
			requestId: this.#createRequestId(),
			operation: "set_origin_paused",
			params: { origin, paused },
		});
	}

	setRuleEnabled(
		ruleId: string,
		enabled: boolean,
	): Promise<UserControlResponse> {
		return this.request({
			type: USER_CONTROL_MESSAGE_TYPE,
			requestId: this.#createRequestId(),
			operation: "set_rule_enabled",
			params: { ruleId, enabled },
		});
	}

	upsertRule(params: UpsertRuleParams): Promise<UserControlResponse> {
		return this.request({
			type: USER_CONTROL_MESSAGE_TYPE,
			requestId: this.#createRequestId(),
			operation: "upsert_rule",
			params,
		});
	}

	deleteRule(ruleId: string): Promise<UserControlResponse> {
		return this.request({
			type: USER_CONTROL_MESSAGE_TYPE,
			requestId: this.#createRequestId(),
			operation: "delete_rule",
			params: { ruleId },
		});
	}

	revertRule(params: RevertRuleParams): Promise<UserControlResponse> {
		return this.request({
			type: USER_CONTROL_MESSAGE_TYPE,
			requestId: this.#createRequestId(),
			operation: "revert_rule",
			params,
		});
	}

	#failure(
		requestId: string,
		code: string,
		message: string,
	): UserControlResponse {
		return {
			type: USER_CONTROL_RESPONSE_TYPE,
			requestId,
			ok: false,
			error: { code, message: message.slice(0, 500) },
		};
	}
}

/** Create the user-control bridge client. */
export function createUserControlClient(
	options: UserControlClientOptions,
): UserControlClient {
	return new BridgeClient(options);
}
