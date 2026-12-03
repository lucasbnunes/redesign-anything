/**
 * CssCodeEditor contract tests.
 *
 * These tests exercise the wrapper directly: the editing surface carries the
 * CSS label, user edits reach `onChange`, an external `value` rewrite lands
 * exactly once without echoing, and the read-only switch blocks user input
 * through the CodeMirror facets.
 */
import { EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import CssCodeEditor, { type CssCodeEditorProps } from "../CssCodeEditor";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

interface Harness {
	container: HTMLElement;
	root: Root;
	changes: string[];
	render(overrides?: Partial<CssCodeEditorProps>): Promise<void>;
	content(): HTMLElement;
	view(): EditorView;
}

let harnesses: Harness[] = [];

async function mount(
	initial: Partial<CssCodeEditorProps> = {},
): Promise<Harness> {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	const changes: string[] = [];
	const props: CssCodeEditorProps = {
		value: "body {}",
		onChange: (next: string) => changes.push(next),
		ariaLabel: "CSS",
		...initial,
	};

	const render = async (
		overrides: Partial<CssCodeEditorProps> = {},
	): Promise<void> => {
		await act(async () => {
			root.render(
				createElement(CssCodeEditor, {
					...props,
					...overrides,
					onChange: (next: string) => changes.push(next),
				}),
			);
		});
	};
	await render();

	const content = (): HTMLElement => {
		const element = container.querySelector<HTMLElement>(".cm-content");
		if (element === null) {
			throw new Error("The editor content element is missing");
		}
		return element;
	};
	const view = (): EditorView => {
		const found = EditorView.findFromDOM(content());
		if (found === null) {
			throw new Error("No EditorView is attached to the content element");
		}
		return found;
	};

	const harness: Harness = { container, root, changes, render, content, view };
	harnesses.push(harness);
	return harness;
}

/** Count document changes from now on, without changing the document. */
function countDocChanges(view: EditorView): () => number {
	let count = 0;
	view.dispatch({
		effects: StateEffect.appendConfig.of(
			EditorView.updateListener.of((update) => {
				if (update.docChanged) {
					count += 1;
				}
			}),
		),
	});
	return () => count;
}

beforeEach(() => {
	document.body.replaceChildren();
});

afterEach(async () => {
	for (const harness of harnesses) {
		await act(async () => {
			harness.root.unmount();
		});
		harness.container.remove();
	}
	harnesses = [];
});

describe("CssCodeEditor", () => {
	it("gives the editing surface the CSS label as its accessible name", async () => {
		const harness = await mount({ ariaLabel: "CSS" });

		expect(harness.content().getAttribute("aria-label")).toBe("CSS");
		expect(harness.content().getAttribute("role")).toBe("textbox");
	});

	it("reports user edits through onChange", async () => {
		const harness = await mount();

		await act(async () => {
			harness.view().dispatch({ changes: { from: 0, to: 0, insert: "a" } });
		});
		await act(async () => {
			harness.view().dispatch({ changes: { from: 1, to: 1, insert: "b" } });
		});

		expect(harness.view().state.doc.toString()).toBe("abbody {}");
		expect(harness.changes).toEqual(["abody {}", "abbody {}"]);
	});

	it("rewrites the document once for an external value change without echoing", async () => {
		const harness = await mount({ value: "body { color: red; }" });
		const docChanges = countDocChanges(harness.view());

		// Same value: no dispatch at all.
		await harness.render({ value: "body { color: red; }" });
		expect(docChanges()).toBe(0);

		// A different value: exactly one rewrite, and no onChange echo.
		await harness.render({ value: "body { color: blue; }" });
		expect(docChanges()).toBe(1);
		expect(harness.view().state.doc.toString()).toBe("body { color: blue; }");
		expect(harness.changes).toEqual([]);
	});

	it("blocks user edits while read-only", async () => {
		const harness = await mount({ readOnly: true });

		expect(harness.view().state.facet(EditorState.readOnly)).toBe(true);
		expect(harness.content().getAttribute("contenteditable")).toBe("false");
	});
});
