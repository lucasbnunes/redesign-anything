#!/usr/bin/env node
/**
 * Start / stop / status for the Redesign Anything MCP server (leader).
 *
 * The server binary is the repo's own build (packages/mcp-server/dist/index.js)
 * started with a disposable --data-dir, exactly as an MCP client would launch
 * it. The first process binds 127.0.0.1:43120 and becomes the leader.
 *
 * Usage:
 *   node server.mjs start [--data-dir <dir>]
 *   node server.mjs stop
 *   node server.mjs status
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
	BRIDGE_PORT,
	defaultDataDir,
	evidenceDir,
	fail,
	isAlive,
	killPid,
	loadState,
	MCP_SERVER_ENTRY,
	newRunId,
	portOwner,
	processCommandLine,
	saveState,
	sleep,
	waitUntilDead,
} from "./lib-state.mjs";

const START_READY_PATTERN = "Redesign Anything MCP server storage:";

function checkPortFree() {
	const owner = portOwner(BRIDGE_PORT);
	if (owner !== null) {
		fail(
			`Port ${BRIDGE_PORT} is already owned by PID ${owner}; refusing to start. ` +
				"Do NOT kill it yourself. It is either the user's live Redesign Anything " +
				"MCP session or another verification run. Ask the user, or run " +
				"`node server.mjs status`.",
			{ owner, commandLine: processCommandLine(owner) },
		);
	}
}

async function start(argv) {
	const state = loadState();
	if (state.leader && isAlive(state.leader.pid)) {
		fail(
			`A leader from this skill is already running (PID ${state.leader.pid}). Run \`node server.mjs stop\` first.`,
			state.leader,
		);
	}

	if (!fs.existsSync(MCP_SERVER_ENTRY)) {
		fail(
			`Missing build output: ${MCP_SERVER_ENTRY}. Run \`npm run build\` from the repository root first.`,
		);
	}

	const runId = state.runId ?? newRunId();
	const dataDir = argv["--data-dir"] ?? defaultDataDir(runId);
	const evidence = evidenceDir(runId);

	checkPortFree();
	fs.mkdirSync(dataDir, { recursive: true });

	const logFile = path.join(evidence, "server-stdio.log");
	const logStream = fs.createWriteStream(logFile, { flags: "a" });
	logStream.on("error", () => {});
	const child = spawn(
		process.execPath,
		[MCP_SERVER_ENTRY, `--data-dir=${dataDir}`],
		{
			// detached: true keeps the server alive after this helper exits — the
			// calling harness may kill its own process tree when a command ends.
			detached: true,
			stdio: ["ignore", "pipe", "pipe"],
			windowsHide: true,
		},
	);
	child.stdout.pipe(logStream, { end: false });
	child.stderr.pipe(logStream, { end: false });
	child.unref();

	// Wait for the documented startup line on stderr.
	const deadline = Date.now() + 15_000;
	const startedAt = Date.now();
	let ready = false;
	let buffer = "";
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk) => {
		buffer += chunk;
	});
	while (Date.now() < deadline) {
		if (process.env.REDESIGN_VERIFY_TRACE) {
			process.stdout.write(
				`[trace] t=${Date.now() - startedAt}ms bufLen=${buffer.length} exitCode=${child.exitCode} pidAlive=${child.pid ? true : false}\n`,
			);
		}
		if (buffer.includes(START_READY_PATTERN)) {
			ready = true;
			break;
		}
		if (child.exitCode !== null) {
			break;
		}
		await sleep(100);
	}

	if (!ready || child.exitCode !== null) {
		logStream.end();
		if (child.exitCode === null) {
			killPid(child.pid);
		}
		fail(
			`MCP server did not report startup within 15s (exitCode=${child.exitCode}, pid=${child.pid}, spawnfile=${child.spawnfile}, args=${JSON.stringify(child.spawnargs)}, stderrBuffer=${JSON.stringify(buffer.slice(-2000))}). See ${logFile}`,
		);
	}
	sleep(300); // give the bridge a moment to bind

	const owner = portOwner(BRIDGE_PORT);
	const role =
		owner === child.pid
			? "leader"
			: owner
				? `follower (port ${BRIDGE_PORT} owned by PID ${owner})`
				: "unknown";

	state.runId = runId;
	state.evidenceDir = evidence;
	state.dataDir = dataDir;
	state.leader = {
		pid: child.pid,
		role,
		dataDir,
		startedAt: new Date().toISOString(),
	};
	saveState(state);
	logStream.end();

	process.stdout.write(
		`${JSON.stringify(
			{
				ok: true,
				runId,
				pid: child.pid,
				role,
				dataDir,
				log: logFile,
				evidenceDir: evidence,
			},
			null,
			2,
		)}\n`,
	);
	process.exit(0); // stdio pipes to the unref'd child would otherwise hold the loop open
}

async function stop() {
	const state = loadState();
	let stopped = null;
	if (state.leader) {
		const { pid } = state.leader;
		if (isAlive(pid)) {
			killPid(pid);
			await waitUntilDead(pid);
		}
		stopped = { pid, was: state.leader };
		delete state.leader;
	}

	// A run id survives a leader restart (failover needs it), but not the end
	// of a run. Fixture or Chrome entries still present mean the run is alive.
	if (!state.chrome && !state.fixture) {
		delete state.runId;
		delete state.evidenceDir;
		delete state.dataDir;
	}
	saveState(state);
	process.stdout.write(`${JSON.stringify({ ok: true, stopped }, null, 2)}\n`);
	process.exit(0);
}

function status() {
	const state = loadState();
	const leader = state.leader
		? { ...state.leader, alive: isAlive(state.leader.pid) }
		: null;
	const owner = portOwner(BRIDGE_PORT);
	process.stdout.write(
		`${JSON.stringify(
			{
				ok: true,
				state,
				leaderAlive: leader?.alive ?? false,
				bridgePortOwner: owner,
				bridgePortOwnerCommand: owner ? processCommandLine(owner) : null,
			},
			null,
			2,
		)}\n`,
	);
}

const [command, ...rest] = process.argv.slice(2);
const argv = {};
for (let index = 0; index < rest.length; index += 1) {
	if (rest[index].startsWith("--")) {
		argv[rest[index]] = rest[index + 1]?.startsWith("--") ? true : rest[index + 1];
		index += 1;
	}
}

if (command === "start") {
	await start(argv);
} else if (command === "stop") {
	await stop();
} else if (command === "status") {
	status();
} else {
	process.stderr.write("Usage: node server.mjs start|stop|status [--data-dir <dir>]\n");
	process.exit(2);
}
