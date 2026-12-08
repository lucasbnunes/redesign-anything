import type {
	GetComputedStylesResult,
	InspectDomResult,
} from "@redesign-anything/shared";
import {
	GetComputedStylesParamsSchema,
	InspectDomParamsSchema,
} from "@redesign-anything/shared";
import { z } from "zod";
import type {
	CaptureSuppressionToken,
	StyleInjector,
	WidgetCaptureHooks,
} from "./injector";
import {
	type ComputedStyleReadOptions,
	type ComputedStyleReadResult,
	type DomSerializationOptions,
	type DomSerializationResult,
	INSPECTOR_ERROR_CODES,
	InspectorError,
	type InspectorErrorCode,
	readComputedStyles,
	serializeDomTree,
} from "./inspector";

/** The message type the background sends to a content script. */
export const CONTENT_MESSAGE_TYPE = "redesign-anything:content-request";

/** The message type a content script sends back. */
export const CONTENT_RESPONSE_TYPE = "redesign-anything:content-response";

/**
 * The upper bound on any content request, including read failures.
 *
 * The background also applies its own deadline; this one guarantees that a
 * hung content handler still answers with a bounded error.
 */
export const CONTENT_REQUEST_TIMEOUT_MS = 10_000;

/**
 * The upper bound on the double-animation-frame barrier.
 *
 * It is shorter than the request bound so a stuck compositor fails the
 * request explicitly instead of waiting for the general deadline.
 */
export const CONTENT_CAPTURE_TIMEOUT_MS = 3_000;

/** Operations a content script accepts. */
export const CONTENT_OPERATIONS = [
	"inspect_dom",
	"get_computed_styles",
	"capture_prepare",
	"capture_restore",
] as const;

export type ContentOperation = (typeof CONTENT_OPERATIONS)[number];

/** A request routed to one content script. */
export interface ContentRequestMessage {
	type: typeof CONTENT_MESSAGE_TYPE;
	requestId: string;
	operation: ContentOperation;
	params: unknown;
}

/** The error body of a failed content response. */
export interface ContentErrorPayload {
	code: string;
	message: string;
}

/** A bounded success or failure response. */
export type ContentResponseMessage =
	| {
			type: typeof CONTENT_RESPONSE_TYPE;
			requestId: string;
			ok: true;
			result: unknown;
	  }
	| {
			type: typeof CONTENT_RESPONSE_TYPE;
			requestId: string;
			ok: false;
			error: ContentErrorPayload;
	  };

/** Parameters for `capture_prepare`. */
export const CapturePrepareParamsSchema = z
	.object({
		disableRedesign: z.boolean().default(false),
	})
	.strict();

export type CapturePrepareParams = z.infer<typeof CapturePrepareParamsSchema>;

/**
 * Parameters for `capture_restore`.
 *
 * `prepareRequestId` names the acknowledged `capture_prepare` call, so a late
 * restore from an earlier job can never release a newer capture.
 */
export const CaptureRestoreParamsSchema = z
	.object({
		prepareRequestId: z.string().min(1).max(128),
	})
	.strict();

export type CaptureRestoreParams = z.infer<typeof CaptureRestoreParamsSchema>;

/** The result of `capture_prepare`. */
export interface CapturePrepareResult {
	prepared: true;
	/** Whether redesign presentation is suppressed for this capture. */
	suppressed: boolean;
}

/** The result of `capture_restore`. */
export interface CaptureRestoreResult {
	/** `false` when the request named a capture that is no longer active. */
	restored: boolean;
}

const ContentRequestSchema = z
	.object({
		type: z.literal(CONTENT_MESSAGE_TYPE),
		requestId: z.string().min(1).max(128),
		operation: z.enum(CONTENT_OPERATIONS),
		params: z.unknown(),
	})
	.strict();

/** The listener shape of `chrome.runtime.onMessage`. */
export type ContentRuntimeListener = (
	message: unknown,
	sender: unknown,
	sendResponse: (response: unknown) => void,
) => boolean | undefined;

/** The minimal `chrome.runtime` surface the listener needs. */
export interface ChromeRuntimeLike {
	onMessage?: {
		addListener(listener: ContentRuntimeListener): void;
		removeListener?(listener: ContentRuntimeListener): void;
	};
}

/** Injectable timer functions for bounded waits. */
export interface ContentTimers {
	setTimeout(callback: () => void, delay: number): unknown;
	clearTimeout(handle: unknown): void;
}

/** A frame scheduler matching `requestAnimationFrame`. */
export type FrameScheduler = (callback: (time: number) => void) => number;

/** The running content message listener. */
export interface ContentMessageListenerHandle {
	dispose(): void;
}

/** Injectable dependencies for {@link startContentMessageListener}. */
export interface ContentMessageListenerOptions {
	injector: StyleInjector;
	widgetHooks: WidgetCaptureHooks;
	runtime: ChromeRuntimeLike;
	document?: Document;
	requestAnimationFrame?: FrameScheduler;
	timers?: ContentTimers;
	serializeDom?: (options: DomSerializationOptions) => DomSerializationResult;
	readStyles?: (options: ComputedStyleReadOptions) => ComputedStyleReadResult;
	requestTimeoutMs?: number;
	captureTimeoutMs?: number;
}

const defaultTimers: ContentTimers = {
	setTimeout(callback, delay) {
		return globalThis.setTimeout(callback, delay);
	},
	clearTimeout(handle) {
		globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
	},
};

function errorResponse(
	requestId: string,
	code: string,
	message: string,
): ContentResponseMessage {
	return {
		type: CONTENT_RESPONSE_TYPE,
		requestId,
		ok: false,
		error: { code, message: message.slice(0, 500) },
	};
}

/**
 * Convert any thrown value into a bounded structured error.
 *
 * Only {@link InspectorError} messages pass through; everything else becomes a
 * generic internal error so a host exception cannot leak stack details.
 */
function toErrorResponse(
	requestId: string,
	error: unknown,
): ContentResponseMessage {
	if (error instanceof InspectorError) {
		return errorResponse(requestId, error.code, error.message);
	}
	return errorResponse(
		requestId,
		INSPECTOR_ERROR_CODES.internalError,
		"The page could not complete the browser request",
	);
}

/**
 * Race a promise against a timer, cleaning up the timer either way.
 */
function withDeadline<T>(
	promise: Promise<T>,
	timeoutMs: number,
	timers: ContentTimers,
	code: InspectorErrorCode,
	message: string | (() => string),
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		let settled = false;
		const handle = timers.setTimeout(() => {
			if (settled) {
				return;
			}
			settled = true;
			// A provider runs at the deadline so a failure message can report
			// facts only observable then, such as visibility and focus.
			reject(
				new InspectorError(
					code,
					typeof message === "function" ? message() : message,
				),
			);
		}, timeoutMs);

		promise.then(
			(value) => {
				if (settled) {
					return;
				}
				settled = true;
				timers.clearTimeout(handle);
				resolve(value);
			},
			(error: unknown) => {
				if (settled) {
					return;
				}
				settled = true;
				timers.clearTimeout(handle);
				reject(error);
			},
		);
	});
}

/**
 * Wait for one animation frame.
 *
 * The scheduler is injectable so tests can prove the two callbacks are
 * requested sequentially instead of in parallel.
 */
function nextFrame(scheduler: FrameScheduler): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		try {
			scheduler(() => resolve());
		} catch {
			reject(
				new InspectorError(
					INSPECTOR_ERROR_CODES.captureTimeout,
					"The page cannot schedule animation frames",
				),
			);
		}
	});
}

function defaultFrameScheduler(callback: (time: number) => void): number {
	const scheduler = globalThis.requestAnimationFrame;
	if (typeof scheduler !== "function") {
		throw new InspectorError(
			INSPECTOR_ERROR_CODES.captureTimeout,
			"The page cannot schedule animation frames",
		);
	}
	return scheduler.call(globalThis, callback);
}

/**
 * Describe a paint-barrier timeout with the facts observable at the deadline.
 *
 * The agent uses the frame count and visibility/focus state to decide whether
 * a retry is worth it, and the restoration guarantee tells it that retrying
 * cannot inherit temporary capture state.
 */
function captureTimeoutMessage(
	framesCompleted: number,
	document: Document,
): string {
	const visibility =
		typeof document.visibilityState === "string"
			? document.visibilityState
			: "unknown";
	const focused =
		typeof document.hasFocus === "function" ? document.hasFocus() : false;
	return `The page did not finish two animation frames in time; ${framesCompleted} of 2 frames completed. Page visibility: ${visibility}; page focused: ${focused ? "yes" : "no"}. The temporary capture state was restored and a retry is safe.`;
}

function isInspectable(document: Document): boolean {
	return document.documentElement !== null && document.defaultView !== null;
}

interface ActiveCapture {
	prepareRequestId: string;
	token: CaptureSuppressionToken | undefined;
}

/**
 * Start the lightweight content message listener.
 *
 * The listener has no React dependency and handles four operations:
 *
 * - `inspect_dom` serializes a selector-scoped DOM tree.
 * - `get_computed_styles` reads computed, inline, and geometry data.
 * - `capture_prepare` hides the widget, optionally suppresses redesign
 *   presentation, waits for two sequential animation frames, and only then
 *   acknowledges.
 * - `capture_restore` releases the state owned by that specific prepare.
 *
 * Every request is bounded by {@link CONTENT_REQUEST_TIMEOUT_MS}; the frame
 * barrier uses {@link CONTENT_CAPTURE_TIMEOUT_MS}. Failures are structured and
 * bounded, and a failed preparation always restores what it changed.
 */
export function startContentMessageListener(
	options: ContentMessageListenerOptions,
): ContentMessageListenerHandle {
	const document = options.document ?? globalThis.document;
	const timers = options.timers ?? defaultTimers;
	const requestTimeoutMs =
		options.requestTimeoutMs ?? CONTENT_REQUEST_TIMEOUT_MS;
	const captureTimeoutMs =
		options.captureTimeoutMs ?? CONTENT_CAPTURE_TIMEOUT_MS;
	const scheduler = options.requestAnimationFrame ?? defaultFrameScheduler;
	const serializeDom = options.serializeDom ?? serializeDomTree;
	const readStyles = options.readStyles ?? readComputedStyles;

	let activeCapture: ActiveCapture | null = null;

	const releaseCapture = (capture: ActiveCapture): void => {
		if (capture.token !== undefined) {
			options.injector.releaseCaptureSuppression(capture.token);
		}
		options.widgetHooks.setVisible(true);
	};

	const prepareCapture = async (
		params: CapturePrepareParams,
		requestId: string,
	): Promise<CapturePrepareResult> => {
		if (activeCapture !== null) {
			throw new InspectorError(
				INSPECTOR_ERROR_CODES.captureInProgress,
				"A capture is already prepared in this page",
			);
		}

		const token = params.disableRedesign
			? options.injector.beginCaptureSuppression()
			: undefined;
		const capture: ActiveCapture = { prepareRequestId: requestId, token };

		options.widgetHooks.setVisible(false);

		let framesCompleted = 0;
		try {
			await withDeadline(
				(async () => {
					await nextFrame(scheduler);
					framesCompleted = 1;
					await nextFrame(scheduler);
					framesCompleted = 2;
				})(),
				captureTimeoutMs,
				timers,
				INSPECTOR_ERROR_CODES.captureTimeout,
				() => captureTimeoutMessage(framesCompleted, document),
			);
		} catch (error) {
			releaseCapture(capture);
			throw error;
		}

		activeCapture = capture;
		return { prepared: true, suppressed: token !== undefined };
	};

	const restoreCapture = (
		params: CaptureRestoreParams,
	): CaptureRestoreResult => {
		const capture = activeCapture;
		if (
			capture === null ||
			capture.prepareRequestId !== params.prepareRequestId
		) {
			return { restored: false };
		}

		activeCapture = null;
		releaseCapture(capture);
		return { restored: true };
	};

	const dispatch = async (
		request: z.infer<typeof ContentRequestSchema>,
	): Promise<unknown> => {
		switch (request.operation) {
			case "inspect_dom": {
				const params = InspectDomParamsSchema.safeParse(request.params);
				if (!params.success) {
					throw new InspectorError(
						INSPECTOR_ERROR_CODES.invalidMessage,
						"The inspect_dom parameters are not valid",
					);
				}
				if (!isInspectable(document)) {
					throw new InspectorError(
						INSPECTOR_ERROR_CODES.restrictedPage,
						"This page cannot be inspected",
					);
				}

				const serializationOptions: DomSerializationOptions = {
					document,
					maxDepth: params.data.maxDepth,
					includeAttributes: params.data.includeAttributes,
				};
				if (params.data.selector !== undefined) {
					serializationOptions.selector = params.data.selector;
				}

				const result = serializeDom(serializationOptions);
				const inspected: InspectDomResult = {
					operation: "inspect_dom",
					root: result.root,
					truncated: result.truncated,
				};
				return inspected;
			}
			case "get_computed_styles": {
				const params = GetComputedStylesParamsSchema.safeParse(request.params);
				if (!params.success) {
					throw new InspectorError(
						INSPECTOR_ERROR_CODES.invalidMessage,
						"The get_computed_styles parameters are not valid",
					);
				}
				if (!isInspectable(document)) {
					throw new InspectorError(
						INSPECTOR_ERROR_CODES.restrictedPage,
						"This page cannot be inspected",
					);
				}

				const result = readStyles({
					document,
					selector: params.data.selector,
					properties: params.data.properties,
				});
				const styles: GetComputedStylesResult = {
					operation: "get_computed_styles",
					matches: result.matches,
					truncated: result.truncated,
				};
				return styles;
			}
			case "capture_prepare": {
				const params = CapturePrepareParamsSchema.safeParse(request.params);
				if (!params.success) {
					throw new InspectorError(
						INSPECTOR_ERROR_CODES.invalidMessage,
						"The capture_prepare parameters are not valid",
					);
				}
				return prepareCapture(params.data, request.requestId);
			}
			case "capture_restore": {
				const params = CaptureRestoreParamsSchema.safeParse(request.params);
				if (!params.success) {
					throw new InspectorError(
						INSPECTOR_ERROR_CODES.invalidMessage,
						"The capture_restore parameters are not valid",
					);
				}
				return restoreCapture(params.data);
			}
			default:
				throw new InspectorError(
					INSPECTOR_ERROR_CODES.unsupportedOperation,
					"This content operation is not supported",
				);
		}
	};

	const respond = async (
		rawMessage: unknown,
	): Promise<ContentResponseMessage> => {
		const parsed = ContentRequestSchema.safeParse(rawMessage);
		if (!parsed.success) {
			return errorResponse(
				"",
				INSPECTOR_ERROR_CODES.invalidMessage,
				"The content request is not valid",
			);
		}

		const requestId = parsed.data.requestId;
		try {
			const result = await withDeadline(
				dispatch(parsed.data),
				requestTimeoutMs,
				timers,
				INSPECTOR_ERROR_CODES.requestTimeout,
				"The page did not answer in time",
			);
			return {
				type: CONTENT_RESPONSE_TYPE,
				requestId,
				ok: true,
				result,
			};
		} catch (error) {
			return toErrorResponse(requestId, error);
		}
	};

	const listener: ContentRuntimeListener = (message, _sender, sendResponse) => {
		void respond(message).then(sendResponse);
		return true;
	};

	options.runtime.onMessage?.addListener(listener);

	return {
		dispose(): void {
			options.runtime.onMessage?.removeListener?.(listener);
			if (activeCapture !== null) {
				const capture = activeCapture;
				activeCapture = null;
				releaseCapture(capture);
			}
		},
	};
}
