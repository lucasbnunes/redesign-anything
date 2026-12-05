/**
 * Controlled CodeMirror 6 editor for rule CSS.
 *
 * The wrapper owns one `EditorView` for its whole lifetime and keeps the view
 * document in step with the `value` prop. It dispatches a document change only
 * when the prop differs from the view document, and it ignores the updates its
 * own external-sync dispatch produces. That one-way comparison is what lets
 * `App` rewrite the draft outside the editor (revert, discard, external-change
 * notice) without a feedback loop.
 *
 * The editing surface is the `.cm-content` element, which CodeMirror renders
 * as a focusable `role="textbox"`. The CSS label is attached to it through
 * `EditorView.contentAttributes`, so label-based queries and assistive
 * technology still reach one labeled surface. Read-only state uses the
 * CodeMirror read-only facets instead of a DOM `disabled` attribute, matching
 * the form's in-flight behavior for every other field.
 */
import { closeBrackets } from "@codemirror/autocomplete";
import {
	defaultKeymap,
	history,
	historyKeymap,
	indentWithTab,
} from "@codemirror/commands";
import { css } from "@codemirror/lang-css";
import { bracketMatching, indentOnInput } from "@codemirror/language";
import { search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import {
	EditorView,
	highlightActiveLine,
	keymap,
	lineNumbers,
} from "@codemirror/view";
import { githubLight } from "@uiw/codemirror-theme-github";
import { useEffect, useRef } from "react";

/** Props for {@link CssCodeEditor}. */
export interface CssCodeEditorProps {
	/** The CSS text the editor shows. */
	value: string;
	/** Receives the next text after a user edit, never after an external sync. */
	onChange(next: string): void;
	/** The accessible name of the editing surface. */
	ariaLabel: string;
	/** Block user edits while a save or revert is in flight. */
	readOnly?: boolean;
}

/** The minimum editing height, close to the eight rows of the old textarea. */
const MIN_HEIGHT = "12rem";

/** Panel-level sizing: the editor never grows past the panel width. */
const EDITOR_THEME = EditorView.theme({
	"&": {
		minHeight: MIN_HEIGHT,
		fontSize: "0.875rem",
	},
	"&.cm-focused": {
		outline: "none",
	},
	".cm-scroller": {
		fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
		minHeight: MIN_HEIGHT,
		maxHeight: "24rem",
		overflow: "auto",
	},
	".cm-content": {
		minHeight: MIN_HEIGHT,
	},
});

/** The fixed editing aids from design D3. */
const BASE_EXTENSIONS: readonly Extension[] = [
	lineNumbers(),
	history(),
	indentOnInput(),
	bracketMatching(),
	closeBrackets(),
	highlightActiveLine(),
	EditorView.lineWrapping,
	css(),
	search({ top: true }),
	githubLight,
	keymap.of([
		...defaultKeymap,
		...historyKeymap,
		...searchKeymap,
		indentWithTab,
	]),
	EDITOR_THEME,
];

/** The facets that make the surface read-only without disabling it. */
function readOnlyExtension(readOnly: boolean): Extension {
	return [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)];
}

/** Attach the label to the content element as its accessible name. */
function labelExtension(ariaLabel: string): Extension {
	return EditorView.contentAttributes.of({ "aria-label": ariaLabel });
}

export default function CssCodeEditor({
	value,
	onChange,
	ariaLabel,
	readOnly = false,
}: CssCodeEditorProps) {
	const host = useRef<HTMLDivElement | null>(null);
	const view = useRef<EditorView | null>(null);
	const onChangeRef = useRef(onChange);
	const readOnlyCompartment = useRef(new Compartment());
	const labelCompartment = useRef(new Compartment());
	const externalSync = useRef(false);
	// The first render values seed the view; later changes reconfigure it.
	const initialValue = useRef(value);
	const initialReadOnly = useRef(readOnly);
	const initialLabel = useRef(ariaLabel);

	useEffect(() => {
		onChangeRef.current = onChange;
	}, [onChange]);

	useEffect(() => {
		const parent = host.current;
		if (parent === null) {
			return;
		}

		const instance = new EditorView({
			parent,
			state: EditorState.create({
				doc: initialValue.current,
				extensions: [
					...BASE_EXTENSIONS,
					readOnlyCompartment.current.of(
						readOnlyExtension(initialReadOnly.current),
					),
					labelCompartment.current.of(labelExtension(initialLabel.current)),
					EditorView.updateListener.of((update) => {
						if (update.docChanged && !externalSync.current) {
							onChangeRef.current(update.state.doc.toString());
						}
					}),
				],
			}),
		});
		view.current = instance;

		return () => {
			instance.destroy();
			view.current = null;
		};
	}, []);

	// External rewrite path: compare first, dispatch only on a real difference,
	// and mark the update so the listener does not echo it back as a user edit.
	useEffect(() => {
		const instance = view.current;
		if (instance === null) {
			return;
		}
		const current = instance.state.doc.toString();
		if (current === value) {
			return;
		}

		externalSync.current = true;
		try {
			instance.dispatch({
				changes: { from: 0, to: current.length, insert: value },
			});
		} finally {
			externalSync.current = false;
		}
	}, [value]);

	useEffect(() => {
		view.current?.dispatch({
			effects: readOnlyCompartment.current.reconfigure(
				readOnlyExtension(readOnly),
			),
		});
	}, [readOnly]);

	useEffect(() => {
		view.current?.dispatch({
			effects: labelCompartment.current.reconfigure(labelExtension(ariaLabel)),
		});
	}, [ariaLabel]);

	return (
		<div
			ref={host}
			className="w-full overflow-hidden rounded-lg border border-slate-300 text-slate-900 transition-colors focus-within:border-slate-400 focus-within:ring-2 focus-within:ring-slate-200"
		/>
	);
}
