/**
 * Shared helpers for the verify-redesign-anything skill scripts.
 *
 * Everything here is dependency-free (Node built-ins only) so the skill runs
 * on any checkout with Node 22+.
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const SKILL_DIR = path.dirname(SCRIPTS_DIR);
export const REPO_ROOT = path.resolve(SKILL_DIR, "..", "..", "..");

/** The production loopback bridge port (hardwired in the app itself). */
export const BRIDGE_PORT = 43120;
/** Loopback port used by the local fixture page server. */
export const FIXTURE_PORT = 43121;
/** localStorage key used by the content script's zero-FOUC cache. */
export const CACHE_STORAGE_KEY = "__redesign_anything_cache__";

export const STATE_FILE = path.join(SKILL_DIR, "state.json");
export const EVIDENCE_DIR = path.join(SKILL_DIR, "evidence");
export const EXTENSION_DIST = path.join(REPO_ROOT, "packages", "extension", "dist");
export const MCP_SERVER_ENTRY = path.join(
	REPO_ROOT,
	"packages",
	"mcp-server",
	"dist",
	"index.js",
);
export const FIXTURES_DIR = path.join(SKILL_DIR, "fixtures");
export const FIXTURE_PAGE_URL = `http://127.0.0.1:${FIXTURE_PORT}/page.html`;

export function loadState() {
	try {
		return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
	} catch {
		return {};
	}
}

export function saveState(state) {
	fs.writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
}

export function newRunId() {
	const now = new Date();
	const pad = (value) => String(value).padStart(2, "0");
	return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

/** Create (and return) the evidence directory for a run id. */
export function evidenceDir(runId) {
	const dir = path.join(EVIDENCE_DIR, runId);
	fs.mkdirSync(dir, { recursive: true });
	return dir;
}

/** Whether a process id is alive (signal 0 probe). */
export function isAlive(pid) {
	if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
		return false;
	}
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code === "EPERM";
	}
}

/** Unconditionally terminate a process by id. */
export function killPid(pid) {
	try {
		process.kill(pid, "SIGKILL");
		return true;
	} catch {
		return false;
	}
}

export function waitUntilDead(pid, timeoutMs = 5000) {
	const deadline = Date.now() + timeoutMs;
	return (async () => {
		while (Date.now() < deadline) {
			if (!isAlive(pid)) {
				return true;
			}
			await sleep(100);
		}
		return !isAlive(pid);
	})();
}

/** Non-blocking sleep (must be awaited; never blocks the event loop). */
export function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Return the PID that LISTENS on a loopback TCP port, or null.
 *
 * Parses `netstat -ano -p tcp` output; a single parse failure returns null
 * instead of throwing so callers can degrade gracefully.
 */
export function portOwner(port) {
	let output;
	try {
		output = execFileSync("netstat", ["-ano", "-p", "tcp"], {
			encoding: "utf8",
			windowsHide: true,
		});
	} catch {
		return null;
	}
	const suffix = `:${port}`;
	for (const line of output.split(/\r?\n/)) {
		const columns = line.trim().split(/\s+/);
		if (columns.length < 5 || columns[0] !== "TCP") {
			continue;
		}
		const local = columns[1];
		const state = columns[3];
		if (state === "LISTENING" && (local === suffix || local.endsWith(suffix))) {
			const pid = Number(columns[4]);
			return Number.isInteger(pid) ? pid : null;
		}
	}
	return null;
}

/** Best-effort command line for a PID, for diagnostics only. */
export function processCommandLine(pid) {
	try {
		return execFileSync(
			"powershell.exe",
			[
				"-NoProfile",
				"-Command",
				`(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
			],
			{ encoding: "utf8", windowsHide: true, timeout: 15_000 },
		).trim();
	} catch {
		return undefined;
	}
}

/**
 * Locate a Chrome/Chromium binary that still honors `--load-extension`.
 *
 * Branded Google Chrome ignores `--load-extension` since v137, so Playwright's
 * Chromium builds are preferred. `REDESIGN_VERIFY_CHROME` always wins.
 */
export function findChromeBinary() {
	const candidates = [process.env.REDESIGN_VERIFY_CHROME].filter(Boolean);

	// Playwright's cached Chromium builds, newest version directory first.
	const playwrightRoot = path.join(os.homedir(), "AppData", "Local", "ms-playwright");
	try {
		const versions = fs
			.readdirSync(playwrightRoot)
			.filter((entry) => /^chromium-\d+$/.test(entry))
			.sort((a, b) => Number(b.slice("chromium-".length)) - Number(a.slice("chromium-".length)));
		for (const version of versions) {
			for (const sub of ["chrome-win64", "chrome-win"]) {
				candidates.push(path.join(playwrightRoot, version, sub, "chrome.exe"));
			}
		}
	} catch {
		// No playwright cache.
	}

	candidates.push(
		"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
		"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
		path.join(os.homedir(), "AppData", "Local", "Google", "Chrome", "Application", "chrome.exe"),
	);
	for (const candidate of candidates) {
		try {
			fs.accessSync(candidate);
			return candidate;
		} catch {
			// keep looking
		}
	}
	return null;
}

/** Absolute, forward-slash-free path of the built unpacked extension. */
export function extensionDistPath() {
	return EXTENSION_DIST;
}

/** Default disposable data directory for a run. */
export function defaultDataDir(runId) {
	return path.join(os.tmpdir(), `redesign-verify-${runId}`, "data");
}

export function fail(message, extra = {}) {
	process.stderr.write(`${message}\n`);
	process.stdout.write(`${JSON.stringify({ ok: false, error: message, ...extra }, null, 2)}\n`);
	process.exit(1);
}
