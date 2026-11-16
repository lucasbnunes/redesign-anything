/**
 * Extension-local user-control message contract.
 *
 * Content scripts and the Popup use these messages to read the background
 * connection state and to mutate the `rules` and `pausedOrigins` storage
 * keys. The contract is separate from the MCP WebSocket protocol: nothing
 * here travels over the bridge, and the shared package does not know it
 * exists.
 *
 * Every request is a discriminated union member with a bounded request ID,
 * a known operation, and strict parameters. Every response is a bounded
 * success or a bounded structured error.
 */
import { PatternTypeSchema, StyleRuleSchema } from "@redesign-anything/shared";
import { z } from "zod";
import { USER_CONTROL_ERROR_CODES } from "./errors";

export { USER_CONTROL_ERROR_CODES };

/** The message type the user-control senders send to the background. */
export const USER_CONTROL_MESSAGE_TYPE =
	"redesign-anything:user-control-request";

/** The message type the background sends back. */
export const USER_CONTROL_RESPONSE_TYPE =
	"redesign-anything:user-control-response";

/**
 * The longest error message a response may carry.
 *
 * The same bound the browser-operation bridge uses, so one contract governs
 * how much text a UI surface has to render.
 */
export const MAX_USER_CONTROL_MESSAGE_LENGTH = 500;

/** Operations the background accepts from a user-control sender. */
export const USER_CONTROL_OPERATIONS = [
	"connection_status",
	"reconnect",
	"set_origin_paused",
	"set_rule_enabled",
	"upsert_rule",
	"delete_rule",
	"revert_rule",
] as const;

export type UserControlOperation = (typeof USER_CONTROL_OPERATIONS)[number];

/** A bounded correlation ID chosen by the sender. */
export const UserControlRequestIdSchema = z.string().min(1).max(128);

/** A bounded stored-rule identifier. */
export const UserControlRuleIdSchema = z.string().min(1).max(512);

/**
 * Whether `value` is an exact HTTP(S) origin.
 *
 * The comparison is exact: `new URL(value).origin` drops default ports and
 * any path, query, or fragment, so only a canonical origin such as
 * `https://example.test` or `http://localhost:3000` is accepted. An
 * extension page, a `file:` URL, and a full URL all fail.
 */
export function isHttpOrigin(value: string): boolean {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return false;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		return false;
	}
	return url.origin === value;
}

/** A validated exact HTTP(S) origin. */
export const HttpOriginSchema = z
	.string()
	.max(2_048)
	.refine(isHttpOrigin, "The origin must be an exact HTTP(S) origin");

/** Parameters for operations that take no argument. */
export const EmptyParamsSchema = z.object({}).strict();

export type EmptyParams = z.infer<typeof EmptyParamsSchema>;

/** Parameters for `set_origin_paused`. */
export const SetOriginPausedParamsSchema = z
	.object({
		origin: HttpOriginSchema,
		paused: z.boolean(),
	})
	.strict();

export type SetOriginPausedParams = z.infer<typeof SetOriginPausedParamsSchema>;

/** Parameters for `set_rule_enabled`. */
export const SetRuleEnabledParamsSchema = z
	.object({
		ruleId: UserControlRuleIdSchema,
		enabled: z.boolean(),
	})
	.strict();

export type SetRuleEnabledParams = z.infer<typeof SetRuleEnabledParamsSchema>;

/**
 * Parameters for `upsert_rule`.
 *
 * The shape mirrors the server's `upsert_rule` tool parameters so one form can
 * target either replica. Omitted fields keep their stored value on update and
 * take the server defaults on create.
 */
export const UpsertRuleParamsSchema = z
	.object({
		id: UserControlRuleIdSchema.optional(),
		name: z.string(),
		urlPattern: z.string().min(1),
		patternType: PatternTypeSchema.optional(),
		css: z.string(),
		enabled: z.boolean().optional(),
		priority: z.number().optional(),
	})
	.strict();

export type UpsertRuleParams = z.infer<typeof UpsertRuleParamsSchema>;

/** Parameters for `delete_rule`. */
export const DeleteRuleParamsSchema = z
	.object({
		ruleId: UserControlRuleIdSchema,
	})
	.strict();

export type DeleteRuleParams = z.infer<typeof DeleteRuleParamsSchema>;

/** A positive stored rule version. */
export const UserControlRuleVersionSchema = z.number().int().positive();

/**
 * Parameters for `revert_rule`.
 *
 * An omitted `version` asks the leader to undo to the revision before the
 * active one. Reverting is connected-only, so the background validates the
 * shape here and forwards the decision to the leader.
 */
export const RevertRuleParamsSchema = z
	.object({
		ruleId: UserControlRuleIdSchema,
		version: UserControlRuleVersionSchema.optional(),
	})
	.strict();

export type RevertRuleParams = z.infer<typeof RevertRuleParamsSchema>;

const RequestBaseSchema = z.object({
	type: z.literal(USER_CONTROL_MESSAGE_TYPE),
	requestId: UserControlRequestIdSchema,
});

/** A connection-status query. */
export const ConnectionStatusRequestSchema = RequestBaseSchema.extend({
	operation: z.literal("connection_status"),
	params: EmptyParamsSchema,
}).strict();

/** An immediate reconnect request. */
export const ReconnectRequestSchema = RequestBaseSchema.extend({
	operation: z.literal("reconnect"),
	params: EmptyParamsSchema,
}).strict();

/** An origin pause or resume request. */
export const SetOriginPausedRequestSchema = RequestBaseSchema.extend({
	operation: z.literal("set_origin_paused"),
	params: SetOriginPausedParamsSchema,
}).strict();

/** A rule enablement request. */
export const SetRuleEnabledRequestSchema = RequestBaseSchema.extend({
	operation: z.literal("set_rule_enabled"),
	params: SetRuleEnabledParamsSchema,
}).strict();

/** A rule create or update request. */
export const UpsertRuleRequestSchema = RequestBaseSchema.extend({
	operation: z.literal("upsert_rule"),
	params: UpsertRuleParamsSchema,
}).strict();

/** A rule tombstone request. */
export const DeleteRuleRequestSchema = RequestBaseSchema.extend({
	operation: z.literal("delete_rule"),
	params: DeleteRuleParamsSchema,
}).strict();

/** A connected-only rule revert request. */
export const RevertRuleRequestSchema = RequestBaseSchema.extend({
	operation: z.literal("revert_rule"),
	params: RevertRuleParamsSchema,
}).strict();

/** Every valid user-control request. */
export const UserControlRequestSchema = z.discriminatedUnion("operation", [
	ConnectionStatusRequestSchema,
	ReconnectRequestSchema,
	SetOriginPausedRequestSchema,
	SetRuleEnabledRequestSchema,
	UpsertRuleRequestSchema,
	DeleteRuleRequestSchema,
	RevertRuleRequestSchema,
]);

export type UserControlRequest = z.infer<typeof UserControlRequestSchema>;

/** The result of a successful connection-status query. */
export const ConnectionStatusResultSchema = z
	.object({
		operation: z.literal("connection_status"),
		connected: z.boolean(),
	})
	.strict();

export type ConnectionStatusResult = z.infer<
	typeof ConnectionStatusResultSchema
>;

/** The result of an immediate reconnect request. */
export const ReconnectResultSchema = z
	.object({
		operation: z.literal("reconnect"),
		connected: z.boolean(),
	})
	.strict();

export type ReconnectResult = z.infer<typeof ReconnectResultSchema>;

/**
 * The result of an origin pause mutation.
 *
 * `changed` is `false` when storage already held the requested state; such a
 * no-op never writes the pause key.
 */
export const SetOriginPausedResultSchema = z
	.object({
		operation: z.literal("set_origin_paused"),
		origin: HttpOriginSchema,
		paused: z.boolean(),
		changed: z.boolean(),
	})
	.strict();

export type SetOriginPausedResult = z.infer<typeof SetOriginPausedResultSchema>;

/**
 * The result of a rule enablement mutation.
 *
 * `changed` is `false` when the rule already held the requested value; such a
 * no-op never writes the rules key.
 */
export const SetRuleEnabledResultSchema = z
	.object({
		operation: z.literal("set_rule_enabled"),
		ruleId: UserControlRuleIdSchema,
		enabled: z.boolean(),
		changed: z.boolean(),
	})
	.strict();

export type SetRuleEnabledResult = z.infer<typeof SetRuleEnabledResultSchema>;

/**
 * The result of a rule create or update.
 *
 * `rule` is the committed record exactly as stored, so the caller can adopt
 * the generated ID and the advanced version without re-reading storage.
 */
export const UpsertRuleResultSchema = z
	.object({
		operation: z.literal("upsert_rule"),
		rule: StyleRuleSchema,
	})
	.strict();

export type UpsertRuleResult = z.infer<typeof UpsertRuleResultSchema>;

/**
 * The result of a rule delete.
 *
 * `rule` is the committed tombstone, mirroring the server's `delete_rule`
 * result. A repeated delete returns the existing tombstone unchanged.
 */
export const DeleteRuleResultSchema = z
	.object({
		operation: z.literal("delete_rule"),
		rule: StyleRuleSchema,
	})
	.strict();

export type DeleteRuleResult = z.infer<typeof DeleteRuleResultSchema>;

/**
 * The result of a connected-only rule revert.
 *
 * The restored record arrives through the normal synchronization broadcast,
 * so the result only confirms that the leader accepted the request.
 */
export const RevertRuleResultSchema = z
	.object({
		operation: z.literal("revert_rule"),
		ruleId: UserControlRuleIdSchema,
	})
	.strict();

export type RevertRuleResult = z.infer<typeof RevertRuleResultSchema>;

/** Every valid successful result. */
export const UserControlResultSchema = z.discriminatedUnion("operation", [
	ConnectionStatusResultSchema,
	ReconnectResultSchema,
	SetOriginPausedResultSchema,
	SetRuleEnabledResultSchema,
	UpsertRuleResultSchema,
	DeleteRuleResultSchema,
	RevertRuleResultSchema,
]);

export type UserControlResult = z.infer<typeof UserControlResultSchema>;

/** The bounded error body of a failed response. */
export const UserControlErrorPayloadSchema = z
	.object({
		code: z.string().min(1).max(64),
		message: z.string().max(MAX_USER_CONTROL_MESSAGE_LENGTH),
	})
	.strict();

export type UserControlErrorPayload = z.infer<
	typeof UserControlErrorPayloadSchema
>;

/**
 * A bounded success or failure response.
 *
 * An empty `requestId` means the request ID itself was unrecoverable; the
 * sender can still read the error and must correlate its own request.
 */
export const UserControlResponseSchema = z.discriminatedUnion("ok", [
	z
		.object({
			type: z.literal(USER_CONTROL_RESPONSE_TYPE),
			requestId: z.string().max(128),
			ok: z.literal(true),
			result: UserControlResultSchema,
		})
		.strict(),
	z
		.object({
			type: z.literal(USER_CONTROL_RESPONSE_TYPE),
			requestId: z.string().max(128),
			ok: z.literal(false),
			error: UserControlErrorPayloadSchema,
		})
		.strict(),
]);

export type UserControlResponse = z.infer<typeof UserControlResponseSchema>;

/** The outcome of {@link parseUserControlRequest}. */
export type UserControlParseResult =
	| { ok: true; request: UserControlRequest }
	| { ok: false; error: UserControlErrorPayload };

const EnvelopeSchema = z
	.object({
		type: z.literal(USER_CONTROL_MESSAGE_TYPE),
		requestId: UserControlRequestIdSchema,
		operation: z.string().max(64),
		params: z.unknown(),
	})
	.strict();

function parseFailure(code: string, message: string): UserControlParseResult {
	return { ok: false, error: { code, message } };
}

/**
 * Validate one raw request and classify the failure.
 *
 * The envelope is checked before the operation so an unknown operation is
 * distinguishable from a malformed body, and each operation classifies its
 * own parameter failures. This is the single entry point the background and
 * focused tests use.
 */
export function parseUserControlRequest(raw: unknown): UserControlParseResult {
	const envelope = EnvelopeSchema.safeParse(raw);
	if (!envelope.success) {
		return parseFailure(
			USER_CONTROL_ERROR_CODES.invalidRequest,
			"The user-control request is not valid",
		);
	}

	const { requestId, operation, params } = envelope.data;

	switch (operation) {
		case "connection_status": {
			const parsed = EmptyParamsSchema.safeParse(params);
			if (!parsed.success) {
				return parseFailure(
					USER_CONTROL_ERROR_CODES.invalidRequest,
					"The connection_status parameters are not valid",
				);
			}
			return {
				ok: true,
				request: {
					type: USER_CONTROL_MESSAGE_TYPE,
					requestId,
					operation,
					params: parsed.data,
				},
			};
		}
		case "reconnect": {
			const parsed = EmptyParamsSchema.safeParse(params);
			if (!parsed.success) {
				return parseFailure(
					USER_CONTROL_ERROR_CODES.invalidRequest,
					"The reconnect parameters are not valid",
				);
			}
			return {
				ok: true,
				request: {
					type: USER_CONTROL_MESSAGE_TYPE,
					requestId,
					operation,
					params: parsed.data,
				},
			};
		}
		case "set_origin_paused": {
			const parsed = SetOriginPausedParamsSchema.safeParse(params);
			if (!parsed.success) {
				const field = parsed.error.issues[0]?.path[0];
				if (field === "origin") {
					return parseFailure(
						USER_CONTROL_ERROR_CODES.unsupportedOrigin,
						"The origin must be an exact HTTP(S) origin",
					);
				}
				return parseFailure(
					USER_CONTROL_ERROR_CODES.invalidRequest,
					"The set_origin_paused parameters are not valid",
				);
			}
			return {
				ok: true,
				request: {
					type: USER_CONTROL_MESSAGE_TYPE,
					requestId,
					operation,
					params: parsed.data,
				},
			};
		}
		case "set_rule_enabled": {
			const parsed = SetRuleEnabledParamsSchema.safeParse(params);
			if (!parsed.success) {
				const field = parsed.error.issues[0]?.path[0];
				if (field === "ruleId") {
					return parseFailure(
						USER_CONTROL_ERROR_CODES.invalidRuleId,
						"The rule ID is not valid",
					);
				}
				return parseFailure(
					USER_CONTROL_ERROR_CODES.invalidRequest,
					"The set_rule_enabled parameters are not valid",
				);
			}
			return {
				ok: true,
				request: {
					type: USER_CONTROL_MESSAGE_TYPE,
					requestId,
					operation,
					params: parsed.data,
				},
			};
		}
		case "upsert_rule": {
			const parsed = UpsertRuleParamsSchema.safeParse(params);
			if (!parsed.success) {
				const field = parsed.error.issues[0]?.path[0];
				if (field === "id") {
					return parseFailure(
						USER_CONTROL_ERROR_CODES.invalidRuleId,
						"The rule ID is not valid",
					);
				}
				return parseFailure(
					USER_CONTROL_ERROR_CODES.invalidRequest,
					"The upsert_rule parameters are not valid",
				);
			}
			return {
				ok: true,
				request: {
					type: USER_CONTROL_MESSAGE_TYPE,
					requestId,
					operation,
					params: parsed.data,
				},
			};
		}
		case "delete_rule": {
			const parsed = DeleteRuleParamsSchema.safeParse(params);
			if (!parsed.success) {
				const field = parsed.error.issues[0]?.path[0];
				if (field === "ruleId") {
					return parseFailure(
						USER_CONTROL_ERROR_CODES.invalidRuleId,
						"The rule ID is not valid",
					);
				}
				return parseFailure(
					USER_CONTROL_ERROR_CODES.invalidRequest,
					"The delete_rule parameters are not valid",
				);
			}
			return {
				ok: true,
				request: {
					type: USER_CONTROL_MESSAGE_TYPE,
					requestId,
					operation,
					params: parsed.data,
				},
			};
		}
		case "revert_rule": {
			const parsed = RevertRuleParamsSchema.safeParse(params);
			if (!parsed.success) {
				const field = parsed.error.issues[0]?.path[0];
				if (field === "ruleId") {
					return parseFailure(
						USER_CONTROL_ERROR_CODES.invalidRuleId,
						"The rule ID is not valid",
					);
				}
				return parseFailure(
					USER_CONTROL_ERROR_CODES.invalidRequest,
					"The revert_rule parameters are not valid",
				);
			}
			return {
				ok: true,
				request: {
					type: USER_CONTROL_MESSAGE_TYPE,
					requestId,
					operation,
					params: parsed.data,
				},
			};
		}
		default:
			return parseFailure(
				USER_CONTROL_ERROR_CODES.unsupportedOperation,
				"This user-control operation is not supported",
			);
	}
}

/**
 * Whether a raw message claims to be a user-control request.
 *
 * The background listener uses this to leave every other message type to the
 * existing listeners instead of answering on their behalf.
 */
export function isUserControlMessage(raw: unknown): boolean {
	return (
		typeof raw === "object" &&
		raw !== null &&
		!Array.isArray(raw) &&
		(raw as { type?: unknown }).type === USER_CONTROL_MESSAGE_TYPE
	);
}

/**
 * Recover a request ID from a payload that failed validation.
 *
 * Returns an empty string when the ID is unreadable, so the caller can still
 * answer with a bounded error instead of dropping the request silently.
 */
export function recoverUserControlRequestId(raw: unknown): string {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		return "";
	}
	const parsed = UserControlRequestIdSchema.safeParse(
		(raw as { requestId?: unknown }).requestId,
	);
	return parsed.success ? parsed.data : "";
}
