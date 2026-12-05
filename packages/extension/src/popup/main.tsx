/**
 * Popup entry point.
 *
 * This is the only Popup module that touches the real `chrome` namespace. It
 * builds the two injected dependencies the interface needs and keeps the
 * mount unchanged: the user-control bridge and the Chrome adapter.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "../theme/ThemeProvider";
import { createUserControlClient } from "../user-control";
import App from "./App.tsx";
import {
	createPopupChromeAdapter,
	type PopupChromeLike,
} from "./lib/chrome-adapter";
import "./index.css";

/** The `chrome.runtime` surface the bridge transport needs. */
interface PopupRuntimeLike {
	sendMessage(message: unknown): Promise<unknown>;
}

const chromeApi = (
	globalThis as {
		chrome?: PopupChromeLike & { runtime?: PopupRuntimeLike };
	}
).chrome;

if (chromeApi === undefined || chromeApi.runtime === undefined) {
	throw new Error("The Chrome extension APIs are not available");
}

const rootElement = document.getElementById("root");

if (!rootElement) {
	throw new Error("Popup root element not found");
}

const runtime = chromeApi.runtime;
const adapter = createPopupChromeAdapter({ chrome: chromeApi });
const bridge = createUserControlClient({
	transport: {
		sendMessage: (message) => runtime.sendMessage(message),
	},
});

createRoot(rootElement).render(
	<StrictMode>
		<ThemeProvider>
			<App bridge={bridge} adapter={adapter} />
		</ThemeProvider>
	</StrictMode>,
);
