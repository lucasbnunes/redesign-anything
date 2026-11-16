/**
 * Background dispatch for extension-local user-control requests.
 *
 * Every request is validated before it can touch storage, every sender is
 * checked against the extension identity (and, for an origin mutation from a
 * content script, against its tab origin), and every reply is a bounded
 * success or a bounded structured error. A request whose ID cannot be
 * recovered still receives an error with an empty correlation ID rather than
 * no answer at all.
 */
import {
	type DeleteRuleResult,
	parseUserControlRequest,
	type RevertRuleParams,
	type RevertRuleResult,
	recoverUserControlRequestId,
	type SetOriginPausedResult,
	type SetRuleEnabledResult,
	type UpsertRuleParams,
	type UpsertRuleResult,
	USER_CONTROL_RESPONSE_TYPE,
	type UserControlRequest,
	type UserControlResponse,
	type UserControlResult,
	UserControlResultSchema,
} from "./contract";
import {
	USER_CONTROL_ERROR_CODES,
	userControlErrorCode,
	userControlErrorMessage,
} from "./errors";
import { readMessageSender, senderRejection } from "./sender";

/**
 * The background connection surface the bridge exposes.
 *
 * `reconnect` asks the existing socket owner for an immediate attempt and
 * reports the state that attempt starts from; it never opens a socket of its
 * own.
 */
export interface UserControlConnection {
	status(): boolean;
	reconnect(): boolean;
}

/** The mutation surface the dispatcher routes validated requests to. */
export interface UserControlMutationTarget {
	setOriginPaused(
		origin: string,
		paused: boolean,
	): Promise<SetOriginPausedResult>;
	setRuleEnabled(
		ruleId: string,
		enabled: boolean,
	): Promise<SetRuleEnabledResult>;
	upsertRule(params: UpsertRuleParams): Promise<UpsertRuleResult>;
	deleteRule(ruleId: string): Promise<DeleteRuleResult>;
	revertRule(params: RevertRuleParams): Promise<RevertRuleResult>;
}

/** Injectable dispatcher dependencies. */
export interface UserControlDispatcherOptions {
	control: UserControlMutationTarget;
	connection: UserControlConnection;
	/** The `chrome.runtime.id` that identifies this extension. */
	extensionId: string;
}

/** The runtime-facing user-control request handler. */
export interface UserControlRequestHandler {
	handle(raw: unknown, sender: unknown): Promise<UserControlResponse>;
}

function successResponse(
	requestId: string,
	result: UserControlResult,
): UserControlResponse {
	return {
		type: USER_CONTROL_RESPONSE_TYPE,
		requestId,
		ok: true,
		result,
	};
}

function errorResponse(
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

class UserControlDispatcher implements UserControlRequestHandler {
	readonly #control: UserControlMutationTarget;
	readonly #connection: UserControlConnection;
	readonly #extensionId: string;

	constructor(options: UserControlDispatcherOptions) {
		this.#control = options.control;
		this.#connection = options.connection;
		this.#extensionId = options.extensionId;
	}

	async handle(raw: unknown, sender: unknown): Promise<UserControlResponse> {
		const parsed = parseUserControlRequest(raw);
		if (!parsed.ok) {
			return errorResponse(
				recoverUserControlRequestId(raw),
				parsed.error.code,
				parsed.error.message,
			);
		}

		const request = parsed.request;
		const rejection = senderRejection(
			readMessageSender(sender),
			request,
			this.#extensionId,
		);
		if (rejection !== null) {
			return errorResponse(
				request.requestId,
				USER_CONTROL_ERROR_CODES.senderRejected,
				rejection,
			);
		}

		try {
			const result = await this.#execute(request);
			const validated = UserControlResultSchema.safeParse(result);
			if (
				!validated.success ||
				validated.data.operation !== request.operation
			) {
				return errorResponse(
					request.requestId,
					USER_CONTROL_ERROR_CODES.invalidResponse,
					"The user-control operation returned an invalid result",
				);
			}
			return successResponse(request.requestId, validated.data);
		} catch (error) {
			return errorResponse(
				request.requestId,
				userControlErrorCode(error),
				userControlErrorMessage(error),
			);
		}
	}

	async #execute(request: UserControlRequest): Promise<UserControlResult> {
		switch (request.operation) {
			case "connection_status":
				return {
					operation: "connection_status",
					connected: this.#connection.status(),
				};
			case "reconnect":
				return {
					operation: "reconnect",
					connected: this.#connection.reconnect(),
				};
			case "set_origin_paused":
				return this.#control.setOriginPaused(
					request.params.origin,
					request.params.paused,
				);
			case "set_rule_enabled":
				return this.#control.setRuleEnabled(
					request.params.ruleId,
					request.params.enabled,
				);
			case "upsert_rule":
				return this.#control.upsertRule(request.params);
			case "delete_rule":
				return this.#control.deleteRule(request.params.ruleId);
			case "revert_rule":
				return this.#control.revertRule(request.params);
		}
	}
}

/** Create the background user-control request dispatcher. */
export function createUserControlDispatcher(
	options: UserControlDispatcherOptions,
): UserControlRequestHandler {
	return new UserControlDispatcher(options);
}
