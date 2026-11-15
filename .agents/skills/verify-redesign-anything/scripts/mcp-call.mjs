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
 *
 * Exit codes: 0 tool result ok, 1 tool error / call failure, 2 usage/timeout.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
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

async function callTool({ dataDir, tool, args, holdMs, pidFile, out }) {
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
		const payload = {
			ok: Boolean(result) && !result.isError,
			tool,
			serverInfo: init.result?.serverInfo,
			...(result?.structuredContent
				? { result: result.structuredContent }
				: { result: result?.content ?? null }),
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
		"Usage: node mcp-call.mjs --data-dir <dir> <tool> ['<json args>'] [--args-file <path>] [--out <file>] [--hold <ms>] [--pid-file <path>]\n",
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
});
