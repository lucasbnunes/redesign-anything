import type {
	BoundingRect,
	ComputedStyleEntry,
	DomNode,
} from "@redesign-anything/shared";
import {
	DEFAULT_COMPUTED_STYLE_PROPERTIES,
	DEFAULT_MAX_DOM_DEPTH,
	MAX_COMPUTED_STYLE_MATCHES,
	MAX_COMPUTED_STYLE_PROPERTIES,
	MAX_DOM_DEPTH,
	MAX_DOM_NODES,
	MAX_TEXT_PREVIEW_LENGTH,
} from "@redesign-anything/shared";

/**
 * Stable error codes the content listener maps to structured responses.
 *
 * The codes are part of the background-to-content protocol; tests and the
 * background error mapper depend on them.
 */
export const INSPECTOR_ERROR_CODES = {
	invalidSelector: "INVALID_SELECTOR",
	restrictedPage: "RESTRICTED_PAGE",
	requestTimeout: "REQUEST_TIMEOUT",
	captureTimeout: "CAPTURE_TIMEOUT",
	captureInProgress: "CAPTURE_IN_PROGRESS",
	invalidMessage: "INVALID_MESSAGE",
	unsupportedOperation: "UNSUPPORTED_OPERATION",
	internalError: "INTERNAL_ERROR",
} as const;

export type InspectorErrorCode =
	(typeof INSPECTOR_ERROR_CODES)[keyof typeof INSPECTOR_ERROR_CODES];

/**
 * A content-side inspection failure that carries a machine-readable code.
 *
 * Messages are bounded so a thrown browser exception cannot leak an
 * unbounded stack trace into a response.
 */
export class InspectorError extends Error {
	readonly code: InspectorErrorCode;

	constructor(code: InspectorErrorCode, message: string) {
		super(message.slice(0, 500));
		this.name = "InspectorError";
		this.code = code;
	}
}

/**
 * Subtrees that are never serialized.
 *
 * Stylesheet and script source is not page structure, and the remaining tags
 * carry no rendered content. A selector that resolves to one of these tags
 * produces `null` instead of a source dump.
 */
const PRUNED_TAGS: ReadonlySet<string> = new Set([
	"script",
	"style",
	"template",
	"noscript",
	"link",
	"meta",
	"title",
	"base",
]);

/**
 * Attribute names that are always returned because they are needed to target
 * a landmark or accessible element.
 *
 * Accessibility names are structural information, not optional page data, so
 * they survive even when `includeAttributes` is false.
 */
const ALWAYS_INCLUDED_ATTRIBUTES: ReadonlySet<string> = new Set([
	"role",
	"alt",
	"for",
	"tabindex",
	"contenteditable",
	"draggable",
	"lang",
	"dir",
]);

const SAFE_ATTRIBUTE_NAME = /^[a-z][a-z0-9:-]*$/;

const UNSAFE_ATTRIBUTE_NAMES: ReadonlySet<string> = new Set([
	"style",
	"srcdoc",
	"d",
	"onload",
	"onerror",
]);

/**
 * Attribute values that can execute script or load an inline document.
 *
 * The shared schema validates attribute names only, so the serializer is the
 * last boundary that can drop a `javascript:` URL or an inline HTML payload.
 */
const UNSAFE_ATTRIBUTE_VALUE = /^(?:javascript|vbscript|data:text\/html)/i;

/**
 * Implicit landmark roles for common structural elements.
 *
 * Only tags with an unconditional role are listed; role-less containers keep
 * `role` unset so the agent sees the real markup.
 */
const IMPLICIT_LANDMARK_ROLES: Readonly<Record<string, string>> = {
	header: "banner",
	nav: "navigation",
	main: "main",
	aside: "complementary",
	footer: "contentinfo",
	search: "search",
};

/** The computed-style reader used by the serializer. */
export type ComputedStyleReader = (element: Element) => CSSStyleDeclaration;

/** The bounding-rectangle reader used by the style inspector. */
export type ElementMeasurer = (element: Element) => BoundingRect;

/** Options for {@link serializeDomTree}. */
export interface DomSerializationOptions {
	/** The document to read; defaults to the global document. */
	document?: Document;
	/** CSS selector that scopes output to its first match. */
	selector?: string;
	/** Depth below the root; defaults to 6 and is capped at 12. */
	maxDepth?: number;
	/** Add safe non-event attributes that are not always included. */
	includeAttributes?: boolean;
	/** Computed-style reader, injectable for tests or exotic hosts. */
	getComputedStyle?: ComputedStyleReader;
}

/** Options for {@link readComputedStyles}. */
export interface ComputedStyleReadOptions {
	/** The document to read; defaults to the global document. */
	document?: Document;
	/** Required CSS selector; matches are read in document order. */
	selector: string;
	/** Properties to read; defaults to the shared default property list. */
	properties?: readonly string[];
	/** Computed-style reader, injectable for tests or exotic hosts. */
	getComputedStyle?: ComputedStyleReader;
	/** Geometry reader, injectable for tests. */
	measure?: ElementMeasurer;
}

/** The result of {@link serializeDomTree}. */
export interface DomSerializationResult {
	root: DomNode | null;
	truncated: boolean;
}

/** The result of {@link readComputedStyles}. */
export interface ComputedStyleReadResult {
	matches: ComputedStyleEntry[];
	truncated: boolean;
}

function currentDocument(): Document {
	const document = globalThis.document;
	if (document === undefined) {
		throw new InspectorError(
			INSPECTOR_ERROR_CODES.restrictedPage,
			"The page has no document to inspect",
		);
	}
	return document;
}

function defaultComputedStyleReader(element: Element): CSSStyleDeclaration {
	const view = element.ownerDocument?.defaultView;
	if (view === null || view === undefined) {
		throw new InspectorError(
			INSPECTOR_ERROR_CODES.restrictedPage,
			"The page has no style resolver",
		);
	}
	return view.getComputedStyle(element);
}

/**
 * Normalize text to a single line so a preview cannot smuggle markup or
 * unbounded whitespace into the result.
 */
function collapseWhitespace(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

function previewText(value: string): string {
	return collapseWhitespace(value).slice(0, MAX_TEXT_PREVIEW_LENGTH);
}

/**
 * Convert a camelCase CSS property name to its declaration key.
 *
 * Custom properties and already-kebab-case names pass through unchanged.
 */
export function toCssPropertyKey(property: string): string {
	if (property.startsWith("--") || property.includes("-")) {
		return property;
	}
	return property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

/**
 * Read one declaration through both the standard and camelCase accessors.
 *
 * Browser engines and the test DOM differ in which shorthand accessors they
 * expose, so a missing declaration name falls back to the object property.
 */
function readDeclaration(
	declaration: CSSStyleDeclaration,
	property: string,
): string {
	const direct = declaration.getPropertyValue(property);
	if (direct !== "") {
		return direct;
	}

	const keyed = declaration.getPropertyValue(toCssPropertyKey(property));
	if (keyed !== "") {
		return keyed;
	}

	const value = (declaration as unknown as Record<string, unknown>)[property];
	return typeof value === "string" ? value : "";
}

function isSafeAttributeName(name: string): boolean {
	if (!SAFE_ATTRIBUTE_NAME.test(name) || name.startsWith("on")) {
		return false;
	}
	return !UNSAFE_ATTRIBUTE_NAMES.has(name);
}

function isSafeAttributeValue(value: string): boolean {
	return !UNSAFE_ATTRIBUTE_VALUE.test(value.trim());
}

function isAlwaysIncludedAttribute(name: string): boolean {
	return name.startsWith("aria-") || ALWAYS_INCLUDED_ATTRIBUTES.has(name);
}

function isPrunedTag(element: Element): boolean {
	return PRUNED_TAGS.has(element.localName.toLowerCase());
}

function isHiddenElement(
	element: Element,
	getComputedStyle: ComputedStyleReader,
): boolean {
	if (element.hasAttribute("hidden")) {
		return true;
	}

	if (element.localName.toLowerCase() === "input") {
		const type = (element.getAttribute("type") ?? "").toLowerCase();
		if (type === "hidden") {
			return true;
		}
	}

	try {
		const style = getComputedStyle(element);
		const display = style.getPropertyValue("display");
		if (display === "none") {
			return true;
		}
		const visibility = style.getPropertyValue("visibility");
		return visibility === "hidden" || visibility === "collapse";
	} catch {
		// A style resolver that cannot answer keeps the element visible rather
		// than hiding real page content.
		return false;
	}
}

/**
 * A root that is itself hidden, or hidden because an ancestor is not
 * rendered, describes no visible content, so the scope returns no tree.
 */
function isHiddenSubtree(
	element: Element,
	getComputedStyle: ComputedStyleReader,
): boolean {
	for (
		let current: Element | null = element;
		current !== null;
		current = current.parentElement
	) {
		if (isHiddenElement(current, getComputedStyle)) {
			return true;
		}
	}
	return false;
}

function directText(element: Element): string {
	let text = "";
	for (const child of Array.from(element.childNodes)) {
		if (child.nodeType === 3) {
			text += child.textContent ?? "";
		}
	}
	return previewText(text);
}

function elementRole(element: Element): string | undefined {
	const explicit = element.getAttribute("role")?.trim();
	if (explicit !== undefined && explicit !== "") {
		return explicit;
	}
	return IMPLICIT_LANDMARK_ROLES[element.localName.toLowerCase()];
}

function elementClasses(element: Element): string[] {
	return Array.from(element.classList).filter((name) => name !== "");
}

function elementAttributes(
	element: Element,
	includeAttributes: boolean,
): Record<string, string> | undefined {
	const attributes: Record<string, string> = {};

	for (const attribute of Array.from(element.attributes)) {
		const name = attribute.name.toLowerCase();
		if (!isSafeAttributeName(name)) {
			continue;
		}
		if (!includeAttributes && !isAlwaysIncludedAttribute(name)) {
			continue;
		}
		if (!isSafeAttributeValue(attribute.value)) {
			continue;
		}

		attributes[name] =
			name === "alt"
				? previewText(attribute.value)
				: attribute.value.slice(0, MAX_TEXT_PREVIEW_LENGTH);
	}

	return Object.keys(attributes).length === 0 ? undefined : attributes;
}

function hasSerializableChild(
	element: Element,
	getComputedStyle: ComputedStyleReader,
): boolean {
	for (const child of Array.from(element.children)) {
		if (isPrunedTag(child)) {
			continue;
		}
		if (isHiddenElement(child, getComputedStyle)) {
			continue;
		}
		return true;
	}
	return false;
}

/**
 * Query the first selector match without letting a browser syntax error leak
 * as an unstructured exception.
 */
function selectRoot(document: Document, selector: string): Element | null {
	try {
		return document.querySelector(selector);
	} catch {
		throw new InspectorError(
			INSPECTOR_ERROR_CODES.invalidSelector,
			"The selector is not valid CSS",
		);
	}
}

/**
 * Serialize a page region as plain JSON.
 *
 * Behavior:
 *
 * - The root is the first match of `selector`, or `document.body` (then
 *   `document.documentElement`) when the selector is omitted.
 * - Script, style, template, and other source-only subtrees are pruned.
 * - Elements that are not rendered are pruned with their descendants.
 * - `maxDepth` defaults to {@link DEFAULT_MAX_DOM_DEPTH} and is capped at
 *   {@link MAX_DOM_DEPTH}; `truncated` reports depth or node truncation.
 * - Output stops at {@link MAX_DOM_NODES} nodes in pre-order.
 * - Text is a single-line preview of at most
 *   {@link MAX_TEXT_PREVIEW_LENGTH} characters.
 * - Inline `style`, inline documents, event handlers, and raw SVG path data
 *   are never returned; `includeAttributes` adds the remaining safe
 *   attributes.
 */
export function serializeDomTree(
	options: DomSerializationOptions = {},
): DomSerializationResult {
	const document = options.document ?? currentDocument();
	const getComputedStyle =
		options.getComputedStyle ?? defaultComputedStyleReader;
	const includeAttributes = options.includeAttributes ?? false;
	const maxDepth = Math.min(
		MAX_DOM_DEPTH,
		Math.max(0, Math.trunc(options.maxDepth ?? DEFAULT_MAX_DOM_DEPTH)),
	);

	let root: Element | null;
	if (options.selector === undefined) {
		root = document.body ?? document.documentElement;
	} else {
		root = selectRoot(document, options.selector);
	}

	if (root === null) {
		if (options.selector === undefined) {
			throw new InspectorError(
				INSPECTOR_ERROR_CODES.restrictedPage,
				"The page has no document root to inspect",
			);
		}
		return { root: null, truncated: false };
	}

	if (isPrunedTag(root) || isHiddenSubtree(root, getComputedStyle)) {
		return { root: null, truncated: false };
	}

	let remaining = MAX_DOM_NODES;
	let truncated = false;

	const serialize = (element: Element, depth: number): DomNode | null => {
		if (remaining <= 0) {
			truncated = true;
			return null;
		}
		remaining -= 1;

		const id = element.id;
		const role = elementRole(element);
		const attributes = elementAttributes(element, includeAttributes);

		const node: DomNode = {
			tag: element.localName,
			classes: elementClasses(element),
			children: [],
		};
		if (id !== "") {
			node.id = id;
		}
		if (role !== undefined) {
			node.role = role;
		}
		if (attributes !== undefined) {
			node.attributes = attributes;
		}

		const text = directText(element);
		if (text !== "") {
			node.text = text;
		}

		if (depth >= maxDepth) {
			if (hasSerializableChild(element, getComputedStyle)) {
				truncated = true;
			}
			return node;
		}

		for (const child of Array.from(element.children)) {
			if (remaining <= 0) {
				truncated = true;
				break;
			}
			if (isPrunedTag(child)) {
				continue;
			}
			if (isHiddenElement(child, getComputedStyle)) {
				continue;
			}

			const childNode = serialize(child, depth + 1);
			if (childNode !== null) {
				node.children.push(childNode);
			}
		}

		return node;
	};

	const serialized = serialize(root, 0);
	return { root: serialized, truncated };
}

function defaultMeasurer(element: Element): BoundingRect {
	const rect = element.getBoundingClientRect();
	return {
		width: Number(rect.width),
		height: Number(rect.height),
		top: Number(rect.top),
		left: Number(rect.left),
	};
}

/**
 * Read computed styles, inline declarations, and geometry for the first
 * {@link MAX_COMPUTED_STYLE_MATCHES} matches of `selector`.
 *
 * Matches are collected in document order and later matches are never read.
 * A syntactically invalid selector raises {@link InspectorError} with
 * `INVALID_SELECTOR`; a valid selector with no matches returns an empty list
 * and `truncated: false`.
 */
export function readComputedStyles(
	options: ComputedStyleReadOptions,
): ComputedStyleReadResult {
	const document = options.document ?? currentDocument();
	const getComputedStyle =
		options.getComputedStyle ?? defaultComputedStyleReader;
	const measure = options.measure ?? defaultMeasurer;

	const requested = options.properties ?? DEFAULT_COMPUTED_STYLE_PROPERTIES;
	const properties = requested.slice(0, MAX_COMPUTED_STYLE_PROPERTIES);
	let all: Element[];
	try {
		all = Array.from(document.querySelectorAll(options.selector));
	} catch {
		throw new InspectorError(
			INSPECTOR_ERROR_CODES.invalidSelector,
			"The selector is not valid CSS",
		);
	}

	const selected = all.slice(0, MAX_COMPUTED_STYLE_MATCHES);
	const matches: ComputedStyleEntry[] = [];

	for (const element of selected) {
		const computed = getComputedStyle(element);
		const computedStyles: Record<string, string> = {};
		const inlineStyles: Record<string, string> = {};

		for (const property of properties) {
			computedStyles[property] = readDeclaration(computed, property);

			const inline = readDeclaration((element as HTMLElement).style, property);
			if (inline !== "") {
				inlineStyles[property] = inline;
			}
		}

		matches.push({
			computedStyles,
			inlineStyles,
			rect: measure(element),
		});
	}

	return { matches, truncated: all.length > MAX_COMPUTED_STYLE_MATCHES };
}
