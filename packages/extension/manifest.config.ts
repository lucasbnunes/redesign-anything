import { defineManifest } from "@crxjs/vite-plugin";
import pkg from "./package.json" with { type: "json" };

export default defineManifest({
	manifest_version: 3,
	name: pkg.name,
	description: pkg.description,
	version: pkg.version,
	icons: {
		48: "public/logo.png",
	},
	action: {
		default_icon: {
			48: "public/logo.png",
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
			js: ["src/content/main.ts"],
			matches: ["http://*/*", "https://*/*"],
			run_at: "document_start",
		},
	],
	side_panel: {
		default_path: "src/sidepanel/index.html",
	},
});
