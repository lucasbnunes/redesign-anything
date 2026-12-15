/**
 * The floating-toggle stylesheet, kept as inline text.
 *
 * The text is installed into the widget's own Shadow Root, so no document
 * stylesheet, Tailwind layer, or HeroUI theme reaches host pages and page
 * rules cannot restyle the control. The shared theme tokens are imported as
 * inline text instead of the HeroUI stylesheet, so the widget uses the same
 * palette as the Side Panel and Popup without loading framework CSS into host
 * pages. Only scoped shadow selectors appear here; the host reset is applied
 * inline by the mount adapter.
 */
import THEME_TOKENS from "../../theme/tokens.css?raw";

export const FLOATING_TOGGLE_STYLES = `
${THEME_TOKENS}

:host {
	--floating-toggle-ink: var(--foreground);
	--floating-toggle-muted: var(--muted);
	--floating-toggle-line: var(--border);
	--floating-toggle-surface: var(--surface);
	--floating-toggle-raised: var(--default);
	--floating-toggle-raised-hover: var(
		--default-hover,
		color-mix(in oklab, var(--default) 96%, var(--default-foreground) 4%)
	);
	--floating-toggle-accent: var(--indicator-active);
	--floating-toggle-paused: var(--indicator-paused);
	--floating-toggle-danger: var(--danger-soft-foreground, var(--danger));
	--floating-toggle-danger-line: color-mix(
		in oklab,
		var(--danger) 30%,
		transparent
	);
	--floating-toggle-danger-surface: var(
		--danger-soft,
		color-mix(in oklab, var(--danger) 12%, var(--surface))
	);
	--floating-toggle-radius: calc(var(--radius) * 2);
	--floating-toggle-control-radius: calc(var(--radius) * 2);
	--floating-toggle-ease: var(
		--ease-out-fluid,
		cubic-bezier(0.32, 0.72, 0, 1)
	);
	--floating-toggle-shadow:
		0 8px 24px rgba(0, 0, 0, 0.1),
		0 1px 3px rgba(0, 0, 0, 0.08);
}

:host(.dark),
:host([data-theme="dark"]) {
	--floating-toggle-shadow:
		0 8px 24px rgba(0, 0, 0, 0.45),
		0 1px 3px rgba(0, 0, 0, 0.4);
}

/* The host reset writes all: initial inline, so the settle transition needs
   !important to win, and the drag state turns it off so the control never
   lags behind the pointer. */
:host {
	transition: left 160ms var(--floating-toggle-ease), top 160ms var(--floating-toggle-ease) !important;
}

:host([data-dragging="true"]) {
	transition: none !important;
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
	font-family: var(
		--font-sans,
		ui-sans-serif,
		system-ui,
		-apple-system,
		"Segoe UI",
		Roboto,
		Helvetica,
		Arial,
		sans-serif
	);
	font-size: 13px;
	line-height: 1.25;
	color: var(--floating-toggle-ink);
	text-align: start;
	-webkit-font-smoothing: antialiased;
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
	opacity: 0.6;
}

.ghost {
	position: fixed;
	pointer-events: none;
	border: 1.5px solid
		color-mix(
			in oklab,
			var(--floating-toggle-accent) 72%,
			var(--floating-toggle-line)
		);
	border-radius: var(--floating-toggle-radius);
	background: color-mix(
		in oklab,
		var(--floating-toggle-accent) 10%,
		var(--floating-toggle-surface)
	);
	opacity: 0;
	animation: floating-toggle-ghost-in 100ms var(--floating-toggle-ease)
		forwards;
}

@keyframes floating-toggle-ghost-in {
	from {
		opacity: 0;
	}
	to {
		opacity: 1;
	}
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
	background: var(--floating-toggle-paused);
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
	outline: 2px solid var(--focus);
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
	outline: 2px solid var(--focus);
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
	outline: 2px solid var(--focus);
	outline-offset: 2px;
}

.pill .pill-logo {
	display: block;
	width: 24px;
	height: 24px;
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
