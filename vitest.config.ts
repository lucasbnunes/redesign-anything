import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		projects: [
			{
				test: {
					name: "shared",
					environment: "node",
					include: [
						"packages/shared/src/**/*.test.ts",
						"packages/shared/test/**/*.test.ts",
					],
				},
			},
			{
				test: {
					name: "mcp-server",
					environment: "node",
					include: [
						"packages/mcp-server/src/**/*.test.ts",
						"packages/mcp-server/test/**/*.test.ts",
					],
				},
			},
			{
				test: {
					name: "extension",
					environment: "happy-dom",
					css: true,
					include: [
						"packages/extension/src/**/*.test.ts",
						"packages/extension/test/**/*.test.ts",
					],
				},
			},
		],
	},
});
