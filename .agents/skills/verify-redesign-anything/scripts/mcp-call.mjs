#!/usr/bin/env node
/**
 * One-shot MCP tool call against a Redesign Anything MCP server process.
 *
 * Spawns the repo's built server binary with the given --data-dir, performs a
 * full MCP handshake over stdio, calls one tool, prints the result as JSON,
 * and exits. When a leader already owns 127.0.0.1:43120 this process runs in
 * follower mode and forwards the call over /rpc — the same topology real MCP
 * clients produce.
 *
 * Usage:
 *   node mcp-call.mjs --data-dir <dir> <tool> ['<json arguments>']
 *                    [--out <file>] [--hold <ms>] [--pid-file <path>]
 *                    [--image-out <dir-or-file.png>]
 *
 * `--image-out` writes image blocks returned by a tool (for example
 * `capture_screenshot`) as decoded PNG files. Give a directory to keep the
 * skill's `capture-<stamp>.png` naming (or `<out-basename>-image-1.png` when
 * `--out` is also set), or a `.png` path for exactly one image. Without it the
 * image is decoded and measured but not written.
 *
 * Image base64 is never printed or saved inside the JSON: both the console
 * summary and the `--out` file replace `data` with `{ mimeType, bytes, savedTo }`.
 *
 * Exit codes: 0 tool result ok, 1 tool error / call failure, 2 usage/timeout.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
	fail,
	isAlive,
	killPid,
	loadState,
	MCP_SERVER_ENTRY,
} from "./lib-state.mjs";

const PROTOCOL_VERSION = "2025-06-18";
const CALL_TIMEOUT_MS = 20_000;

function parseArgv(argv) {
	const options = { positional: [] };
	for (let index = 0; index < argv.length; index += 1) {
		const item = argv[index];
		if (item.startsWith("--")) {
			const next = argv[index + 1];
			options[item] = next !== undefined && !next.startsWith("--") ? next : true;
			if (options[item] !== true) {
				index += 1;
			}
		} else {
			options.positional.push(item);
		}
	}
	return options;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function timestamp() {
	return new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
}

/** Decide where each returned image block should be written. */
function imageTargets(count, imageOut, out) {
	if (imageOut === undefined || imageOut === false) {
		return null;
	}

	let directory;
	let singleFile = null;
	if (typeof imageOut === "string" && /\.png$/i.test(imageOut)) {
		if (count > 1) {
			throw new Error("--image-out names one .png file but the tool returned several images");
		}
		singleFile = path.resolve(imageOut);
		directory = path.dirname(singleFile);
	} else if (typeof imageOut === "string") {
		directory = path.resolve(imageOut);
	} else {
		const state = loadState();
		if (!state.evidenceDir) {
			throw new Error(
				"--image-out without a path needs a recorded evidence directory; run `server.mjs start` first",
			);
		}
		directory = state.evidenceDir;
	}

	fs.mkdirSync(directory, { recursive: true });
	const base = out
		? path.basename(out).replace(/\.json$/i, "")
		: `capture-${timestamp()}`;
	const files = [];
	for (let index = 0; index < count; index += 1) {
		if (singleFile !== null) {
			files.push(singleFile);
		} else if (count === 1) {
			files.push(path.join(directory, `${base}.png`));
		} else {
			files.push(path.join(directory, `${base}-image-${index + 1}.png`));
		}
	}
	return files;
}

/**
 * Decode image content blocks, optionally save them, and strip base64.
 *
 * Returns the same shape with every image block reduced to
 * `{ type, mimeType, bytes, savedTo? }`, so neither the console nor the `--out`
 * JSON ever carries a base64 payload.
 */
function persistImages(result, options) {
	if (!Array.isArray(result)) {
		return result;
	}
	const blocks = result.filter(
		(block) => block && block.type === "image" && typeof block.data === "string",
	);
	if (blocks.length === 0) {
		return result;
	}

	const files = imageTargets(blocks.length, options.imageOut, options.out);
	const seen = [];
	let index = 0;
	for (const block of result) {
		if (!block || block.type !== "image" || typeof block.data !== "string") {
			continue;
		}
		const bytes = Buffer.from(block.data, "base64");
		if (bytes.length < PNG_SIGNATURE.length || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
			throw new Error("Image content is not a decodable PNG");
		}
		const savedTo = files ? files[index] : null;
		if (savedTo) {
			fs.writeFileSync(savedTo, bytes);
		}
		seen.push({
			mimeType: block.mimeType,
			bytes: bytes.length,
			...(savedTo ? { savedTo } : {}),
		});
		index += 1;
	}

	index = 0;
	return result.map((block) => {
		if (!block || block.type !== "image" || typeof block.data !== "string") {
			return block;
		}
		const image = seen[index];
		index += 1;
		return {
			type: "image",
			mimeType: image.mimeType,
			bytes: image.bytes,
			...(image.savedTo ? { savedTo: image.savedTo } : {}),
		};
	});
}

async function callTool({ dataDir, tool, args, holdMs, pidFile, out, imageOut }) {
	if (!dataDir) {
		process.stderr.write("Missing --data-dir <dir>\n");
		process.exit(2);
	}
	if (!fs.existsSync(MCP_SERVER_ENTRY)) {
		fail(`Missing build output: ${MCP_SERVER_ENTRY}. Run \`npm run build\` first.`);
	}

	const child = spawn(process.execPath, [MCP_SERVER_ENTRY, `--data-dir=${dataDir}`], {
		stdio: ["pipe", "pipe", "pipe"],
		windowsHide: true,
	});
	if (pidFile) {
		fs.writeFileSync(pidFile, `${child.pid}\n`);
	}

	let stdoutBuffer = "";
	let stderrBuffer = "";
	const pending = new Map();
	let nextId = 1;

	child.stdout.setEncoding("utf8");
	child.stdout.on("data", (chunk) => {
		stdoutBuffer += chunk;
		let newlineIndex = stdoutBuffer.indexOf("\n");
		while (newlineIndex !== -1) {
			const line = stdoutBuffer.slice(0, newlineIndex).trim();
			stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
			if (line.length > 0) {
				try {
					const message = JSON.parse(line);
					if (typeof message.id === "number" && pending.has(message.id)) {
						pending.get(message.id)(message);
						pending.delete(message.id);
					}
				} catch {
					// Not JSON — ignore.
				}
			}
			newlineIndex = stdoutBuffer.indexOf("\n");
		}
	});
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk) => {
		stderrBuffer += chunk;
	});

	function request(method, params) {
		const id = nextId;
		nextId += 1;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				pending.delete(id);
				reject(new Error(`timeout waiting for ${method} response`));
			}, CALL_TIMEOUT_MS);
			pending.set(id, (message) => {
				clearTimeout(timer);
				resolve(message);
			});
			child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
		});
	}

	function notify(method) {
		child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
	}

	const finish = (payload, exitCode) => {
		const text = `${JSON.stringify(payload, null, 2)}\n`;
		if (out) {
			try {
				fs.writeFileSync(out, text);
			} catch (error) {
				process.stderr.write(`Could not write --out file: ${error.message}\n`);
			}
		}
		process.stdout.write(text);
		child.removeAllListeners("exit");
		killPid(child.pid);
		process.exit(exitCode);
	};

	const overallTimer = setTimeout(() => {
		finish(
			{
				ok: false,
				error: "timeout",
				tool,
				stderr: stderrBuffer.slice(-4000),
			},
			2,
		);
	}, CALL_TIMEOUT_MS + 5_000);

	child.on("exit", (code) => {
		clearTimeout(overallTimer);
		finish(
			{
				ok: false,
				error: `server process exited early (code=${code})`,
				stderr: stderrBuffer.slice(-4000),
			},
			2,
		);
	});

	try {
		const init = await request("initialize", {
			protocolVersion: PROTOCOL_VERSION,
			capabilities: {},
			clientInfo: { name: "redesign-anything-verify", version: "1.0.0" },
		});
		if (init.error) {
			finish({ ok: false, error: "initialize rejected", detail: init.error }, 2);
		}
		notify("notifications/initialized");
		const response = await request("tools/call", {
			name: tool,
			...(args === undefined ? {} : { arguments: args }),
		});
		clearTimeout(overallTimer);
		child.removeAllListeners("exit");

		const result = response.result;
		const rawResult = result?.structuredContent ?? result?.content ?? null;
		let safeResult;
		try {
			safeResult = persistImages(rawResult, { imageOut, out });
		} catch (error) {
			finish(
				{ ok: false, tool, error: "image_save_failed", detail: error.message },
				1,
			);
			return;
		}
		const payload = {
			ok: Boolean(result) && !result.isError,
			tool,
			serverInfo: init.result?.serverInfo,
			result: safeResult,
			...(result?.isError ? { errorText: result.content?.[0]?.text } : {}),
		};

		if (holdMs) {
			await new Promise((resolve) => setTimeout(resolve, holdMs));
			child.removeAllListeners("exit");
			killPid(child.pid);
			await new Promise((resolve) => child.once("exit", resolve));
			payload.held = { ms: holdMs, pid: child.pid };
		} else {
			killPid(child.pid);
		}
		finish(payload, payload.ok ? 0 : 1);
	} catch (error) {
		clearTimeout(overallTimer);
		finish({ ok: false, error: error.message, stderr: stderrBuffer.slice(-4000) }, 2);
	}
}

const argv = parseArgv(process.argv.slice(2));
const [tool, argsJson] = argv.positional;
if (!tool) {
	process.stderr.write(
		"Usage: node mcp-call.mjs --data-dir <dir> <tool> ['<json args>'] [--args-file <path>] [--out <file>] [--image-out <dir-or-file.png>] [--hold <ms>] [--pid-file <path>]\n",
	);
	process.exit(2);
}
let args;
if (argv["--args-file"]) {
	try {
		const raw = fs.readFileSync(argv["--args-file"], "utf8").replace(/^\uFEFF/, "");
		args = JSON.parse(raw);
	} catch (error) {
		process.stderr.write(`Could not read --args-file: ${error.message}\n`);
		process.exit(2);
	}
} else if (argsJson !== undefined) {
	try {
		args = JSON.parse(argsJson);
	} catch (error) {
		process.stderr.write(`Invalid tool arguments JSON: ${error.message}\n`);
		process.exit(2);
	}
}

await callTool({
	dataDir: argv["--data-dir"],
	tool,
	args,
	holdMs: argv["--hold"] ? Number(argv["--hold"]) : 0,
	pidFile: argv["--pid-file"],
	out: argv["--out"],
	imageOut: argv["--image-out"],
});
