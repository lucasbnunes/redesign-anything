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
					name: "extension",
					environment: "happy-dom",
					include: [
						"packages/extension/src/**/*.test.ts",
						"packages/extension/test/**/*.test.ts",
					],
				},
			},
		],
	},
});
