import { build } from "esbuild";

/**
 * Bundle the CLI entry point.
 *
 * The shared workspace package ships TypeScript sources without runtime
 * JavaScript, so it must be bundled. Node dependencies stay external and are
 * resolved from `node_modules` at runtime.
 */
await build({
	entryPoints: ["src/index.ts"],
	outfile: "dist/index.js",
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	sourcemap: true,
	external: [
		"chokidar",
		"ws",
		"zod",
		"@modelcontextprotocol/sdk",
		"@modelcontextprotocol/sdk/*",
	],
	logLevel: "info",
});
