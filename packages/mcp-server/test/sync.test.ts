import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StyleRule } from "@redesign-anything/shared";
import {
	canonicalRuleEncoding,
	compareRules,
	createRuleSummary,
	PROTOCOL_VERSION,
	reconcileRuleSummaries,
	StyleRuleSchema,
	selectRuleWinner,
	WebSocketMessageSchema,
} from "@redesign-anything/shared";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import type { RuleServerHandle } from "../src/index.js";
import { startRuleServer } from "../src/index.js";
import { createTestRule, delay, waitFor } from "./helpers.js";

/**
 * A test extension replica that mirrors the browser client's protocol logic.
 *
 * It keeps its own rule map, sends an opening summary set, requests missing
 * winners, answers record requests, applies server winners unchanged, and
 * uploads genuine local winners.
 */
class ExtensionReplica {
	readonly rules = new Map<string, StyleRule>();
	readonly protocolErrors: string[] = [];

	#socket: WebSocket | undefined;
	#opened = false;

	constructor(rules: readonly StyleRule[] = []) {
		for (const rule of rules) {
			this.rules.set(rule.id, rule);
		}
	}

	async connect(url: string): Promise<void> {
		const socket = new WebSocket(url, {
			origin: "chrome-extension://abcdefghijklmnop",
		});
		this.#socket = socket;
		socket.on("message", (data) => {
			void this.#handleMessage(String(data));
		});
		await new Promise<void>((resolve, reject) => {
			socket.once("open", () => resolve());
			socket.once("error", reject);
		});
		this.#opened = true;
		this.#send({
			protocolVersion: PROTOCOL_VERSION,
			type: "extension-hello",
			summaries: [...this.rules.values()].map(createRuleSummary),
		});
	}

	/** Store a local winner and upload it immediately. */
	upload(rule: StyleRule): void {
		this.rules.set(rule.id, rule);
		this.#send({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-update",
			rule,
		});
	}

	/** Send arbitrary bytes for protocol-rejection tests. */
	sendRaw(text: string): void {
		this.#socket?.send(text);
	}

	close(): void {
		this.#socket?.terminate();
		this.#socket = undefined;
		this.#opened = false;
	}

	#send(message: unknown): void {
		if (!this.#opened) {
			return;
		}
		this.#socket?.send(JSON.stringify(message));
	}

	async #handleMessage(text: string): Promise<void> {
		let value: unknown;
		try {
			value = JSON.parse(text);
		} catch {
			this.protocolErrors.push("not-json");
			return;
		}

		const parsed = WebSocketMessageSchema.safeParse(value);
		if (!parsed.success) {
			this.protocolErrors.push("invalid-message");
			return;
		}

		const message = parsed.data;
		switch (message.type) {
			case "rule-summaries": {
				const plan = reconcileRuleSummaries(this.rules, message.summaries);
				if (plan.toRequest.length > 0) {
					this.#send({
						protocolVersion: PROTOCOL_VERSION,
						type: "rule-request",
						ids: plan.toRequest,
					});
				}
				return;
			}
			case "rule-request": {
				const rules: StyleRule[] = [];
				for (const id of message.ids) {
					const rule = this.rules.get(id);
					if (rule !== undefined) {
						rules.push(rule);
					}
				}
				if (rules.length > 0) {
					this.#send({
						protocolVersion: PROTOCOL_VERSION,
						type: "rule-transfer",
						rules,
					});
				}
				return;
			}
			case "rule-transfer":
				this.#applyServerRules(message.rules);
				return;
			case "rule-update":
				this.#applyServerRules([message.rule]);
				return;
			case "ping":
				this.#send({ protocolVersion: PROTOCOL_VERSION, type: "pong" });
				return;
			case "pong":
				return;
			case "protocol-error":
				this.protocolErrors.push(`${message.code}: ${message.message}`);
				return;
			default:
				this.protocolErrors.push(`unexpected:${message.type}`);
		}
	}

	#applyServerRules(incoming: readonly StyleRule[]): void {
		const localWinners: StyleRule[] = [];
		for (const rule of incoming) {
			const local = this.rules.get(rule.id);
			if (local === undefined) {
				this.rules.set(rule.id, rule);
				continue;
			}
			const comparison = compareRules(local, rule);
			if (comparison < 0) {
				this.rules.set(rule.id, rule);
			} else if (comparison > 0) {
				localWinners.push(local);
			}
		}
		for (const rule of localWinners) {
			this.#send({
				protocolVersion: PROTOCOL_VERSION,
				type: "rule-update",
				rule,
			});
		}
	}
}

interface Fixture {
	dataDir: string;
	handle: RuleServerHandle;
	replicas: ExtensionReplica[];
	close: () => Promise<void>;
}

const fixtures: Fixture[] = [];

afterEach(async () => {
	await Promise.all(
		fixtures.splice(0).map(async (fixture) => {
			for (const replica of fixture.replicas) {
				replica.close();
			}
			await fixture.handle.close();
			await rm(fixture.dataDir, { recursive: true, force: true });
		}),
	);
});

async function createFixture(): Promise<Fixture> {
	const dataDir = await mkdtemp(join(tmpdir(), "redesign-sync-"));
	const handle = await startRuleServer({ dataDir, port: 0, debounceMs: 20 });
	const fixture: Fixture = {
		dataDir,
		handle,
		replicas: [],
		close: async () => {
			await handle.close();
			await rm(dataDir, { recursive: true, force: true });
		},
	};
	fixtures.push(fixture);
	return fixture;
}

function storageOf(handle: RuleServerHandle) {
	const storage = handle.storage;
	if (storage === undefined) {
		throw new Error("Expected a leader server");
	}
	return storage;
}

async function seed(handle: RuleServerHandle, rule: StyleRule): Promise<void> {
	const storage = storageOf(handle);
	const result = await storage.applyMutation((rules) => {
		const next = new Map(rules);
		next.set(rule.id, rule);
		return next;
	});
	expect(result.ok).toBe(true);
}

async function connectReplica(
	fixture: Fixture,
	rules: readonly StyleRule[] = [],
): Promise<ExtensionReplica> {
	const bridge = fixture.handle.bridge;
	if (bridge === undefined) {
		throw new Error("Expected a leader bridge");
	}
	const replica = new ExtensionReplica(rules);
	fixture.replicas.push(replica);
	await replica.connect(bridge.extensionUrl);
	return replica;
}

function expectSameRule(
	actual: StyleRule | undefined,
	expected: StyleRule,
): void {
	expect(actual).toBeDefined();
	if (actual === undefined) {
		return;
	}
	expect(StyleRuleSchema.parse(actual)).toEqual(expected);
}

describe("leader extension synchronization", () => {
	it("transfers newer records in both directions during one handshake", async () => {
		const fixture = await createFixture();
		const serverRule = createTestRule({
			id: "server-rule",
			css: "body { color: blue; }",
			updatedAt: 1_000,
			version: 1,
			revisions: [{ version: 1, createdAt: 1_000 }],
		});
		await seed(fixture.handle, serverRule);

		const extensionRule = createTestRule({
			id: "extension-rule",
			css: "body { color: green; }",
			updatedAt: 2_000,
			version: 1,
			revisions: [{ version: 1, createdAt: 2_000 }],
		});
		const replica = await connectReplica(fixture, [extensionRule]);

		await waitFor(
			() =>
				replica.rules.has("server-rule") &&
				storageOf(fixture.handle).getRule("extension-rule") !== undefined,
		);

		expectSameRule(
			storageOf(fixture.handle).getRule("extension-rule"),
			extensionRule,
		);
		expectSameRule(replica.rules.get("server-rule"), serverRule);
	});

	it("applies an extension winner without incrementing version or timestamp", async () => {
		const fixture = await createFixture();
		const serverVersion = createTestRule({
			id: "shared",
			css: "body { color: red; }",
			updatedAt: 1_000,
			version: 1,
			revisions: [{ version: 1, createdAt: 1_000 }],
		});
		await seed(fixture.handle, serverVersion);

		const extensionWinner = createTestRule({
			id: "shared",
			css: "body { color: purple; }",
			updatedAt: 5_000,
			version: 2,
			revisions: [
				{ version: 1, createdAt: 1_000 },
				{ version: 2, createdAt: 5_000 },
			],
		});
		const replica = await connectReplica(fixture, [extensionWinner]);

		await waitFor(
			() => storageOf(fixture.handle).getRule("shared")?.version === 2,
		);

		const stored = storageOf(fixture.handle).getRule("shared");
		expectSameRule(stored, extensionWinner);
		expect(stored?.updatedAt).toBe(5_000);
		expectSameRule(replica.rules.get("shared"), extensionWinner);
	});

	it("broadcasts committed creates, patches, and tombstones", async () => {
		const fixture = await createFixture();
		const replica = await connectReplica(fixture);
		const service = fixture.handle.service;
		if (service === undefined) {
			throw new Error("Expected a leader service");
		}

		const created = await service.upsertRule({
			id: "live",
			name: "Live",
			urlPattern: "https://example.com/*",
			patternType: "glob",
			css: "body { color: red; }",
		});
		await waitFor(() => replica.rules.get("live")?.version === 1);
		expectSameRule(replica.rules.get("live"), created);

		const patched = await service.patchRuleCss({
			id: "live",
			patches: [{ search: "red", replacement: "blue" }],
		});
		await waitFor(() => replica.rules.get("live")?.version === 2);
		expect(replica.rules.get("live")?.css).toBe(patched.css);

		const tombstone = await service.deleteRule({ id: "live" });
		await waitFor(() => replica.rules.get("live")?.deletedAt !== undefined);
		expectSameRule(replica.rules.get("live"), tombstone);
	});

	it("retains tombstones and prevents stale resurrection", async () => {
		const fixture = await createFixture();
		const tombstone = createTestRule({
			id: "gone",
			version: 3,
			updatedAt: 3_000,
			deletedAt: 3_000,
			revisions: [{ version: 3, createdAt: 3_000 }],
		});
		await seed(fixture.handle, tombstone);

		const stale = createTestRule({
			id: "gone",
			version: 2,
			updatedAt: 2_000,
			revisions: [{ version: 2, createdAt: 2_000 }],
		});
		const replica = await connectReplica(fixture, [stale]);

		await waitFor(() => replica.rules.get("gone")?.deletedAt !== undefined);
		expectSameRule(replica.rules.get("gone"), tombstone);
	});

	it("accepts a newer extension tombstone for an active leader rule", async () => {
		const fixture = await createFixture();
		await seed(
			fixture.handle,
			createTestRule({
				id: "removed",
				version: 1,
				updatedAt: 1_000,
				revisions: [{ version: 1, createdAt: 1_000 }],
			}),
		);

		const tombstone = createTestRule({
			id: "removed",
			version: 2,
			updatedAt: 4_000,
			deletedAt: 4_000,
			revisions: [{ version: 2, createdAt: 4_000 }],
		});
		await connectReplica(fixture, [tombstone]);

		await waitFor(
			() =>
				storageOf(fixture.handle).getRule("removed")?.deletedAt !== undefined,
		);
		expectSameRule(storageOf(fixture.handle).getRule("removed"), tombstone);
	});

	it("resolves equal-timestamp divergence deterministically", async () => {
		const fixture = await createFixture();
		const leaderRule = createTestRule({
			id: "tie",
			css: "body { color: #111111; }",
			version: 2,
			updatedAt: 7_000,
			revisions: [{ version: 2, createdAt: 7_000 }],
		});
		const extensionRule = createTestRule({
			id: "tie",
			css: "body { color: #222222; }",
			version: 2,
			updatedAt: 7_000,
			revisions: [{ version: 2, createdAt: 7_000 }],
		});
		const expected = selectRuleWinner(leaderRule, extensionRule);
		if (expected === undefined) {
			throw new Error("Expected a winner");
		}

		await seed(fixture.handle, leaderRule);
		const replica = await connectReplica(fixture, [extensionRule]);

		await waitFor(() => {
			const leader = storageOf(fixture.handle).getRule("tie");
			const extension = replica.rules.get("tie");
			return (
				leader !== undefined &&
				extension !== undefined &&
				canonicalRuleEncoding(leader) === canonicalRuleEncoding(expected) &&
				canonicalRuleEncoding(extension) === canonicalRuleEncoding(expected)
			);
		});

		expectSameRule(storageOf(fixture.handle).getRule("tie"), expected);
		expectSameRule(replica.rules.get("tie"), expected);
	});

	it("rejects malformed updates without changing state", async () => {
		const fixture = await createFixture();
		const replica = await connectReplica(fixture);
		const storage = storageOf(fixture.handle);

		replica.sendRaw("not json");
		await waitFor(() => replica.protocolErrors.length >= 1);

		replica.sendRaw(
			JSON.stringify({
				protocolVersion: PROTOCOL_VERSION,
				type: "rule-update",
				rule: { id: "broken" },
			}),
		);
		replica.sendRaw(
			JSON.stringify({
				protocolVersion: PROTOCOL_VERSION,
				type: "unknown-operation",
				rule: createTestRule({ id: "nope" }),
			}),
		);
		await waitFor(() => replica.protocolErrors.length >= 3);
		await delay(30);

		expect(storage.listRules()).toEqual([]);
		expect(replica.rules.size).toBe(0);
	});
});
