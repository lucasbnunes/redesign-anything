#!/usr/bin/env node
/**
 * Static server for the local fixture pages (content scripts match http/https
 * only, so verification needs a real loopback origin).
 *
 * Usage:
 *   node fixture-server.mjs start [--port <port>] [--root <dir>]
 *   node fixture-server.mjs stop
 *   node fixture-server.mjs status
 *   node fixture-server.mjs --serve  (internal; runs the actual server)
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	FIXTURE_PORT,
	FIXTURES_DIR,
	isAlive,
	killPid,
	loadState,
	portOwner,
	processCommandLine,
	saveState,
	sleep,
} from "./lib-state.mjs";

const THIS_FILE = fileURLToPath(import.meta.url);

const MIME_TYPES = {
	".html": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".json": "application/json",
	".png": "image/png",
	".svg": "image/svg+xml",
	".txt": "text/plain; charset=utf-8",
};

async function serve(port, root) {
	const server = http.createServer((request, response) => {
		let urlPath = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
		if (urlPath === "/" || urlPath === "") {
			urlPath = "/page.html";
		}
		const filePath = path.normalize(path.join(root, urlPath));
		if (!filePath.startsWith(path.normalize(root))) {
			response.writeHead(403).end();
			return;
		}
		fs.readFile(filePath, (error, data) => {
			if (error) {
				response.writeHead(404).end("not found");
				return;
			}
			response.writeHead(200, {
				"content-type": MIME_TYPES[path.extname(filePath)] ?? "application/octet-stream",
				"cache-control": "no-store",
			});
			response.end(data);
		});
	});
	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, "127.0.0.1", resolve);
	});
	process.stderr.write(`fixture server listening on http://127.0.0.1:${port}\n`);
}

async function start(argv) {
	const state = loadState();
	if (state.fixture && isAlive(state.fixture.pid)) {
		process.stderr.write(`Fixture server already running (PID ${state.fixture.pid}).\n`);
		process.stdout.write(`${JSON.stringify({ ok: true, ...state.fixture, reused: true }, null, 2)}\n`);
		return;
	}
	const port = Number(argv["--port"] ?? FIXTURE_PORT);
	const root = argv["--root"] ?? FIXTURES_DIR;
	const owner = portOwner(port);
	if (owner !== null) {
		process.stderr.write(
			`Port ${port} already owned by PID ${owner} (${processCommandLine(owner) ?? "unknown"}). ` +
				"Refusing to start; it is either another verification run or an unrelated service.\n",
		);
		process.exit(1);
	}

	const child = spawn(
		process.execPath,
		[THIS_FILE, "--serve", "--port", String(port), "--root", root],
		{ stdio: "ignore", detached: true, windowsHide: true },
	);
	child.unref();
	await sleep(400);
	if (!isAlive(child.pid)) {
		process.stderr.write("Fixture server exited immediately.\n");
		process.exit(1);
	}
	state.fixture = { pid: child.pid, port, root };
	saveState(state);
	process.stdout.write(
		`${JSON.stringify({ ok: true, pid: child.pid, port, root }, null, 2)}\n`,
	);
}

function stop() {
	const state = loadState();
	if (state.fixture) {
		if (isAlive(state.fixture.pid)) {
			killPid(state.fixture.pid);
		}
		const stopped = state.fixture;
		delete state.fixture;
		saveState(state);
		process.stdout.write(`${JSON.stringify({ ok: true, stopped }, null, 2)}\n`);
	} else {
		process.stdout.write(`${JSON.stringify({ ok: true, stopped: null }, null, 2)}\n`);
	}
}

const args = process.argv.slice(2);
const command = args[0];

if (args.includes("--serve")) {
	const portIndex = args.indexOf("--port");
	const rootIndex = args.indexOf("--root");
	await serve(
		portIndex !== -1 ? Number(args[portIndex + 1]) : FIXTURE_PORT,
		rootIndex !== -1 ? args[rootIndex + 1] : FIXTURES_DIR,
	);
} else if (command === "start") {
	const argv = {};
	for (let index = 1; index < args.length; index += 1) {
		if (args[index].startsWith("--")) {
			argv[args[index]] = args[index + 1]?.startsWith("--") ? true : args[index + 1];
			if (argv[args[index]] !== true) index += 1;
		}
	}
	await start(argv);
} else if (command === "stop") {
	stop();
} else if (command === "status") {
	const state = loadState();
	const fixture = state.fixture ? { ...state.fixture, alive: isAlive(state.fixture.pid) } : null;
	process.stdout.write(`${JSON.stringify({ ok: true, fixture }, null, 2)}\n`);
} else {
	process.stderr.write("Usage: node fixture-server.mjs start|stop|status\n");
	process.exit(2);
}
