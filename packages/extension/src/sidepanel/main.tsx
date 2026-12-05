/**
 * Side Panel entry point.
 *
 * This is the only Side Panel module that touches the real `chrome` namespace.
 * It builds the two injected dependencies the interface needs — the user-control
 * bridge and the Chrome adapter — clears any preview a killed panel left
 * behind, and mounts the presentation-only app.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "../theme/ThemeProvider";
import { createUserControlClient } from "../user-control";
import App from "./App.tsx";
import {
	createSidePanelChromeAdapter,
	type SidePanelChromeLike,
} from "./lib/chrome-adapter";
import "./index.css";

/** The `chrome.runtime` surface the bridge transport needs. */
interface SidePanelRuntimeLike {
	sendMessage(message: unknown): Promise<unknown>;
}

const chromeApi = (
	globalThis as {
		chrome?: SidePanelChromeLike & { runtime?: SidePanelRuntimeLike };
	}
).chrome;

if (chromeApi === undefined || chromeApi.runtime === undefined) {
	throw new Error("The Chrome extension APIs are not available");
}

const rootElement = document.getElementById("root");

if (!rootElement) {
	throw new Error("Side panel root element not found");
}

const runtime = chromeApi.runtime;
const adapter = createSidePanelChromeAdapter({ chrome: chromeApi });
const bridge = createUserControlClient({
	transport: {
		sendMessage: (message) => runtime.sendMessage(message),
	},
});

// A killed panel cannot run its own cleanup, so every load discards the
// previous session's previews. The preview record is ephemeral; losing it can
// only restore committed CSS.
const discardPreviews = (): void => {
	void adapter.clearPreviews().catch(() => undefined);
};

discardPreviews();

// A closed panel takes its draft preview with it. This is best-effort: a
// killed panel skips the event, which is why the next load clears the record
// again.
globalThis.addEventListener?.("pagehide", discardPreviews);

createRoot(rootElement).render(
	<StrictMode>
		<ThemeProvider>
			<App bridge={bridge} adapter={adapter} />
		</ThemeProvider>
	</StrictMode>,
);
