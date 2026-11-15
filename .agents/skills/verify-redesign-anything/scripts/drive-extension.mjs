#!/usr/bin/env node
/**
 * Launch Chrome with the built Redesign Anything extension and drive pages
 * over the DevTools protocol (no Playwright dependency needed).
 *
 * Usage:
 *   node drive-extension.mjs launch
 *   node drive-extension.mjs open   --url <url>
 *   node drive-extension.mjs eval   --target <id> --expression '<js>'
 *   node drive-extension.mjs probe  --target <id> [--out <file>]
 *   node drive-extension.mjs screenshot --target <id> --file <path.png>
 *   node drive-extension.mjs targets
 *   node drive-extension.mjs stop
 *
 * `probe` is the standard read: injected style tags, computed color of the
 * `[data-probe]` element, and the zero-FOUC localStorage cache summary.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	CACHE_STORAGE_KEY,
	evidenceDir,
	extensionDistPath,
	fail,
	findChromeBinary,
	isAlive,
	killPid,
	loadState,
	newRunId,
	saveState,
	sleep,
	waitUntilDead,
} from "./lib-state.mjs";

/** Minimal DevTools-protocol client over Node's native WebSocket. */
class Cdp {
	constructor(url) {
		this.url = url;
		this.nextId = 1;
		this.pending = new Map();
		this.ws = new WebSocket(url);
		this.ws.addEventListener("message", (event) => {
			const message = JSON.parse(event.data);
			if (typeof message.id === "number" && this.pending.has(message.id)) {
				const entry = this.pending.get(message.id);
				clearTimeout(entry.timer);
				this.pending.delete(message.id);
				if (message.error) {
					entry.reject(new Error(`${message.error.message} (${message.error.code ?? ""})`));
				} else {
					entry.resolve(message.result);
				}
			}
		});
		this.opened = new Promise((resolve, reject) => {
			this.ws.addEventListener("open", resolve);
			this.ws.addEventListener("error", () => reject(new Error(`WebSocket error for ${url}`)));
		});
	}

	async send(method, params = {}) {
		await this.opened;
		const id = this.nextId;
		this.nextId += 1;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`timeout waiting for ${method}`));
			}, 15_000);
			this.pending.set(id, { resolve, reject, timer });
			this.ws.send(JSON.stringify({ id, method, params }));
		});
	}

	close() {
		try {
			this.ws.close();
		} catch {
			// ignore
		}
	}
}

async function httpJson(url, method = "GET") {
	const response = await fetch(url, { method });
	if (!response.ok) {
		throw new Error(`${method} ${url} -> ${response.status}`);
	}
	return response.json();
}

async function debugTargets(state) {
	const list = await httpJson(`http://127.0.0.1:${state.chrome.port}/json/list`);
	return list.filter((target) => target.type === "page");
}

async function allTargets(state) {
	return httpJson(`http://127.0.0.1:${state.chrome.port}/json/list`);
}

async function withTargetSession(state, targetId, fn) {
	const targets = await allTargets(state);
	const target = targets.find((item) => item.id === targetId);
	if (!target) {
		throw new Error(
			`Target ${targetId} not found. Open targets: ${targets.map((item) => `${item.id} ${item.url}`).join("; ") || "none"}`,
		);
	}
	const cdp = new Cdp(target.webSocketDebuggerUrl);
	try {
		return await fn(cdp);
	} finally {
		cdp.close();
	}
}

async function launch() {
	const state = loadState();
	if (state.chrome && isAlive(state.chrome.pid)) {
		process.stderr.write(`Chrome already running from this skill (PID ${state.chrome.pid}).\n`);
		process.stdout.write(`${JSON.stringify({ ok: true, ...state.chrome, reused: true }, null, 2)}\n`);
		return;
	}
	const chrome = findChromeBinary();
	if (!chrome) {
		fail(
			"No Chrome binary found. Set REDESIGN_VERIFY_CHROME to a chrome.exe path and retry.",
		);
	}
	if (!fs.existsSync(path.join(extensionDistPath(), "manifest.json"))) {
		fail(
			`Missing extension build: ${extensionDistPath()}. Run \`npm run build\` first.`,
		);
	}

	const runId = state.runId ?? newRunId();
	const profileDir = path.join(os.tmpdir(), `redesign-verify-${runId}`, "chrome-profile");
	fs.mkdirSync(profileDir, { recursive: true });

	const child = spawn(
		chrome,
		[
			"--headless=new",
			`--user-data-dir=${profileDir}`,
			`--load-extension=${extensionDistPath()}`,
			"--remote-debugging-port=0",
			"--no-first-run",
			"--no-default-browser-check",
			"--disable-background-networking",
			"about:blank",
		],
		{
			// detached: true keeps Chrome alive after this helper exits, so later
			// helper commands can keep driving the same browser instance.
			detached: true,
			stdio: ["ignore", "ignore", "pipe"],
			windowsHide: true,
		},
	);

	let stderr = "";
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk) => {
		stderr += chunk;
	});

	const deadline = Date.now() + 20_000;
	let match = null;
	while (Date.now() < deadline && !match) {
		match = /DevTools listening on (ws:\/\/\S+)/.exec(stderr);
		if (!match) {
			if (child.exitCode !== null) {
				fail(`Chrome exited during launch (code=${child.exitCode}).\n${stderr.slice(-2000)}`);
			}
			await sleep(150);
		}
	}
	if (!match) {
		killPid(child.pid);
		fail(`Chrome did not report a DevTools endpoint.\n${stderr.slice(-2000)}`);
	}

	const browserWs = match[1];
	const debugPort = Number(/:(\d+)\//.exec(browserWs)?.[1]);
	// Wait for the target list to answer (Chrome is fully up at that point).
	let ready = false;
	for (let attempt = 0; attempt < 50 && !ready; attempt += 1) {
		try {
			await httpJson(`http://127.0.0.1:${debugPort}/json/list`);
			ready = true;
		} catch {
			await sleep(200);
		}
	}
	if (!ready) {
		killPid(child.pid);
		fail("Chrome DevTools endpoint never answered /json/list.");
	}

	const next = { ...state, runId };
	next.chrome = {
		pid: child.pid,
		port: debugPort,
		browserWs,
		profileDir,
		launchedAt: new Date().toISOString(),
	};
	next.evidenceDir = evidenceDir(runId);
	saveState(next);
	process.stdout.write(
		`${JSON.stringify({ ok: true, pid: child.pid, debugPort, browserWs, profileDir }, null, 2)}\n`,
	);
	process.exit(0); // Chrome's stderr pipe would otherwise keep this process alive
}

async function open(url) {
	const state = loadState();
	if (!state.chrome || !isAlive(state.chrome.pid)) {
		fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
	}
	// /json/new requires PUT on modern Chrome; it reliably creates the tab but
	// does not always honor the url param, so navigate over CDP afterwards.
	const target = await httpJson(
		`http://127.0.0.1:${state.chrome.port}/json/new?${new URLSearchParams({ url: "about:blank" })}`,
		"PUT",
	);
	const targetId = target.id;
	await withTargetSession(state, targetId, async (cdp) => {
		await cdp.send("Page.enable");
		await cdp.send("Page.navigate", { url });
	});
	// Wait until the target reports the requested URL (or a document load
	// finished) so the caller can probe immediately.
	const deadline = Date.now() + 15_000;
	while (Date.now() < deadline) {
		const current = (await debugTargets(state)).find((item) => item.id === targetId);
		if (current && current.url.startsWith(url)) {
			break;
		}
		await sleep(200);
	}
	process.stdout.write(
		`${JSON.stringify({ ok: true, targetId, url }, null, 2)}\n`,
	);
}

const PROBE_SCRIPT = `(() => {
  const styles = [...document.querySelectorAll("style[data-redesign-id]")].map((s) => ({
    id: s.getAttribute("data-redesign-id"),
    cssLength: (s.textContent || "").length,
  }));
  const probe = document.querySelector("[data-probe]");
  const probeColor = probe ? getComputedStyle(probe).color : null;
  let cache = null;
  try {
    const raw = localStorage.getItem(${JSON.stringify(CACHE_STORAGE_KEY)});
    if (raw) {
      const parsed = JSON.parse(raw);
      cache = {
        cacheVersion: parsed.cacheVersion,
        origin: parsed.origin,
        paused: parsed.paused,
        ruleIds: Array.isArray(parsed.rules) ? parsed.rules.map((r) => r.id) : null,
      };
    }
  } catch {}
  return { url: location.href, styles, probeColor, cache };
})()`;

async function evaluate(state, targetId, expression) {
	return withTargetSession(state, targetId, async (cdp) => {
		const result = await cdp.send("Runtime.evaluate", {
			expression,
			returnByValue: true,
			awaitPromise: true,
		});
		if (result.exceptionDetails) {
			const description = result.exceptionDetails.exception?.description
				?? result.exceptionDetails.text;
			throw new Error(`Page evaluation failed: ${description}`);
		}
		return result.result.value;
	});
}

async function reloadTarget(state, targetId) {
	await withTargetSession(state, targetId, async (cdp) => {
		await cdp.send("Page.enable");
		await cdp.send("Page.reload", { ignoreCache: false });
	});
	// Give the content script time to run at document_start and reconcile.
	await sleep(1200);
	process.stdout.write(`${JSON.stringify({ ok: true, targetId, reloaded: true }, null, 2)}\n`);
}

async function screenshot(state, targetId, file) {
	const data = await withTargetSession(state, targetId, async (cdp) =>
		cdp.send("Page.captureScreenshot", { format: "png" }));
	fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
	fs.writeFileSync(file, Buffer.from(data.data, "base64"));
	process.stdout.write(`${JSON.stringify({ ok: true, file }, null, 2)}\n`);
}

async function stop() {
	const state = loadState();
	if (state.chrome) {
		const { pid, profileDir } = state.chrome;
		if (isAlive(pid)) {
			killPid(pid);
			await waitUntilDead(pid);
			await sleep(1000); // let Chrome's child processes tear down
		}
		try {
			fs.rmSync(profileDir, { recursive: true, force: true });
		} catch {
			// Profile cleanup is best-effort.
		}
		const stopped = { pid };
		delete state.chrome;
		saveState(state);
		process.stdout.write(`${JSON.stringify({ ok: true, stopped }, null, 2)}\n`);
	} else {
		process.stdout.write(`${JSON.stringify({ ok: true, stopped: null }, null, 2)}\n`);
	}
}

const args = process.argv.slice(2);
const command = args[0];
const rest = args.slice(1);
const argv = {};
for (let index = 0; index < rest.length; index += 1) {
	if (rest[index].startsWith("--")) {
		argv[rest[index]] = rest[index + 1]?.startsWith("--") ? true : rest[index + 1];
		if (argv[rest[index]] !== true) index += 1;
	}
}

try {
	switch (command) {
		case "launch":
			await launch();
			break;
		case "open":
			await open(argv["--url"]);
			break;
		case "eval": {
			const state = loadState();
			if (!state.chrome || !isAlive(state.chrome.pid)) {
				fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
			}
			const value = await evaluate(state, argv["--target"], argv["--expression"]);
			process.stdout.write(`${JSON.stringify({ ok: true, value }, null, 2)}\n`);
			break;
		}
		case "probe": {
			const state = loadState();
			if (!state.chrome || !isAlive(state.chrome.pid)) {
				fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
			}
			const value = await evaluate(state, argv["--target"], PROBE_SCRIPT);
			const payload = { ok: true, probe: value };
			const text = `${JSON.stringify(payload, null, 2)}\n`;
			if (argv["--out"]) {
				fs.writeFileSync(argv["--out"], text);
			}
			process.stdout.write(text);
			break;
		}
		case "reload": {
			const state = loadState();
			if (!state.chrome || !isAlive(state.chrome.pid)) {
				fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
			}
			await reloadTarget(state, argv["--target"]);
			break;
		}
		case "screenshot": {
			const state = loadState();
			if (!state.chrome || !isAlive(state.chrome.pid)) {
				fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
			}
			await screenshot(state, argv["--target"], argv["--file"]);
			break;
		}
		case "targets": {
			const state = loadState();
			if (!state.chrome || !isAlive(state.chrome.pid)) {
				fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
			}
			const targets = await allTargets(state);
			process.stdout.write(
				`${JSON.stringify(
					{ ok: true, targets: targets.map((item) => ({ id: item.id, type: item.type, url: item.url, title: item.title })) },
					null,
					2,
				)}\n`,
			);
			break;
		}
		case "stop":
			await stop();
			break;
		default:
			process.stderr.write(
				"Usage: node drive-extension.mjs launch|open|eval|probe|screenshot|targets|stop\n",
			);
			process.exit(2);
	}
} catch (error) {
	process.stderr.write(`${error.message}\n`);
	process.exit(1);
}
