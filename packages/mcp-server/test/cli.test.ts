import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	DATA_DIR_ENV_VAR,
	DEFAULT_DATA_DIR_NAME,
	parseDataDirFlag,
	resolveDataDir,
	startCli,
} from "../src/index.js";
import { createTempDir, removeTempDir, waitFor } from "./helpers.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
	await Promise.all(temporaryDirectories.splice(0).map(removeTempDir));
});

async function temporaryDirectory(prefix: string): Promise<string> {
	const directory = await createTempDir(prefix);
	temporaryDirectories.push(directory);
	return directory;
}

describe("resolveDataDir", () => {
	it("uses ~/.restyle-anything by default", async () => {
		const homeDir = await temporaryDirectory("restyle-home-");
		expect(DEFAULT_DATA_DIR_NAME).toBe(".restyle-anything");
		expect(resolveDataDir({ argv: [], env: {}, homeDir })).toBe(
			join(homeDir, ".restyle-anything"),
		);
	});

	it("uses RESTYLE_DATA_DIR when no flag is supplied", async () => {
		const envDir = await temporaryDirectory("restyle-env-");
		expect(DATA_DIR_ENV_VAR).toBe("RESTYLE_DATA_DIR");
		expect(
			resolveDataDir({
				argv: [],
				env: { RESTYLE_DATA_DIR: envDir },
				homeDir: "/home/unused",
			}),
		).toBe(envDir);
	});

	it("ignores an empty or whitespace environment value", async () => {
		const homeDir = await temporaryDirectory("restyle-home-");
		expect(
			resolveDataDir({
				argv: [],
				env: { [DATA_DIR_ENV_VAR]: "   " },
				homeDir,
			}),
		).toBe(join(homeDir, DEFAULT_DATA_DIR_NAME));
	});

	it.each([["--data-dir", "value"], ["--data-dir=value"]])(
		"accepts the %s flag form",
		async (flag) => {
			const cliDir = await temporaryDirectory("restyle-cli-");
			const argv =
				flag === "--data-dir=value" ? [`--data-dir=${cliDir}`] : [flag, cliDir];
			expect(resolveDataDir({ argv, env: {}, homeDir: "/home/unused" })).toBe(
				cliDir,
			);
		},
	);

	it("gives the CLI value precedence over the environment", async () => {
		const cliDir = await temporaryDirectory("restyle-cli-");
		const envDir = await temporaryDirectory("restyle-env-");
		expect(
			resolveDataDir({
				argv: ["--data-dir", cliDir],
				env: { [DATA_DIR_ENV_VAR]: envDir },
				homeDir: "/home/unused",
			}),
		).toBe(cliDir);
	});

	it("resolves relative paths against the working directory", () => {
		expect(
			resolveDataDir({
				argv: ["--data-dir", "relative-dir"],
				env: {},
				homeDir: "/home/unused",
			}),
		).toBe(join(process.cwd(), "relative-dir"));
	});

	it("rejects a flag without a value", () => {
		expect(() => parseDataDirFlag(["--data-dir"])).toThrow(/requires/);
		expect(() => parseDataDirFlag(["--data-dir", "--other"])).toThrow(
			/requires/,
		);
		expect(() => parseDataDirFlag(["--data-dir="])).toThrow(/requires/);
	});
});

describe("startCli", () => {
	it("starts storage and the watcher for the selected directory", async () => {
		const dataDir = await temporaryDirectory("restyle-cli-");
		const stderr = vi.fn();

		const result = await startCli(
			["--data-dir", dataDir],
			{},
			{ stderr },
			{ port: 0 },
		);

		expect(result.exitCode).toBe(0);
		expect(result.server?.dataDir).toBe(dataDir);
		expect((await readdir(dataDir)).sort()).toEqual([
			"history",
			"rules.json",
			"styles",
		]);
		expect(stderr).toHaveBeenCalledWith(expect.stringContaining(dataDir));

		await result.server?.close();
	});

	it("reports a startup failure with a non-zero exit code", async () => {
		const parent = await temporaryDirectory("restyle-cli-");
		const dataDir = join(parent, "not-a-directory");
		await writeFile(dataDir, "file", "utf8");
		const stderr = vi.fn();

		const result = await startCli(
			["--data-dir", dataDir],
			{},
			{ stderr },
			{ port: 0 },
		);

		expect(result.exitCode).toBe(1);
		expect(result.server).toBeUndefined();
		expect(stderr).toHaveBeenCalledWith(expect.stringContaining("failed"));
	});

	it("reports an invalid flag value as a startup failure", async () => {
		const stderr = vi.fn();
		const result = await startCli(["--data-dir"], {}, { stderr }, { port: 0 });

		expect(result.exitCode).toBe(1);
		expect(result.server).toBeUndefined();
	});

	it("wires committed writes so the watcher creates no extra revision", async () => {
		const dataDir = await temporaryDirectory("restyle-cli-");
		const externalEdits = vi.fn();
		const result = await startCli(
			["--data-dir", dataDir],
			{},
			{ stderr: vi.fn() },
			{ onExternalEdit: externalEdits, port: 0 },
		);
		const server = result.server;
		expect(server).toBeDefined();
		if (server === undefined) {
			return;
		}
		const storage = server.storage;
		expect(storage).toBeDefined();
		if (storage === undefined) {
			return;
		}

		const added = await storage.applyMutation((rules) => {
			const next = new Map(rules);
			next.set("cli-rule", {
				id: "cli-rule",
				name: "CLI rule",
				urlPattern: "https://example.com/*",
				patternType: "glob",
				css: "body { color: red; }",
				enabled: true,
				version: 1,
				updatedAt: 1_000,
				revisions: [{ version: 1, createdAt: 1_000 }],
			});
			return next;
		});
		expect(added.ok).toBe(true);

		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(externalEdits).not.toHaveBeenCalled();
		await waitFor(() => server.storage?.getRule("cli-rule") !== undefined);
		await server.close();
	});
});
