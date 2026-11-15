import type { DomNode } from "@redesign-anything/shared";
import {
	countDomNodes,
	DEFAULT_COMPUTED_STYLE_PROPERTIES,
	MAX_DOM_NODES,
	MAX_TEXT_PREVIEW_LENGTH,
} from "@redesign-anything/shared";
import { beforeEach, describe, expect, it } from "vitest";
import {
	type ComputedStyleReader,
	INSPECTOR_ERROR_CODES,
	InspectorError,
	readComputedStyles,
	serializeDomTree,
} from "./inspector";

function treeDepth(node: DomNode): number {
	return 1 + Math.max(0, ...node.children.map(treeDepth));
}

function collectTags(node: DomNode): string[] {
	return [node.tag, ...node.children.flatMap(collectTags)];
}

function collectAttributes(node: DomNode): Record<string, string>[] {
	const own = node.attributes === undefined ? [] : [node.attributes];
	return [...own, ...node.children.flatMap(collectAttributes)];
}

function nesting(levels: number): string {
	let html = "";
	for (let index = 0; index < levels; index += 1) {
		html += `<div id="level-${index}">`;
	}
	html += "leaf";
	for (let index = 0; index < levels; index += 1) {
		html += "</div>";
	}
	return html;
}

beforeEach(() => {
	document.body.replaceChildren();
	document.head.replaceChildren();
});

describe("DOM serialization", () => {
	it("serializes structure, identity, classes, role, and direct text", () => {
		document.body.innerHTML = `
			<main id="content" class="layout wide">
				<p class="intro">Hello page</p>
			</main>
		`;

		const { root, truncated } = serializeDomTree({ document });

		expect(truncated).toBe(false);
		expect(root?.tag).toBe("body");
		const main = root?.children[0];
		expect(main).toMatchObject({
			tag: "main",
			id: "content",
			classes: ["layout", "wide"],
			role: "main",
		});
		expect(main?.children[0]).toMatchObject({
			tag: "p",
			classes: ["intro"],
			text: "Hello page",
		});
	});

	it("scopes output to the first selector match", () => {
		document.body.innerHTML = `
			<section id="outside"><span>no</span></section>
			<div id="scope"><span class="inside">yes</span></div>
		`;

		const { root } = serializeDomTree({ document, selector: "#scope" });

		expect(root?.id).toBe("scope");
		expect(collectTags(root as DomNode)).toEqual(["div", "span"]);
		expect(root?.children[0]?.text).toBe("yes");
	});

	it("returns a null root for a valid selector with no match", () => {
		document.body.innerHTML = "<div id='present'></div>";

		const { root, truncated } = serializeDomTree({
			document,
			selector: "#missing",
		});

		expect(root).toBeNull();
		expect(truncated).toBe(false);
	});

	it("reports invalid selectors with a stable error", () => {
		expect(() => serializeDomTree({ document, selector: "div[" })).toThrow(
			InspectorError,
		);

		try {
			serializeDomTree({ document, selector: "div[" });
		} catch (error) {
			expect((error as InspectorError).code).toBe(
				INSPECTOR_ERROR_CODES.invalidSelector,
			);
		}
	});

	it("prunes script, style, template, and noscript subtrees", () => {
		document.body.innerHTML = `
			<script>const secret = "token";</script>
			<style>.x { color: red; }</style>
			<template><p>template content</p></template>
			<noscript><p>noscript content</p></noscript>
			<div id="keep"><span>visible</span></div>
		`;

		const { root } = serializeDomTree({ document });
		const tags = collectTags(root as DomNode);

		expect(tags).toEqual(["body", "div", "span"]);
		expect(JSON.stringify(root)).not.toContain("secret");
		expect(JSON.stringify(root)).not.toContain("template content");
	});

	it("prunes hidden elements and their descendants", () => {
		document.body.innerHTML = `
			<div id="hidden" hidden><span>hidden attribute</span></div>
			<div id="display" style="display: none"><span>display none</span></div>
			<div id="visibility" style="visibility: hidden"><span>invisible</span></div>
			<div id="shown"><span>rendered</span></div>
		`;

		const { root } = serializeDomTree({ document });
		const ids = (root?.children ?? []).map((child) => child.id);

		expect(ids).toEqual(["shown"]);
		expect(JSON.stringify(root)).not.toContain("hidden attribute");
		expect(JSON.stringify(root)).not.toContain("display none");
	});

	it("returns no root when the selected element is not rendered", () => {
		document.body.innerHTML =
			"<div id='hidden' style='display: none'><span>x</span></div>";

		expect(serializeDomTree({ document, selector: "#hidden" }).root).toBeNull();
	});

	it("returns no root when a selected element is hidden by an ancestor", () => {
		document.body.innerHTML =
			"<div id='container' hidden><div id='inner'><span>shielded</span></div></div>" +
			"<div id='display-container' style='display: none'><div id='display-inner'>gone</div></div>";

		expect(
			serializeDomTree({ document, selector: "#inner" }).root,
		).toBeNull();
		expect(
			serializeDomTree({ document, selector: "#display-inner" }).root,
		).toBeNull();
	});

	it("does not serialize a selector that resolves to a pruned tag", () => {
		document.body.innerHTML = "<script>const leak = 'yes';</script>";

		expect(serializeDomTree({ document, selector: "script" }).root).toBeNull();
	});

	it("bounds text previews and collapses whitespace", () => {
		document.body.innerHTML = `<p>${"a".repeat(400)}</p><span>  hello\n   world  </span>`;

		const { root } = serializeDomTree({ document });

		const paragraph = root?.children[0];
		const span = root?.children[1];
		expect(paragraph?.text).toHaveLength(MAX_TEXT_PREVIEW_LENGTH);
		expect(paragraph?.text).toBe("a".repeat(MAX_TEXT_PREVIEW_LENGTH));
		expect(span?.text).toBe("hello world");
	});

	it("applies the default depth and reports truncation", () => {
		document.body.innerHTML = nesting(8);

		const { root, truncated } = serializeDomTree({ document });

		expect(treeDepth(root as DomNode)).toBe(7);
		expect(truncated).toBe(true);
	});

	it("caps the requested depth at the shared maximum", () => {
		document.body.innerHTML = nesting(16);

		const { root, truncated } = serializeDomTree({
			document,
			maxDepth: 99,
		});

		expect(treeDepth(root as DomNode)).toBe(13);
		expect(truncated).toBe(true);
	});

	it("serializes only the root when maxDepth is zero", () => {
		document.body.innerHTML = "<div><span>child</span></div>";

		const { root, truncated } = serializeDomTree({
			document,
			maxDepth: 0,
		});

		expect(root?.children).toHaveLength(0);
		expect(truncated).toBe(true);
	});

	it("stops at the node cap in pre-order and reports truncation", () => {
		document.body.innerHTML = `<div>${"<span>x</span>".repeat(250)}</div>`;

		const { root, truncated } = serializeDomTree({ document });

		expect(countDomNodes(root as DomNode)).toBe(MAX_DOM_NODES);
		expect(truncated).toBe(true);
	});

	it("omits optional attributes unless includeAttributes is set", () => {
		document.body.innerHTML = `
			<a id="link" class="cta" title="Home" href="/home" data-kind="nav">Home</a>
		`;

		const without = serializeDomTree({ document }).root?.children[0];
		expect(without?.attributes).toBeUndefined();

		const withAttributes = serializeDomTree({
			document,
			includeAttributes: true,
		}).root?.children[0];
		expect(withAttributes?.attributes).toMatchObject({
			title: "Home",
			href: "/home",
			"data-kind": "nav",
		});
	});

	it("never returns inline styles, event handlers, or script URLs", () => {
		document.body.innerHTML = `
			<a id="bad" href="javascript:alert(1)" onclick="steal()" style="color: red" srcdoc="<p>x</p>">bad</a>
		`;

		const { root } = serializeDomTree({
			document,
			includeAttributes: true,
		});
		const attributes = root?.children[0]?.attributes ?? {};

		expect(attributes).not.toHaveProperty("style");
		expect(attributes).not.toHaveProperty("onclick");
		expect(attributes).not.toHaveProperty("srcdoc");
		expect(attributes).not.toHaveProperty("href");
	});

	it("keeps accessibility attributes even without includeAttributes", () => {
		document.body.innerHTML = `
			<nav aria-label="Main" data-extra="x">
				<a aria-current="page" href="/">Home</a>
			</nav>
		`;

		const nav = serializeDomTree({ document }).root?.children[0];

		expect(nav?.role).toBe("navigation");
		expect(nav?.attributes).toEqual({ "aria-label": "Main" });
		expect(nav?.children[0]?.attributes).toEqual({ "aria-current": "page" });
	});

	it("drops raw SVG path data but keeps the element", () => {
		document.body.innerHTML = `
			<svg viewBox="0 0 10 10"><path d="M0 0 L10 10 Z"></path></svg>
		`;

		const { root } = serializeDomTree({
			document,
			includeAttributes: true,
		});

		expect(collectTags(root as DomNode)).toEqual(["body", "svg", "path"]);
		for (const attributes of collectAttributes(root as DomNode)) {
			expect(attributes).not.toHaveProperty("d");
		}
	});

	it("uses the injected style reader for visibility decisions", () => {
		document.body.innerHTML = "<div id='dynamic'></div><div id='kept'></div>";

		const getComputedStyle: ComputedStyleReader = (element) =>
			({
				getPropertyValue(property: string) {
					if (element.id === "dynamic" && property === "display") {
						return "none";
					}
					return "";
				},
			}) as unknown as CSSStyleDeclaration;

		const { root } = serializeDomTree({ document, getComputedStyle });

		expect((root?.children ?? []).map((child) => child.id)).toEqual(["kept"]);
	});
});

describe("computed-style reads", () => {
	it("reads at most ten matches in document order and reports truncation", () => {
		document.body.innerHTML = Array.from(
			{ length: 12 },
			(_, index) => `<p class="match" data-index="${index}">${index}</p>`,
		).join("");

		const { matches, truncated } = readComputedStyles({
			document,
			selector: ".match",
			properties: ["display"],
			measure: (element) => ({
				width: Number(element.getAttribute("data-index")),
				height: 1,
				top: 0,
				left: 0,
			}),
		});

		expect(matches).toHaveLength(10);
		expect(truncated).toBe(true);
		expect(matches.map((match) => match.rect.width)).toEqual([
			0, 1, 2, 3, 4, 5, 6, 7, 8, 9,
		]);
	});

	it("returns geometry from the injected measurer", () => {
		document.body.innerHTML = "<div id='box'>box</div>";

		const { matches } = readComputedStyles({
			document,
			selector: "#box",
			properties: ["display"],
			measure: () => ({ width: 320, height: 48, top: 12, left: 24 }),
		});

		expect(matches[0]?.rect).toEqual({
			width: 320,
			height: 48,
			top: 12,
			left: 24,
		});
	});

	it("filters both computed and inline values to requested properties", () => {
		document.body.innerHTML =
			"<div id='styled' style='color: rgb(1, 2, 3); padding: 4px'>x</div>";

		const { matches } = readComputedStyles({
			document,
			selector: "#styled",
			properties: ["color", "display"],
		});

		expect(Object.keys(matches[0]?.computedStyles ?? {})).toEqual([
			"color",
			"display",
		]);
		expect(matches[0]?.inlineStyles).toEqual({ color: "rgb(1, 2, 3)" });
	});

	it("uses the shared default property list when none is requested", () => {
		document.body.innerHTML = "<div>x</div>";

		const { matches } = readComputedStyles({
			document,
			selector: "div",
		});

		expect(Object.keys(matches[0]?.computedStyles ?? {})).toEqual([
			...DEFAULT_COMPUTED_STYLE_PROPERTIES,
		]);
	});

	it("succeeds with an empty list when a valid selector matches nothing", () => {
		document.body.innerHTML = "<div></div>";

		const { matches, truncated } = readComputedStyles({
			document,
			selector: ".missing",
		});

		expect(matches).toEqual([]);
		expect(truncated).toBe(false);
	});

	it("reports invalid selectors with a stable error", () => {
		expect(() => readComputedStyles({ document, selector: "div[" })).toThrow(
			InspectorError,
		);

		try {
			readComputedStyles({ document, selector: "div[" });
		} catch (error) {
			expect((error as InspectorError).code).toBe(
				INSPECTOR_ERROR_CODES.invalidSelector,
			);
		}
	});
});
