import { defineManifest } from "@crxjs/vite-plugin";
import pkg from "./package.json" with { type: "json" };

export default defineManifest({
	manifest_version: 3,
	name: "Redesign Anything",
	description: pkg.description,
	version: pkg.version,
	icons: {
		16: "public/icons/icon-16.png",
		32: "public/icons/icon-32.png",
		48: "public/icons/icon-48.png",
		128: "public/icons/icon-128.png",
	},
	action: {
		default_icon: {
			16: "public/icons/icon-16.png",
			32: "public/icons/icon-32.png",
			48: "public/icons/icon-48.png",
			128: "public/icons/icon-128.png",
		},
		default_popup: "src/popup/index.html",
	},
	permissions: [
		"storage",
		"tabs",
		"activeTab",
		"scripting",
		"sidePanel",
		"webNavigation",
		"alarms",
	],
	// `chrome.tabs.captureVisibleTab` requires the "<all_urls>" host permission
	// (or a gesture-granted "activeTab", which MCP-driven captures never get).
	// Content-script injection stays restricted to HTTP(S) via content_scripts.
	host_permissions: ["<all_urls>"],
	background: {
		service_worker: "src/background/index.ts",
		type: "module",
	},
	content_scripts: [
		{
			// The `.iife` filename convention makes CRXJS emit a standalone
			// script that Chrome executes directly at `document_start`.
			js: ["src/content/main.iife.ts"],
			matches: ["http://*/*", "https://*/*"],
			run_at: "document_start",
		},
		{
			// A loader-based entry keeps the floating-control UI out of the
			// `document_start` path and preserves Vite HMR for UI development.
			js: ["src/content/ui.ts"],
			matches: ["http://*/*", "https://*/*"],
			run_at: "document_idle",
		},
	],
	side_panel: {
		default_path: "src/sidepanel/index.html",
	},
});
