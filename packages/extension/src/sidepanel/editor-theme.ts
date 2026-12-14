/**
 * Brand CodeMirror themes for the CSS editor.
 *
 * Built with `createTheme` on the brand anchors (coral #FF7A66, lavender
 * #A98BEF, ink #20202A) instead of the GitHub themes. The syntax mapping is
 * provisional pending design sign-off (see the visual-identity design):
 * field-token backgrounds, ink-400 comments, lavender selectors, foreground
 * properties, coral values, success strings, and muted-ink line numbers.
 * Only the values live here; `CssCodeEditor` keeps its theme compartment.
 */
import { tags as t } from "@lezer/highlight";
import { createTheme } from "@uiw/codemirror-themes";

/** The brand anchors one syntax role resolves to in a single scheme. */
interface ThemeSpec {
	selector: string;
	comment: string;
	property: string;
	value: string;
	string: string;
	danger: string;
	dangerBackground: string;
}

const INK_300 = "#b8b5c7";
const INK_400 = "#8f8ca3";
const INK_500 = "#6e6b84";
const INK_900 = "#20202a";
const INK_950 = "#13131b";
const LAVENDER_50 = "#f5f1fe";
const LAVENDER_100 = "#ece5fd";
const LAVENDER_200 = "#d9cbfb";
const LAVENDER_300 = "#c3a9f7";
const LAVENDER_700 = "#7553cc";
const LAVENDER_800 = "#5f43a6";
const LAVENDER_900 = "#4d3787";
const CORAL_400 = "#ff8c74";
const CORAL_700 = "#c73e2b";
const SUCCESS_500 = "#2fa866";
const SUCCESS_600 = "#1e7a46";
const DANGER_600 = "#d92d20";
const DANGER_100 = "#fef3f2";

function brandStyles(spec: ThemeSpec) {
	return [
		{
			tag: [t.standard(t.tagName), t.tagName, t.className],
			color: spec.selector,
		},
		{
			tag: [t.comment, t.bracket],
			color: spec.comment,
		},
		{
			tag: [t.propertyName],
			color: spec.property,
		},
		{
			tag: [
				t.variableName,
				t.attributeName,
				t.number,
				t.operator,
				t.keyword,
				t.atom,
				t.bool,
				t.special(t.variableName),
				t.name,
			],
			color: spec.value,
		},
		{
			tag: [t.string, t.meta, t.regexp, t.url, t.escape, t.link],
			color: spec.string,
		},
		{
			tag: [t.heading, t.strong],
			color: spec.property,
			fontWeight: "bold",
		},
		{
			tag: [t.emphasis],
			color: spec.property,
			fontStyle: "italic",
		},
		{
			tag: [t.deleted],
			color: spec.danger,
			backgroundColor: spec.dangerBackground,
		},
		{
			tag: [t.invalid],
			color: spec.danger,
		},
		{
			tag: t.link,
			textDecoration: "underline",
		},
		{
			tag: t.strikethrough,
			textDecoration: "line-through",
		},
	];
}

/** Brand light theme: white field background, ink foreground. */
export const brandLight = createTheme({
	theme: "light",
	settings: {
		background: "#ffffff",
		foreground: INK_900,
		caret: INK_900,
		selection: LAVENDER_200,
		selectionMatch: LAVENDER_100,
		gutterBackground: "#ffffff",
		gutterForeground: INK_300,
		gutterActiveForeground: INK_500,
	},
	styles: brandStyles({
		selector: LAVENDER_700,
		comment: INK_400,
		property: INK_900,
		value: CORAL_700,
		string: SUCCESS_600,
		danger: DANGER_600,
		dangerBackground: DANGER_100,
	}),
});

/** Brand dark theme: ink-950 field background, lavender-50 foreground. */
export const brandDark = createTheme({
	theme: "dark",
	settings: {
		background: INK_950,
		foreground: LAVENDER_50,
		caret: LAVENDER_50,
		selection: LAVENDER_900,
		selectionMatch: LAVENDER_800,
		lineHighlight: "#2e2c3a",
		gutterBackground: INK_950,
		gutterForeground: INK_500,
		gutterActiveForeground: INK_300,
	},
	styles: brandStyles({
		selector: LAVENDER_300,
		comment: INK_400,
		property: LAVENDER_50,
		value: CORAL_400,
		string: SUCCESS_500,
		danger: CORAL_400,
		dangerBackground: "#3d1714",
	}),
});
