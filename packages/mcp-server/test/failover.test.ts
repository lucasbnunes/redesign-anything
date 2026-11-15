import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultElectionJitterMs } from "../src/coordinator.js";
import type { RuleServerHandle } from "../src/index.js";
import { startRuleServer } from "../src/index.js";
import { getFreePort, waitFor } from "./helpers.js";

const handles: RuleServerHandle[] = [];
const directories: string[] = [];

afterEach(async () => {
	for (const handle of handles.splice(0)) {
		await handle.close();
	}
	for (const directory of directories.splice(0)) {
		await rm(directory, { recursive: true, force: true });
	}
});

async function createDataDir(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "redesign-failover-"));
	directories.push(directory);
	return directory;
}

async function start(
	options: Parameters<typeof startRuleServer>[0],
): Promise<RuleServerHandle> {
	const handle = await startRuleServer(options);
	handles.push(handle);
	return handle;
}

const createInput = {
	id: "failover-rule",
	name: "Failover rule",
	urlPattern: "https://example.com/*",
	patternType: "glob" as const,
	css: "body { color: red; }",
};

describe("leader election", () => {
	it("uses a 50-200 ms jitter", () => {
		for (let index = 0; index < 200; index += 1) {
			const delay = defaultElectionJitterMs();
			expect(delay).toBeGreaterThanOrEqual(50);
			expect(delay).toBeLessThanOrEqual(200);
		}
	});

	it("selects follower mode only for EADDRINUSE", async () => {
		const port = await getFreePort();
		const dataDir = await createDataDir();
		const leader = await start({ dataDir, port });
		expect(leader.role).toBe("leader");
		expect(leader.storage).toBeDefined();

		const follower = await start({ dataDir, port });
		expect(follower.role).toBe("follower");
		expect(follower.storage).toBeUndefined();
		expect(follower.watcher).toBeUndefined();
		await waitFor(() => follower.followerConnected);
	});
});

describe("follower forwarding and failover", () => {
	it("forwards operations, survives idle leader loss, and re-elects one leader", async () => {
		const port = await getFreePort();
		const dataDir = await createDataDir();
		const leader = await start({
			dataDir,
			port,
			debounceMs: 20,
			electionJitterMs: () => 60,
		});
		expect(leader.role).toBe("leader");

		const created = await leader.application.upsertRule(createInput);

		const first = await start({
			dataDir,
			port,
			electionJitterMs: () => 60,
		});
		const second = await start({
			dataDir,
			port,
			electionJitterMs: () => 60,
		});
		expect(first.role).toBe("follower");
		expect(second.role).toBe("follower");
		await waitFor(() => first.followerConnected && second.followerConnected);

		// Forwarded reads return the leader's committed record.
		expect(await first.application.getRule({ id: created.id })).toEqual(
			created,
		);
		expect(await first.application.listRules({})).toEqual([
			{
				id: created.id,
				updatedAt: created.updatedAt,
				version: created.version,
			},
		]);
		await expect(
			second.application.getRule({ id: "missing" }),
		).rejects.toMatchObject({ code: "rule_not_found" });

		// A forwarded read never rewrites follower disk state; followers hold
		// no store at all.
		const indexBefore = await readFile(join(dataDir, "rules.json"), "utf8");
		await second.application.listRules({ includeDisabled: true });
		expect(await readFile(join(dataDir, "rules.json"), "utf8")).toBe(
			indexBefore,
		);
		expect(first.storage).toBeUndefined();
		expect(second.storage).toBeUndefined();

		// Leader exits while both followers are idle.
		await leader.close();
		await waitFor(
			() =>
				[first, second].filter((handle) => handle.role === "leader").length ===
				1,
			5_000,
		);

		const winner = [first, second].find((handle) => handle.role === "leader");
		expect(winner).toBeDefined();
		if (winner === undefined) {
			return;
		}
		const loser = first === winner ? second : first;

		// The single winner reloaded the shared store and started watching.
		expect(winner.storage).toBeDefined();
		expect(winner.watcher).toBeDefined();
		expect(winner.storage?.getRule(created.id)).toEqual(created);

		// The loser returns to follower mode and reconnects to the winner.
		expect(loser.role).toBe("follower");
		await waitFor(() => loser.followerConnected, 5_000);
		expect(await loser.application.getRule({ id: created.id })).toEqual(
			created,
		);

		// The replacement watcher commits genuine external edits.
		const stylesheet = winner.storage?.stylesheetPath(created.id);
		expect(stylesheet).toBeDefined();
		if (stylesheet === undefined) {
			return;
		}
		await writeFile(stylesheet, "body { color: teal; }", "utf8");
		await waitFor(
			() => winner.storage?.getRule(created.id)?.version === 2,
			5_000,
		);
		expect(winner.storage?.getRule(created.id)?.css).toBe(
			"body { color: teal; }",
		);
	});

	it("keeps retrying across a second leader restart", async () => {
		const port = await getFreePort();
		const dataDir = await createDataDir();
		const firstLeader = await start({
			dataDir,
			port,
			electionJitterMs: () => 50,
		});
		await firstLeader.application.upsertRule(createInput);

		const follower = await start({
			dataDir,
			port,
			electionJitterMs: () => 50,
		});
		await waitFor(() => follower.followerConnected);

		await firstLeader.close();
		await waitFor(() => follower.role === "leader", 5_000);
		expect(follower.storage?.getRule(createInput.id)).toBeDefined();

		const later = await start({
			dataDir,
			port,
			electionJitterMs: () => 50,
		});
		await waitFor(() => later.followerConnected, 5_000);

		await follower.close();
		await waitFor(() => later.role === "leader", 5_000);
		expect(later.storage?.getRule(createInput.id)).toBeDefined();
		expect(await later.application.getRule({ id: createInput.id })).toEqual(
			later.storage?.getRule(createInput.id),
		);
	});
});
