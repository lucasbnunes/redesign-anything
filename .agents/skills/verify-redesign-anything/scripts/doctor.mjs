#!/usr/bin/env node
/**
 * Read-only health check: is this checkout worth driving right now?
 *
 * Checks the build outputs, who owns the hardwired bridge port, the state of
 * any run this skill started, the fixture port, and the Chrome binary.
 * Never starts, stops, or writes anything.
 *
 * Usage: node doctor.mjs
 */
import fs from "node:fs";
import path from "node:path";
import {
	BRIDGE_PORT,
	FIXTURE_PORT,
	EXTENSION_DIST,
	MCP_SERVER_ENTRY,
	findChromeBinary,
	isAlive,
	loadState,
	portOwner,
	processCommandLine,
} from "./lib-state.mjs";

const checks = [];
function check(name, ok, detail, blocking = true) {
	checks.push({ name, ok, blocking, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
}

function main() {
	// 1. Build outputs.
	let manifest = null;
	try {
		manifest = JSON.parse(fs.readFileSync(path.join(EXTENSION_DIST, "manifest.json"), "utf8"));
		check(
			"extension-build",
			manifest.manifest_version === 3 && Array.isArray(manifest.content_scripts),
			{
				version: manifest.version,
				contentScripts: manifest.content_scripts?.flatMap((entry) => entry.js),
				background: manifest.background?.service_worker,
			},
		);
	} catch (error) {
		check("extension-build", false, `Cannot read manifest.json in ${EXTENSION_DIST}: ${error.message}`);
	}
	const serverEntryOk = fs.existsSync(MCP_SERVER_ENTRY) && fs.statSync(MCP_SERVER_ENTRY).size > 0;
	check("mcp-server-build", serverEntryOk, serverEntryOk ? MCP_SERVER_ENTRY : `Missing ${MCP_SERVER_ENTRY}. Run \`npm run build\`.`);

	// 2. Bridge port ownership.
	const bridgeOwner = portOwner(BRIDGE_PORT);
	if (bridgeOwner === null) {
		check("bridge-port", true, `Port ${BRIDGE_PORT} is free.`);
	} else {
		const state = loadState();
		const ours = state.leader?.pid === bridgeOwner && isAlive(bridgeOwner);
		const commandLine = processCommandLine(bridgeOwner) ?? "unknown command line";
		const isThisRepo = commandLine.includes("mcp-server") || commandLine.includes("redesign");
		if (ours) {
			check("bridge-port", true, `Port ${BRIDGE_PORT} owned by this skill's leader (PID ${bridgeOwner}).`);
		} else {
			check(
				"bridge-port",
				false,
				`Port ${BRIDGE_PORT} is owned by PID ${bridgeOwner}: ${commandLine}. ` +
					(isThisRepo
						? "It is another Redesign Anything MCP session (possibly the user's live one). Do NOT kill it and do NOT drive through it — its leader owns its own data directory, so rule calls from this run would mutate the wrong store. Ask the user before stopping it."
						: "Unknown process. Do NOT drive or kill it."),
			);
		}
	}

	// 3. Run state.
	const state = loadState();
	const leader = state.leader;
	if (leader) {
		const alive = isAlive(leader.pid);
		check("skill-leader", alive, {
			pid: leader.pid,
			alive,
			role: leader.role,
			dataDir: leader.dataDir,
		});
		if (leader.dataDir) {
			const rulesIndex = path.join(leader.dataDir, "rules.json");
			const hasRules = fs.existsSync(rulesIndex);
			check("data-dir", true, {
				dataDir: leader.dataDir,
				existingRulesIndex: hasRules ? rulesIndex : null,
				warn: hasRules
					? "rules.json already exists — this run reuses a previous run's rules."
					: undefined,
			}, false);
		}
	} else {
		check("skill-leader", true, "No leader started by this skill (server.mjs start not run yet).");
	}

	// 4. Fixture port.
	const fixtureOwner = portOwner(FIXTURE_PORT);
	const fixtureOurs = fixtureOwner !== null && state.fixture?.pid === fixtureOwner;
	check(
		"fixture-port",
		fixtureOwner === null || fixtureOurs,
		fixtureOwner === null
			? `Port ${FIXTURE_PORT} is free.`
			: fixtureOurs
				? `Port ${FIXTURE_PORT} owned by this skill's fixture server (PID ${fixtureOwner}).`
				: `Port ${FIXTURE_PORT} owned by PID ${fixtureOwner} (${processCommandLine(fixtureOwner) ?? "unknown"}). Refuse to start the fixture server.`,
	);

	// 5. Chrome.
	const chrome = findChromeBinary();
	check("chrome-binary", chrome !== null, chrome ?? "No chrome.exe found; set REDESIGN_VERIFY_CHROME.");

	const blocking = checks.filter((item) => item.blocking && !item.ok);
	const report = {
		ok: blocking.length === 0,
		verdict: blocking.length === 0 ? "ready to drive" : "blocked — resolve the failing checks first",
		checks,
	};
	process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
	process.exit(report.ok ? 0 : 1);
}

main();
