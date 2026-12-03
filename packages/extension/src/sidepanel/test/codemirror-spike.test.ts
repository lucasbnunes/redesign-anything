/**
 * CodeMirror environment spike.
 *
 * The Side Panel suite runs under `happy-dom`, which stubs layout measurement.
 * Before the rule editor depends on CodeMirror, this test proves that the
 * minimum surface used by the wrapper works: an `EditorView` mounts, renders
 * its content element, and applies a document change. The second test runs the
 * same environment through the wrapper component.
 */
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import CssCodeEditor from "../CssCodeEditor";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let views: EditorView[] = [];
let roots: Root[] = [];

afterEach(async () => {
	for (const root of roots) {
		await act(async () => {
			root.unmount();
		});
	}
	roots = [];
	for (const view of views) {
		view.destroy();
	}
	views = [];
	document.body.replaceChildren();
});

describe("CodeMirror in happy-dom", () => {
	it("mounts an EditorView and applies a document change", () => {
		const parent = document.createElement("div");
		document.body.append(parent);

		const view = new EditorView({
			parent,
			state: EditorState.create({ doc: "body {}" }),
		});
		views.push(view);

		expect(parent.querySelector(".cm-content")).not.toBeNull();
		expect(view.state.doc.toString()).toBe("body {}");

		view.dispatch({
			changes: {
				from: 0,
				to: view.state.doc.length,
				insert: "body { color: red; }",
			},
		});

		expect(view.state.doc.toString()).toBe("body { color: red; }");
	});

	it("mounts the wrapper, labels its content, and reports a user edit", async () => {
		const container = document.createElement("div");
		document.body.append(container);
		const root = createRoot(container);
		roots.push(root);
		const changes: string[] = [];

		await act(async () => {
			root.render(
				createElement(CssCodeEditor, {
					value: "body {}",
					onChange: (next: string) => changes.push(next),
					ariaLabel: "CSS",
				}),
			);
		});

		const content = container.querySelector<HTMLElement>(".cm-content");
		expect(content?.getAttribute("aria-label")).toBe("CSS");

		const view = content === null ? null : EditorView.findFromDOM(content);
		expect(view).not.toBeNull();
		if (view === null) {
			return;
		}
		expect(view.state.doc.toString()).toBe("body {}");

		await act(async () => {
			view.dispatch({ changes: { from: 0, to: 0, insert: "a" } });
		});

		expect(view.state.doc.toString()).toBe("abody {}");
		expect(changes).toEqual(["abody {}"]);
	});
});
