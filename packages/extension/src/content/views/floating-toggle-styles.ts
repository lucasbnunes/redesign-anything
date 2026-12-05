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
	--floating-toggle-raised: #f4f4f5;
	--floating-toggle-raised-hover: #e9e9ef;
	--floating-toggle-accent: #1f6f4a;
	--floating-toggle-warning: #9a5b00;
	--floating-toggle-danger: #a4262c;
	--floating-toggle-danger-line: #e7c4c6;
	--floating-toggle-danger-surface: #fdf1f1;
	--floating-toggle-radius: 12px;
	--floating-toggle-control-radius: 8px;
	--floating-toggle-ease: cubic-bezier(0.22, 1, 0.36, 1);
	--floating-toggle-shadow:
		0 8px 24px rgba(22, 22, 26, 0.1),
		0 1px 3px rgba(22, 22, 26, 0.08);

	font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto,
		Helvetica, Arial, sans-serif;
	font-size: 13px;
	line-height: 1.25;
	color-scheme: light;
	color: var(--floating-toggle-ink);
	text-align: start;
	-webkit-font-smoothing: antialiased;
}

@media (prefers-color-scheme: dark) {
	:host {
		--floating-toggle-ink: #f4f4f5;
		--floating-toggle-muted: #a1a1aa;
		--floating-toggle-line: #3f3f46;
		--floating-toggle-surface: #1c1c1f;
		--floating-toggle-raised: #27272a;
		--floating-toggle-raised-hover: #3f3f46;
		--floating-toggle-accent: #4ade80;
		--floating-toggle-warning: #fbbf24;
		--floating-toggle-danger: #f87171;
		--floating-toggle-danger-line: #7f1d1d;
		--floating-toggle-danger-surface: #2a1113;
		--floating-toggle-shadow:
			0 8px 24px rgba(0, 0, 0, 0.45),
			0 1px 3px rgba(0, 0, 0, 0.4);

		color-scheme: dark;
	}
}

*,
*::before,
*::after {
	box-sizing: border-box;
}

.root {
	position: relative;
	display: block;
	max-width: 320px;
}

.surface {
	display: flex;
	align-items: center;
	gap: 8px;
	min-height: 40px;
	padding: 4px 4px 4px 12px;
	border: 1px solid var(--floating-toggle-line);
	border-radius: var(--floating-toggle-radius);
	background: var(--floating-toggle-surface);
	box-shadow: var(--floating-toggle-shadow);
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
	border-radius: 50%;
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
	font-weight: 500;
	letter-spacing: 0;
	white-space: nowrap;
	color: var(--floating-toggle-muted);
}

.action {
	appearance: none;
	font: inherit;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	min-height: 32px;
	padding: 0 10px;
	font-size: 12px;
	font-weight: 500;
	color: var(--floating-toggle-ink);
	background: var(--floating-toggle-raised);
	border: 1px solid transparent;
	border-radius: var(--floating-toggle-control-radius);
	cursor: pointer;
	white-space: nowrap;
	transition:
		background-color 150ms var(--floating-toggle-ease),
		color 150ms var(--floating-toggle-ease);
}

.action:hover:not(:disabled) {
	background: var(--floating-toggle-raised-hover);
}

.action:focus-visible {
	outline: 2px solid var(--floating-toggle-ink);
	outline-offset: 2px;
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
	width: 32px;
	height: 32px;
	padding: 0;
	color: var(--floating-toggle-muted);
	background: transparent;
	border: 1px solid transparent;
	border-radius: var(--floating-toggle-control-radius);
	cursor: pointer;
	transition:
		background-color 150ms var(--floating-toggle-ease),
		color 150ms var(--floating-toggle-ease);
}

.collapse:hover {
	background: var(--floating-toggle-raised);
	color: var(--floating-toggle-ink);
}

.collapse:focus-visible {
	outline: 2px solid var(--floating-toggle-ink);
	outline-offset: 2px;
}

.collapse svg {
	display: block;
	width: 16px;
	height: 16px;
}

.pill {
	appearance: none;
	font: inherit;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: 32px;
	height: 32px;
	padding: 0;
	background: transparent;
	border: 0;
	border-radius: 50%;
	cursor: pointer;
}

.pill:focus-visible {
	outline: 2px solid var(--floating-toggle-ink);
	outline-offset: 2px;
}

.pill .indicator {
	width: 10px;
	height: 10px;
}

.error {
	position: absolute;
	inset-inline-end: 0;
	top: calc(100% + 8px);
	width: max-content;
	margin: 0;
	padding: 8px;
	max-width: 260px;
	border: 1px solid var(--floating-toggle-danger-line);
	border-radius: var(--floating-toggle-control-radius);
	background: var(--floating-toggle-danger-surface);
	color: var(--floating-toggle-danger);
	font-size: 12px;
	line-height: 1.4;
}

:host([data-corner^="bottom"]) .error {
	top: auto;
	bottom: calc(100% + 8px);
}

:host([data-corner$="left"]) .error {
	inset-inline-end: auto;
	inset-inline-start: 0;
}
`;
