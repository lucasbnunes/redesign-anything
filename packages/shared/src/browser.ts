import { z } from "zod";

/**
 * Browser operations the leader may forward to a connected extension.
 *
 * Names match the MCP browser tools so `/rpc` forwarding stays one-to-one.
 */
export const BROWSER_OPERATIONS = [
	"list_tabs",
	"inspect_dom",
	"get_computed_styles",
	"capture_screenshot",
] as const;

export const BrowserOperationSchema = z.enum(BROWSER_OPERATIONS);

export type BrowserOperation = z.infer<typeof BrowserOperationSchema>;

/**
 * Maximum length of a selector accepted at a trust boundary.
 *
 * Selectors are also parsed in the page; this is only a transport bound so a
 * malformed request cannot grow without limit.
 */
export const MAX_SELECTOR_LENGTH = 1_000;

/**
 * Reject selectors containing ASCII control characters or NUL.
 *
 * Remaining syntax questions (unbalanced brackets, unknown pseudo-classes)
 * need a real CSS parser in the page, so they are reported as structured
 * content errors later.
 */
function hasControlCharacters(value: string): boolean {
	for (const character of value) {
		const codePoint = character.codePointAt(0) ?? 0;
		if (codePoint <= 0x1f || codePoint === 0x7f) {
			return true;
		}
	}
	return false;
}

/**
 * A non-empty CSS selector with surrounding whitespace removed.
 */
export const CssSelectorSchema = z
	.string()
	.trim()
	.min(1, { message: "Selector must not be empty" })
	.max(MAX_SELECTOR_LENGTH, {
		message: `Selector must not exceed ${MAX_SELECTOR_LENGTH} characters`,
	})
	.refine((value) => !hasControlCharacters(value), {
		message: "Selector must not contain control characters",
	});

/**
 * Maximum depth `inspect_dom` may serialize below its root.
 */
export const MAX_DOM_DEPTH = 12;

/**
 * Depth `inspect_dom` uses when the caller omits `maxDepth`.
 */
export const DEFAULT_MAX_DOM_DEPTH = 6;

/**
 * Maximum number of nodes in one `inspect_dom` tree.
 *
 * The tree must stay well below the 32 MiB WebSocket payload budget; the
 * serializer stops at this bound and sets `truncated`.
 */
export const MAX_DOM_NODES = 200;

/**
 * Maximum length of a text preview in a DOM node.
 */
export const MAX_TEXT_PREVIEW_LENGTH = 160;

/**
 * Maximum number of elements `get_computed_styles` returns.
 *
 * Matches are collected in document order and remaining matches are dropped.
 */
export const MAX_COMPUTED_STYLE_MATCHES = 10;

/**
 * Maximum number of computed-style properties in one request.
 */
export const MAX_COMPUTED_STYLE_PROPERTIES = 64;

/**
 * Properties `get_computed_styles` reads when the caller omits `properties`.
 *
 * Names are JavaScript `CSSStyleDeclaration` keys so the content script can
 * index the computed declaration directly.
 */
export const DEFAULT_COMPUTED_STYLE_PROPERTIES: readonly string[] = [
	"display",
	"position",
	"color",
	"backgroundColor",
	"fontFamily",
	"fontSize",
	"fontWeight",
	"lineHeight",
	"margin",
	"padding",
	"border",
	"borderRadius",
	"boxShadow",
	"opacity",
];

/**
 * A Chrome tab identifier.
 *
 * Chrome tab and window IDs are positive integers; `-1` (`TAB_ID_NONE`) is
 * never a valid inspection target.
 */
export const TabIdSchema = z.number().int().positive();

export type TabId = z.infer<typeof TabIdSchema>;

/**
 * A unique identifier correlating one browser request with its response.
 *
 * The broker generates the value; peers only echo it, so it is length-bounded
 * and restricted to characters that stay readable in logs.
 */
export const BrowserRequestIdSchema = z
	.string()
	.min(1)
	.max(128)
	.regex(/^[A-Za-z0-9._:-]+$/, {
		message:
			"Request ID may only contain letters, digits, dots, underscores, colons, and hyphens",
	});

/**
 * One discoverable browser tab.
 *
 * `url` and `title` are empty strings when Chrome exposes no metadata, and
 * `matchedRuleIds` is empty when no enabled rule matches the URL. A restricted
 * tab still appears here so the agent learns the tab exists.
 */
export const TabDescriptorSchema = z.object({
	tabId: TabIdSchema,
	windowId: z.number().int().positive(),
	url: z.string(),
	title: z.string(),
	active: z.boolean(),
	matchedRuleIds: z.array(z.string().min(1)),
});

export type TabDescriptor = z.infer<typeof TabDescriptorSchema>;

/**
 * Attribute names that are safe to expose in a DOM result.
 *
 * Event handlers, inline styles, inline documents, and raw SVG path data are
 * never returned; {@link DomNodeSchema} rejects them so a buggy serializer
 * cannot leak script-bearing markup.
 */
const UNSAFE_ATTRIBUTE_NAMES: ReadonlySet<string> = new Set([
	"style",
	"srcdoc",
	"d",
]);

const ATTRIBUTE_NAME_PATTERN = /^[a-z][a-z0-9:-]*$/;

function isSafeAttributeName(name: string): boolean {
	if (!ATTRIBUTE_NAME_PATTERN.test(name)) {
		return false;
	}
	if (name.startsWith("on")) {
		return false;
	}
	return !UNSAFE_ATTRIBUTE_NAMES.has(name);
}

/**
 * Structural, accessibility, and text information for one rendered element.
 *
 * Children are bounded by the serializer; the schema only bounds a single
 * text preview so oversized payloads fail validation instead of reaching an
 * agent.
 */
export interface DomNode {
	tag: string;
	id?: string | undefined;
	classes: string[];
	role?: string | undefined;
	attributes?: Record<string, string> | undefined;
	text?: string | undefined;
	children: DomNode[];
}

const TAG_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9:-]*$/;

const SafeAttributesSchema = z
	.record(z.string().min(1), z.string())
	.refine((attributes) => Object.keys(attributes).every(isSafeAttributeName), {
		message: "DOM attributes must be safe, non-event attributes",
	});

export const DomNodeSchema: z.ZodType<DomNode> = z.lazy(() =>
	z.object({
		tag: z.string().regex(TAG_NAME_PATTERN, {
			message: "DOM tag names must be markup identifiers",
		}),
		id: z.string().min(1).optional(),
		classes: z.array(z.string().min(1)),
		role: z.string().min(1).optional(),
		attributes: SafeAttributesSchema.optional(),
		text: z.string().max(MAX_TEXT_PREVIEW_LENGTH).optional(),
		children: z.array(DomNodeSchema),
	}),
);

/**
 * Count the nodes in a serialized tree, including the root node.
 */
export function countDomNodes(node: DomNode): number {
	let count = 1;
	for (const child of node.children) {
		count += countDomNodes(child);
	}
	return count;
}

/**
 * An element's rendered geometry in CSS pixels.
 */
export const BoundingRectSchema = z.object({
	width: z.number(),
	height: z.number(),
	top: z.number(),
	left: z.number(),
});

export type BoundingRect = z.infer<typeof BoundingRectSchema>;

/**
 * One matched element's computed styles, inline declarations, and geometry.
 *
 * Computed and inline declarations are keyed by the property names the caller
 * requested; inline values are the raw declarations present on the element.
 */
export const ComputedStyleEntrySchema = z.object({
	computedStyles: z.record(z.string(), z.string()),
	inlineStyles: z.record(z.string(), z.string()),
	rect: BoundingRectSchema,
});

export type ComputedStyleEntry = z.infer<typeof ComputedStyleEntrySchema>;

/**
 * A base64-encoded PNG image.
 *
 * The literal prefix is the base64 encoding of the eight-byte PNG signature,
 * so a JPEG or truncated payload fails validation at the transport boundary.
 */
export const PNG_BASE64_PREFIX = "iVBORw0KGgo";

const BASE64_PATTERN =
	/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export const PngBase64Schema = z
	.string()
	.min(PNG_BASE64_PREFIX.length)
	.regex(BASE64_PATTERN, { message: "Image data must be valid base64" })
	.startsWith(PNG_BASE64_PREFIX, {
		message: "Image data must be a base64-encoded PNG",
	});

/**
 * The image payload of a successful screenshot.
 */
export const ScreenshotResultSchema = z.object({
	data: PngBase64Schema,
	mimeType: z.literal("image/png"),
});

export type ScreenshotResult = z.infer<typeof ScreenshotResultSchema>;

/**
 * Parameters for `list_tabs`, which discovers tabs without a target.
 */
export const ListTabsParamsSchema = z.object({}).strict();

export type ListTabsParams = z.infer<typeof ListTabsParamsSchema>;

/**
 * Parameters for `inspect_dom`.
 *
 * `maxDepth` defaults to {@link DEFAULT_MAX_DOM_DEPTH} and is capped at
 * {@link MAX_DOM_DEPTH}; `includeAttributes` defaults to `false` so default
 * output stays token-efficient.
 */
export const InspectDomParamsSchema = z
	.object({
		tabId: TabIdSchema.optional(),
		selector: CssSelectorSchema.optional(),
		maxDepth: z
			.number()
			.int()
			.min(0)
			.max(MAX_DOM_DEPTH, {
				message: `maxDepth must not exceed ${MAX_DOM_DEPTH}`,
			})
			.default(DEFAULT_MAX_DOM_DEPTH),
		includeAttributes: z.boolean().default(false),
	})
	.strict();

export type InspectDomParams = z.infer<typeof InspectDomParamsSchema>;

/**
 * A computed-style property name accepted by `get_computed_styles`.
 *
 * Standard and vendor-prefixed names may be camelCase or kebab-case, and
 * custom properties use the `--name` form.
 */
const CssPropertyNameSchema = z
	.string()
	.min(1)
	.max(64)
	.regex(/^(?:--[A-Za-z0-9_-]+|-?[A-Za-z][A-Za-z0-9-]*)$/, {
		message: "Style properties must be CSS property names",
	});

/**
 * Parameters for `get_computed_styles`.
 *
 * `properties` defaults to {@link DEFAULT_COMPUTED_STYLE_PROPERTIES}; a
 * request may not repeat a property.
 */
export const GetComputedStylesParamsSchema = z
	.object({
		tabId: TabIdSchema.optional(),
		selector: CssSelectorSchema,
		properties: z
			.array(CssPropertyNameSchema)
			.min(1)
			.max(MAX_COMPUTED_STYLE_PROPERTIES, {
				message: `At most ${MAX_COMPUTED_STYLE_PROPERTIES} properties may be requested`,
			})
			.refine((properties) => new Set(properties).size === properties.length, {
				message: "Style properties must be unique",
			})
			.default([...DEFAULT_COMPUTED_STYLE_PROPERTIES]),
	})
	.strict();

export type GetComputedStylesParams = z.infer<
	typeof GetComputedStylesParamsSchema
>;

/**
 * Parameters for `capture_screenshot`.
 *
 * `disableRedesign` defaults to `false`, which keeps injected redesign
 * presentation in the image.
 */
export const CaptureScreenshotParamsSchema = z
	.object({
		tabId: TabIdSchema.optional(),
		disableRedesign: z.boolean().default(false),
	})
	.strict();

export type CaptureScreenshotParams = z.infer<
	typeof CaptureScreenshotParamsSchema
>;

/**
 * The successful result of `list_tabs`.
 */
export const ListTabsResultSchema = z.object({
	operation: z.literal("list_tabs"),
	tabs: z.array(TabDescriptorSchema),
});

export type ListTabsResult = z.infer<typeof ListTabsResultSchema>;

/**
 * The successful result of `inspect_dom`.
 *
 * `root` is `null` when the selector matched nothing. `truncated` reports
 * that depth or node bounds stopped serialization early.
 */
export const InspectDomResultSchema = z
	.object({
		operation: z.literal("inspect_dom"),
		root: DomNodeSchema.nullable(),
		truncated: z.boolean().default(false),
	})
	.refine(
		(result) =>
			result.root === null || countDomNodes(result.root) <= MAX_DOM_NODES,
		{ message: `DOM results must not exceed ${MAX_DOM_NODES} nodes` },
	);

export type InspectDomResult = z.infer<typeof InspectDomResultSchema>;

/**
 * The successful result of `get_computed_styles`.
 *
 * `matches` holds at most {@link MAX_COMPUTED_STYLE_MATCHES} entries in
 * document order; `truncated` reports that further matches were not read.
 */
export const GetComputedStylesResultSchema = z.object({
	operation: z.literal("get_computed_styles"),
	matches: z.array(ComputedStyleEntrySchema).max(MAX_COMPUTED_STYLE_MATCHES),
	truncated: z.boolean().default(false),
});

export type GetComputedStylesResult = z.infer<
	typeof GetComputedStylesResultSchema
>;

/**
 * The successful result of `capture_screenshot`.
 */
export const CaptureScreenshotResultSchema = ScreenshotResultSchema.extend({
	operation: z.literal("capture_screenshot"),
});

export type CaptureScreenshotResult = z.infer<
	typeof CaptureScreenshotResultSchema
>;

/**
 * The discriminated result contract for every browser operation.
 */
export const BrowserResultSchema = z.discriminatedUnion("operation", [
	ListTabsResultSchema,
	InspectDomResultSchema,
	GetComputedStylesResultSchema,
	CaptureScreenshotResultSchema,
]);

export type BrowserResult = z.infer<typeof BrowserResultSchema>;
