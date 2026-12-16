/**
 * Release packaging for the MCP server.
 *
 * Produces a self-contained `index.js` (every dependency bundled, Node
 * builtins external) and zips it as `redesign-anything-mcp-<version>.zip` so
 * consumers can unzip and run `node index.js` without an install step.
 *
 * Before zipping, the bundle is started in an isolated directory and must
 * answer an MCP initialize handshake and tools/list request. This catches
 * bundling gaps such as unresolvable dynamic imports or CJS builtin requires.
 */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import JSZip from "jszip";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(
	await readFile(join(packageRoot, "package.json"), "utf8"),
);
const releaseDir = join(packageRoot, "release");
const zipName = `redesign-anything-mcp-${packageJson.version}.zip`;

const stagingDir = await mkdtemp(join(tmpdir(), "redesign-anything-mcp-pack-"));
const dataDir = await mkdtemp(join(tmpdir(), "redesign-anything-mcp-data-"));
const bundlePath = join(stagingDir, "index.js");

try {
	await build({
		entryPoints: [join(packageRoot, "src/index.ts")],
		outfile: bundlePath,
		bundle: true,
		platform: "node",
		format: "esm",
		target: "node22",
		sourcemap: false,
		// `platform: "node"` keeps Node builtins external. No `external`
		// entry is configured, so every package dependency is bundled.
		// CJS dependencies (ws and friends) still call `require` for Node
		// builtins; provide a `require` backed by createRequire so those
		// calls resolve in the ESM output.
		banner: {
			js: [
				'import { createRequire as __createRequire } from "node:module";',
				"const require = __createRequire(import.meta.url);",
			].join("\n"),
		},
		logLevel: "warning",
	});

	await verifyBundle(bundlePath);

	const zip = new JSZip();
	zip.file("index.js", await readFile(bundlePath));
	const archive = await zip.generateAsync({
		type: "nodebuffer",
		compression: "DEFLATE",
		compressionOptions: { level: 9 },
	});

	const extracted = await JSZip.loadAsync(archive);
	const entries = Object.keys(extracted.files);
	if (entries.length !== 1 || entries[0] !== "index.js") {
		throw new Error(
			`Unexpected release archive contents: ${entries.join(", ") || "(empty)"}`,
		);
	}

	await mkdir(releaseDir, { recursive: true });
	const zipPath = join(releaseDir, zipName);
	await writeFile(zipPath, archive);
	console.log(`[release-pack] Wrote ${zipPath} (${archive.length} bytes)`);
} finally {
	await Promise.all([
		rm(stagingDir, { recursive: true, force: true }),
		rm(dataDir, { recursive: true, force: true }),
	]);
}

/**
 * Start the bundled server in the isolated staging directory and require a
 * successful MCP initialize + tools/list exchange.
 */
async function verifyBundle(entryPath) {
	const child = spawn(process.execPath, [entryPath, "--data-dir", dataDir], {
		cwd: dirname(entryPath),
		stdio: ["pipe", "pipe", "pipe"],
	});

	let stderr = "";
	let stdout = "";
	let exited = false;
	let settled = false;

	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk) => {
		stderr += chunk;
	});

	const exitPromise = new Promise((resolveExit) => {
		child.once("close", () => {
			exited = true;
			resolveExit();
		});
	});

	try {
		const tools = await new Promise((resolveResult, rejectResult) => {
			const timer = setTimeout(() => {
				rejectResult(
					new Error(
						`Timed out waiting for the bundled server handshake.\nstdout:\n${stdout}\nstderr:\n${stderr}`,
					),
				);
			}, 30_000);

			const settle = (fn, value) => {
				if (settled) {
					return;
				}
				settled = true;
				clearTimeout(timer);
				fn(value);
			};

			child.once("error", (error) => {
				settle(rejectResult, error);
			});

			child.once("close", (code, signal) => {
				settle(
					rejectResult,
					new Error(
						`Bundled server exited before completing the handshake (code=${code}, signal=${signal}).\nstdout:\n${stdout}\nstderr:\n${stderr}`,
					),
				);
			});

			let buffer = "";
			child.stdout.setEncoding("utf8");
			child.stdout.on("data", (chunk) => {
				stdout += chunk;
				buffer += chunk;
				for (;;) {
					const newline = buffer.indexOf("\n");
					if (newline === -1) {
						break;
					}
					const line = buffer.slice(0, newline).trim();
					buffer = buffer.slice(newline + 1);
					if (line.length === 0) {
						continue;
					}
					let message;
					try {
						message = JSON.parse(line);
					} catch {
						continue;
					}
					if (message.id === 1) {
						if (message.error !== undefined) {
							settle(
								rejectResult,
								new Error(
									`MCP initialize failed: ${JSON.stringify(message.error)}`,
								),
							);
							return;
						}
						if (message.result?.serverInfo?.name !== "redesign-anything") {
							settle(
								rejectResult,
								new Error(
									`Unexpected MCP initialize response: ${JSON.stringify(message)}`,
								),
							);
							return;
						}
						writeMessage(child, {
							jsonrpc: "2.0",
							method: "notifications/initialized",
						});
						writeMessage(child, {
							jsonrpc: "2.0",
							id: 2,
							method: "tools/list",
							params: {},
						});
					} else if (message.id === 2) {
						const listed = message.result?.tools;
						if (!Array.isArray(listed) || listed.length === 0) {
							settle(
								rejectResult,
								new Error(
									`MCP tools/list returned no tools: ${JSON.stringify(message)}`,
								),
							);
							return;
						}
						settle(
							resolveResult,
							listed.map((tool) => tool.name),
						);
					}
				}
			});

			writeMessage(child, {
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: {
					protocolVersion: "2025-06-18",
					capabilities: {},
					clientInfo: { name: "release-pack", version: packageJson.version },
				},
			});
		});

		console.log(
			`[release-pack] Verified bundled server handshake (${tools.length} tools: ${tools.join(", ")})`,
		);
	} finally {
		if (!exited) {
			child.kill();
			let killTimer;
			await Promise.race([
				exitPromise,
				new Promise((resolveTimeout) => {
					killTimer = setTimeout(resolveTimeout, 5_000);
				}),
			]);
			clearTimeout(killTimer);
			if (!exited) {
				child.kill("SIGKILL");
			}
		}
	}
}

function writeMessage(child, message) {
	child.stdin.write(`${JSON.stringify(message)}\n`);
}
