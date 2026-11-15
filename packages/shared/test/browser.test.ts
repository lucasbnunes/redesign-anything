import {
	BoundingRectSchema,
	BrowserRequestIdSchema,
	BrowserResultSchema,
	CaptureScreenshotParamsSchema,
	CaptureScreenshotResultSchema,
	ComputedStyleEntrySchema,
	countDomNodes,
	DEFAULT_COMPUTED_STYLE_PROPERTIES,
	DEFAULT_MAX_DOM_DEPTH,
	DomNodeSchema,
	GetComputedStylesParamsSchema,
	GetComputedStylesResultSchema,
	InspectDomParamsSchema,
	InspectDomResultSchema,
	ListTabsParamsSchema,
	MAX_COMPUTED_STYLE_MATCHES,
	MAX_COMPUTED_STYLE_PROPERTIES,
	MAX_DOM_DEPTH,
	MAX_DOM_NODES,
	MAX_SELECTOR_LENGTH,
	MAX_TEXT_PREVIEW_LENGTH,
	PngBase64Schema,
	ScreenshotResultSchema,
	TabDescriptorSchema,
	TabIdSchema,
} from "@redesign-anything/shared";
import { describe, expect, it } from "vitest";

/** The base64 encoding of a 1x1 PNG, used as the success fixture. */
const PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** A complete, valid tab descriptor used as the base for malformed variants. */
function validTab(): Record<string, unknown> {
	return {
		tabId: 7,
		windowId: 2,
		url: "https://example.com/",
		title: "Example",
		active: true,
		matchedRuleIds: ["rule-1"],
	};
}

/** A complete, valid computed-style entry used as a fixture. */
function validStyleEntry(): Record<string, unknown> {
	return {
		computedStyles: { display: "block", color: "rgb(0, 0, 0)" },
		inlineStyles: { color: "red" },
		rect: { width: 320, height: 48.5, top: 10, left: 20 },
	};
}

/** A complete, valid DOM node with one child used as a fixture. */
function validNode(): Record<string, unknown> {
	return {
		tag: "main",
		id: "app",
		classes: ["root"],
		role: "main",
		attributes: { "aria-label": "Application", "data-testid": "app" },
		text: "Hello",
		children: [
			{
				tag: "h1",
				classes: [],
				children: [],
				text: "Title",
			},
		],
	};
}

describe("BrowserRequestIdSchema", () => {
	it("accepts UUIDs and prefixed identifiers", () => {
		for (const requestId of [
			"3f5c0f4e-2f0a-4c3e-9c2f-9f0e2b6d1a77",
			"req:1",
			"list_tabs.42",
		]) {
			expect(BrowserRequestIdSchema.safeParse(requestId).success).toBe(true);
		}
	});

	it.each([
		["empty", ""],
		["whitespace", " "],
		["embedded whitespace", "req 1"],
		["forbidden punctuation", "req/1"],
		["too long", "a".repeat(129)],
	])("rejects the %s request ID", (_label, requestId) => {
		expect(BrowserRequestIdSchema.safeParse(requestId).success).toBe(false);
	});
});

describe("TabIdSchema", () => {
	it("accepts positive integers", () => {
		expect(TabIdSchema.safeParse(1).success).toBe(true);
		expect(TabIdSchema.safeParse(9_001).success).toBe(true);
	});

	it.each([0, -1, 1.5, "7", null])("rejects the tab ID %s", (tabId) => {
		expect(TabIdSchema.safeParse(tabId).success).toBe(false);
	});
});

describe("TabDescriptorSchema", () => {
	it("accepts a complete descriptor", () => {
		const result = TabDescriptorSchema.safeParse(validTab());

		expect(result.success).toBe(true);
		if (!result.success) {
			return;
		}
		expect(result.data.tabId).toBe(7);
		expect(result.data.matchedRuleIds).toEqual(["rule-1"]);
	});

	it("accepts unavailable URL and title metadata with no matching rules", () => {
		expect(
			TabDescriptorSchema.safeParse({
				...validTab(),
				url: "",
				title: "",
				matchedRuleIds: [],
			}).success,
		).toBe(true);
	});

	it.each(["tabId", "windowId", "url", "title", "active", "matchedRuleIds"])(
		"rejects a descriptor missing %s",
		(field) => {
			const tab = validTab();
			delete tab[field];
			expect(TabDescriptorSchema.safeParse(tab).success).toBe(false);
		},
	);

	it("rejects an empty matched rule ID", () => {
		expect(
			TabDescriptorSchema.safeParse({
				...validTab(),
				matchedRuleIds: [""],
			}).success,
		).toBe(false);
	});
});

describe("ListTabsParamsSchema", () => {
	it("accepts an empty parameter object", () => {
		expect(ListTabsParamsSchema.safeParse({}).success).toBe(true);
	});

	it("rejects non-object parameters", () => {
		expect(ListTabsParamsSchema.safeParse("tabs").success).toBe(false);
	});
});

describe("InspectDomParamsSchema", () => {
	it("applies the documented defaults", () => {
		const result = InspectDomParamsSchema.safeParse({});

		expect(result.success).toBe(true);
		if (!result.success) {
			return;
		}
		expect(result.data.maxDepth).toBe(DEFAULT_MAX_DOM_DEPTH);
		expect(result.data.includeAttributes).toBe(false);
		expect(result.data.selector).toBeUndefined();
		expect(result.data.tabId).toBeUndefined();
	});

	it("accepts every option", () => {
		const result = InspectDomParamsSchema.safeParse({
			tabId: 4,
			selector: "  #app > .card  ",
			maxDepth: MAX_DOM_DEPTH,
			includeAttributes: true,
		});

		expect(result.success).toBe(true);
		if (!result.success) {
			return;
		}
		expect(result.data.selector).toBe("#app > .card");
		expect(result.data.maxDepth).toBe(MAX_DOM_DEPTH);
	});

	it("accepts a zero depth", () => {
		expect(InspectDomParamsSchema.safeParse({ maxDepth: 0 }).success).toBe(
			true,
		);
	});

	it.each([
		["above the cap", MAX_DOM_DEPTH + 1],
		["negative", -1],
		["fractional", 2.5],
		["non-numeric", "6"],
	])("rejects a maxDepth %s", (_label, maxDepth) => {
		expect(InspectDomParamsSchema.safeParse({ maxDepth }).success).toBe(false);
	});

	it.each([
		["empty", ""],
		["whitespace only", "   "],
		["a control character", "div\u0000"],
		["over the length limit", "a".repeat(MAX_SELECTOR_LENGTH + 1)],
	])("rejects a selector that is %s", (_label, selector) => {
		expect(InspectDomParamsSchema.safeParse({ selector }).success).toBe(false);
	});

	it("rejects a non-boolean includeAttributes", () => {
		expect(
			InspectDomParamsSchema.safeParse({ includeAttributes: "yes" }).success,
		).toBe(false);
	});

	it("rejects an invalid tab ID", () => {
		expect(InspectDomParamsSchema.safeParse({ tabId: 0 }).success).toBe(false);
	});
});

describe("GetComputedStylesParamsSchema", () => {
	it("applies the documented default property list", () => {
		const result = GetComputedStylesParamsSchema.safeParse({
			selector: ".card",
		});

		expect(result.success).toBe(true);
		if (!result.success) {
			return;
		}
		expect(result.data.properties).toEqual([
			...DEFAULT_COMPUTED_STYLE_PROPERTIES,
		]);
		expect(result.data.properties).toHaveLength(14);
		expect(result.data.properties).toContain("backgroundColor");
	});

	it("requires a selector", () => {
		expect(GetComputedStylesParamsSchema.safeParse({}).success).toBe(false);
	});

	it.each([
		["camelCase", "backgroundColor"],
		["kebab-case", "background-color"],
		["vendor-prefixed", "-webkit-transform"],
		["custom", "--brand-color"],
	])("accepts the %s property %s", (_label, property) => {
		expect(
			GetComputedStylesParamsSchema.safeParse({
				selector: "body",
				properties: [property],
			}).success,
		).toBe(true);
	});

	it.each([
		["empty list", []],
		["empty name", [""]],
		["whitespace name", ["color "]],
		["declaration", ["color: red"]],
		["leading digit", ["1color"]],
		["duplicate names", ["color", "color"]],
		[
			"too many names",
			Array.from(
				{ length: MAX_COMPUTED_STYLE_PROPERTIES + 1 },
				(_, index) => `property-${index}`,
			),
		],
	])("rejects a properties list with %s", (_label, properties) => {
		expect(
			GetComputedStylesParamsSchema.safeParse({
				selector: "body",
				properties,
			}).success,
		).toBe(false);
	});

	it(`accepts ${MAX_COMPUTED_STYLE_PROPERTIES} unique properties`, () => {
		const properties = Array.from(
			{ length: MAX_COMPUTED_STYLE_PROPERTIES },
			(_, index) => `property-${index}`,
		);
		expect(
			GetComputedStylesParamsSchema.safeParse({ selector: "body", properties })
				.success,
		).toBe(true);
	});

	it("rejects an invalid selector", () => {
		expect(
			GetComputedStylesParamsSchema.safeParse({ selector: "  " }).success,
		).toBe(false);
	});
});

describe("CaptureScreenshotParamsSchema", () => {
	it("defaults disableRedesign to false", () => {
		const result = CaptureScreenshotParamsSchema.safeParse({});

		expect(result.success).toBe(true);
		if (!result.success) {
			return;
		}
		expect(result.data.disableRedesign).toBe(false);
		expect(result.data.tabId).toBeUndefined();
	});

	it("accepts an explicit target and redesign option", () => {
		const result = CaptureScreenshotParamsSchema.safeParse({
			tabId: 12,
			disableRedesign: true,
		});

		expect(result.success).toBe(true);
		if (!result.success) {
			return;
		}
		expect(result.data).toEqual({ tabId: 12, disableRedesign: true });
	});

	it.each([
		["a negative tab ID", { tabId: -3 }],
		["a fractional tab ID", { tabId: 1.5 }],
		["a non-boolean disableRedesign", { disableRedesign: "true" }],
	])("rejects %s", (_label, params) => {
		expect(CaptureScreenshotParamsSchema.safeParse(params).success).toBe(false);
	});
});

describe("DomNodeSchema", () => {
	it("accepts a nested node and preserves typed values", () => {
		const result = DomNodeSchema.safeParse(validNode());

		expect(result.success).toBe(true);
		if (!result.success) {
			return;
		}
		expect(result.data.tag).toBe("main");
		expect(result.data.children[0]?.tag).toBe("h1");
		expect(countDomNodes(result.data)).toBe(2);
	});

	it("accepts an empty class list and no optional fields", () => {
		expect(
			DomNodeSchema.safeParse({ tag: "div", classes: [], children: [] })
				.success,
		).toBe(true);
	});

	it.each(["onclick", "style", "srcdoc", "d", "OnLoad", "data value"])(
		"rejects the unsafe attribute %s",
		(attribute) => {
			expect(
				DomNodeSchema.safeParse({
					tag: "div",
					classes: [],
					children: [],
					attributes: { [attribute]: "x" },
				}).success,
			).toBe(false);
		},
	);

	it("accepts landmark and ARIA attributes", () => {
		expect(
			DomNodeSchema.safeParse({
				tag: "nav",
				classes: ["primary"],
				children: [],
				attributes: { "aria-label": "Main", "aria-expanded": "false" },
			}).success,
		).toBe(true);
	});

	it(`accepts a ${MAX_TEXT_PREVIEW_LENGTH}-character text preview`, () => {
		expect(
			DomNodeSchema.safeParse({
				tag: "p",
				classes: [],
				children: [],
				text: "a".repeat(MAX_TEXT_PREVIEW_LENGTH),
			}).success,
		).toBe(true);
	});

	it(`rejects a text preview longer than ${MAX_TEXT_PREVIEW_LENGTH} characters`, () => {
		expect(
			DomNodeSchema.safeParse({
				tag: "p",
				classes: [],
				children: [],
				text: "a".repeat(MAX_TEXT_PREVIEW_LENGTH + 1),
			}).success,
		).toBe(false);
	});

	it.each([
		["an empty tag", { tag: "" }],
		["a tag with whitespace", { tag: "my tag" }],
		["a missing tag", { tag: undefined }],
		["an empty class", { classes: [""] }],
		["an empty role", { role: "" }],
		["an empty ID", { id: "" }],
	])("rejects %s", (_label, override) => {
		const node = { tag: "div", classes: [], children: [], ...override };
		expect(DomNodeSchema.safeParse(node).success).toBe(false);
	});
});

describe("InspectDomResultSchema", () => {
	function flatTree(childCount: number): Record<string, unknown> {
		return {
			operation: "inspect_dom",
			root: {
				tag: "ul",
				classes: [],
				children: Array.from({ length: childCount }, () => ({
					tag: "li",
					classes: [],
					children: [],
				})),
			},
		};
	}

	it("accepts a bounded tree and defaults truncated to false", () => {
		const result = InspectDomResultSchema.safeParse({
			operation: "inspect_dom",
			root: validNode(),
		});

		expect(result.success).toBe(true);
		if (!result.success) {
			return;
		}
		expect(result.data.truncated).toBe(false);
		expect(result.data.root?.tag).toBe("main");
	});

	it("accepts a null root for a selector with no matches", () => {
		expect(
			InspectDomResultSchema.safeParse({
				operation: "inspect_dom",
				root: null,
			}).success,
		).toBe(true);
	});

	it(`accepts exactly ${MAX_DOM_NODES} nodes`, () => {
		expect(
			InspectDomResultSchema.safeParse(flatTree(MAX_DOM_NODES - 1)).success,
		).toBe(true);
	});

	it(`rejects ${MAX_DOM_NODES + 1} nodes`, () => {
		expect(
			InspectDomResultSchema.safeParse(flatTree(MAX_DOM_NODES)).success,
		).toBe(false);
	});

	it("rejects a result tagged with another operation", () => {
		expect(
			InspectDomResultSchema.safeParse({
				...flatTree(0),
				operation: "list_tabs",
			}).success,
		).toBe(false);
	});
});

describe("ComputedStyleEntrySchema", () => {
	it("accepts computed styles, inline declarations, and geometry", () => {
		const result = ComputedStyleEntrySchema.safeParse(validStyleEntry());

		expect(result.success).toBe(true);
		if (!result.success) {
			return;
		}
		expect(result.data.rect).toEqual({
			width: 320,
			height: 48.5,
			top: 10,
			left: 20,
		});
	});

	it("accepts empty declaration maps", () => {
		expect(
			ComputedStyleEntrySchema.safeParse({
				computedStyles: {},
				inlineStyles: {},
				rect: { width: 0, height: 0, top: 0, left: 0 },
			}).success,
		).toBe(true);
	});

	it.each([
		["missing width", { width: undefined }],
		["non-numeric left", { left: "0px" }],
		["infinite height", { height: Number.POSITIVE_INFINITY }],
		["NaN top", { top: Number.NaN }],
	])("rejects a bounding rect with %s", (_label, override) => {
		expect(
			BoundingRectSchema.safeParse({
				width: 10,
				height: 10,
				top: 0,
				left: 0,
				...override,
			}).success,
		).toBe(false);
	});

	it("rejects non-string declaration values", () => {
		expect(
			ComputedStyleEntrySchema.safeParse({
				...validStyleEntry(),
				computedStyles: { opacity: 1 },
			}).success,
		).toBe(false);
	});
});

describe("GetComputedStylesResultSchema", () => {
	it("accepts an empty match list", () => {
		const result = GetComputedStylesResultSchema.safeParse({
			operation: "get_computed_styles",
			matches: [],
		});

		expect(result.success).toBe(true);
		if (!result.success) {
			return;
		}
		expect(result.data.matches).toEqual([]);
		expect(result.data.truncated).toBe(false);
	});

	it(`accepts ${MAX_COMPUTED_STYLE_MATCHES} matches`, () => {
		expect(
			GetComputedStylesResultSchema.safeParse({
				operation: "get_computed_styles",
				matches: Array.from(
					{ length: MAX_COMPUTED_STYLE_MATCHES },
					validStyleEntry,
				),
			}).success,
		).toBe(true);
	});

	it(`rejects ${MAX_COMPUTED_STYLE_MATCHES + 1} matches`, () => {
		expect(
			GetComputedStylesResultSchema.safeParse({
				operation: "get_computed_styles",
				matches: Array.from(
					{ length: MAX_COMPUTED_STYLE_MATCHES + 1 },
					validStyleEntry,
				),
			}).success,
		).toBe(false);
	});
});

describe("PngBase64Schema and screenshot results", () => {
	it("accepts a PNG data payload", () => {
		expect(PngBase64Schema.safeParse(PNG_BASE64).success).toBe(true);
	});

	it.each([
		["empty data", ""],
		["a plain string", "not an image"],
		["JPEG data", "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAA=="],
		["non-base64 characters", "iVBORw0KGgo!!!="],
		["unpadded base64", "iVBORw0KGgo"],
	])("rejects %s", (_label, data) => {
		expect(PngBase64Schema.safeParse(data).success).toBe(false);
	});

	it("accepts a screenshot result with the PNG media type", () => {
		const result = ScreenshotResultSchema.safeParse({
			data: PNG_BASE64,
			mimeType: "image/png",
		});

		expect(result.success).toBe(true);
		if (!result.success) {
			return;
		}
		expect(result.data.mimeType).toBe("image/png");
	});

	it("rejects a non-PNG media type", () => {
		expect(
			ScreenshotResultSchema.safeParse({
				data: PNG_BASE64,
				mimeType: "image/jpeg",
			}).success,
		).toBe(false);
	});

	it("accepts a capture result tagged with the operation", () => {
		expect(
			CaptureScreenshotResultSchema.safeParse({
				operation: "capture_screenshot",
				data: PNG_BASE64,
				mimeType: "image/png",
			}).success,
		).toBe(true);
	});

	it("rejects a capture result without an operation", () => {
		expect(
			CaptureScreenshotResultSchema.safeParse({
				data: PNG_BASE64,
				mimeType: "image/png",
			}).success,
		).toBe(false);
	});
});

describe("BrowserResultSchema", () => {
	it("accepts every result variant", () => {
		const results: Record<string, unknown>[] = [
			{ operation: "list_tabs", tabs: [validTab()] },
			{ operation: "inspect_dom", root: validNode(), truncated: true },
			{
				operation: "get_computed_styles",
				matches: [validStyleEntry()],
				truncated: true,
			},
			{
				operation: "capture_screenshot",
				data: PNG_BASE64,
				mimeType: "image/png",
			},
		];

		for (const result of results) {
			expect(
				BrowserResultSchema.safeParse(result).success,
				JSON.stringify(result),
			).toBe(true);
		}
	});

	it("rejects an unknown operation", () => {
		expect(
			BrowserResultSchema.safeParse({ operation: "navigate", url: "" }).success,
		).toBe(false);
	});

	it("rejects a list_tabs result holding an invalid tab", () => {
		expect(
			BrowserResultSchema.safeParse({
				operation: "list_tabs",
				tabs: [{ ...validTab(), tabId: 0 }],
			}).success,
		).toBe(false);
	});

	it("rejects a result whose payload does not match its operation", () => {
		expect(
			BrowserResultSchema.safeParse({ operation: "inspect_dom", tabs: [] })
				.success,
		).toBe(false);
	});

	it("round-trips a result through JSON", () => {
		const result = {
			operation: "list_tabs",
			tabs: [validTab()],
		};
		const parsed = BrowserResultSchema.parse(
			JSON.parse(JSON.stringify(result)) as unknown,
		);
		expect(parsed).toEqual(result);
	});

	it("rejects a screenshot result with an empty PNG payload", () => {
		expect(
			BrowserResultSchema.safeParse({
				operation: "capture_screenshot",
				data: "",
				mimeType: "image/png",
			}).success,
		).toBe(false);
	});
});
