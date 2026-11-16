/**
 * The floating-toggle stylesheet, kept as inline text.
 *
 * The text is installed into the widget's own Shadow Root, so no document
 * stylesheet, Tailwind layer, or HeroUI theme reaches host pages and page
 * rules cannot restyle the control. Only scoped shadow selectors appear here;
 * the host reset is applied inline by the mount adapter.
 */
export const FLOATING_TOGGLE_STYLES = `
:host {
	--floating-toggle-ink: #16161a;
	--floating-toggle-muted: #5b5b66;
	--floating-toggle-line: #d7d7de;
	--floating-toggle-surface: #ffffff;
	--floating-toggle-accent: #1f6f4a;
	--floating-toggle-warning: #9a5b00;
	--floating-toggle-danger: #a4262c;

	font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto,
		Helvetica, Arial, sans-serif;
	font-size: 13px;
	line-height: 1.25;
	color: var(--floating-toggle-ink);
	text-align: start;
	-webkit-font-smoothing: antialiased;
}

*,
*::before,
*::after {
	box-sizing: border-box;
}

.root {
	display: block;
	max-width: 320px;
}

.surface {
	display: flex;
	align-items: center;
	gap: 8px;
	min-height: 40px;
	padding: 5px 6px 5px 10px;
	border: 1px solid var(--floating-toggle-line);
	border-radius: 999px;
	background: var(--floating-toggle-surface);
	box-shadow:
		0 6px 20px rgba(18, 18, 26, 0.16),
		0 1px 3px rgba(18, 18, 26, 0.12);
	user-select: none;
	-webkit-user-select: none;
	touch-action: none;
	cursor: grab;
}

.surface[data-dragging="true"] {
	cursor: grabbing;
}

.surface--collapsed {
	padding: 4px;
	gap: 0;
}

.indicator {
	flex: none;
	width: 8px;
	height: 8px;
	border-radius: 50%;
	background: var(--floating-toggle-accent);
}

.surface[data-paused="true"] .indicator {
	background: var(--floating-toggle-warning);
}

.label {
	font-size: 12px;
	font-weight: 600;
	letter-spacing: 0.01em;
	white-space: nowrap;
	color: var(--floating-toggle-muted);
}

.action {
	appearance: none;
	font: inherit;
	font-size: 12px;
	font-weight: 600;
	color: var(--floating-toggle-ink);
	background: #f3f3f6;
	border: 1px solid transparent;
	border-radius: 999px;
	padding: 5px 10px;
	cursor: pointer;
	white-space: nowrap;
}

.action:hover:not(:disabled) {
	background: #e9e9ef;
}

.action:focus-visible {
	outline: 2px solid var(--floating-toggle-ink);
	outline-offset: 1px;
}

.action:disabled {
	cursor: progress;
	opacity: 0.6;
}

.collapse {
	appearance: none;
	font: inherit;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: 26px;
	height: 26px;
	padding: 0;
	color: var(--floating-toggle-muted);
	background: transparent;
	border: 1px solid transparent;
	border-radius: 50%;
	cursor: pointer;
}

.collapse:hover {
	background: #f3f3f6;
	color: var(--floating-toggle-ink);
}

.collapse:focus-visible {
	outline: 2px solid var(--floating-toggle-ink);
	outline-offset: 1px;
}

.pill {
	appearance: none;
	font: inherit;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: 30px;
	height: 30px;
	padding: 0;
	background: transparent;
	border: 0;
	border-radius: 50%;
	cursor: pointer;
}

.pill:focus-visible {
	outline: 2px solid var(--floating-toggle-ink);
	outline-offset: 1px;
}

.pill .indicator {
	width: 10px;
	height: 10px;
}

.error {
	margin: 6px 0 0;
	padding: 5px 8px;
	max-width: 260px;
	border: 1px solid #e7c4c6;
	border-radius: 8px;
	background: #fdf1f1;
	color: var(--floating-toggle-danger);
	font-size: 11px;
	line-height: 1.35;
}
`;
