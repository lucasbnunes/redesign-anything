import type { StyleRule } from "@redesign-anything/shared";
import { describe, expect, it } from "vitest";
import { type UserControlClock, UserControlController } from "./controller";
import { USER_CONTROL_ERROR_CODES } from "./errors";
import type { UserControlStorage } from "./storage";
import { FakeUserControlStorage } from "./test/fakes";

const BASE_TIME = 1_700_000_000_000;
const PAUSED_ORIGIN = "https://paused.example";

function makeRule(overrides: Partial<StyleRule> = {}): StyleRule {
	return {
		id: "rule-a",
		name: "Fixture rule",
		urlPattern: "https://example.test/*",
		patternType: "glob",
		css: "body { color: red; }",
		enabled: true,
		version: 3,
		updatedAt: BASE_TIME,
		revisions: [
			{ version: 1, createdAt: BASE_TIME - 2_000 },
			{ version: 2, createdAt: BASE_TIME - 1_000, summary: "Second" },
			{ version: 3, createdAt: BASE_TIME },
		],
		...overrides,
	};
}

function fixedClock(now: number): UserControlClock {
	return { now: () => now };
}

interface Harness {
	storage: FakeUserControlStorage;
	controller: UserControlController;
}

function setup(
	rules: StyleRule[],
	pausedOrigins: string[] = [],
	now = BASE_TIME + 10_000,
): Harness {
	const storage = new FakeUserControlStorage({ rules, pausedOrigins });
	const controller = new UserControlController({
		storage,
		clock: fixedClock(now),
	});
	return { storage, controller };
}

async function errorCode(promise: Promise<unknown>): Promise<unknown> {
	try {
		await promise;
	} catch (error) {
		return (error as { code?: unknown }).code;
	}
	return "no error";
}

/** Let every queued microtask of the controller run. */
async function settle(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("UserControlController origin pause", () => {
	it("adds one exact origin and preserves every other entry", async () => {
		const { storage, controller } = setup(
			[],
			[PAUSED_ORIGIN, "https://b.test"],
		);

		const result = await controller.setOriginPaused("https://a.test", true);

		expect(result).toEqual({
			operation: "set_origin_paused",
			origin: "https://a.test",
			paused: true,
			changed: true,
		});
		expect(storage.state.pausedOrigins).toEqual([
			PAUSED_ORIGIN,
			"https://b.test",
			"https://a.test",
		]);
		expect(storage.writes).toEqual([{ key: "pausedOrigins" }]);
	});

	it("removes only the exact origin", async () => {
		const { storage, controller } = setup(
			[],
			[PAUSED_ORIGIN, "https://paused.example:8443", "https://b.test"],
		);

		const result = await controller.setOriginPaused(PAUSED_ORIGIN, false);

		expect(result.changed).toBe(true);
		expect(storage.state.pausedOrigins).toEqual([
			"https://paused.example:8443",
			"https://b.test",
		]);
	});

	it("never duplicates an origin already in the list", async () => {
		const { storage, controller } = setup([], [PAUSED_ORIGIN]);

		const result = await controller.setOriginPaused(PAUSED_ORIGIN, true);

		expect(result.changed).toBe(false);
		expect(storage.writes).toHaveLength(0);
		expect(storage.state.pausedOrigins).toEqual([PAUSED_ORIGIN]);
	});

	it("treats removing an absent origin as a no-op", async () => {
		const { storage, controller } = setup([], [PAUSED_ORIGIN]);

		const result = await controller.setOriginPaused("https://a.test", false);

		expect(result.changed).toBe(false);
		expect(storage.writes).toHaveLength(0);
	});

	it("rejects an origin that is not an exact HTTP(S) origin", async () => {
		const { storage, controller } = setup([]);

		expect(
			await errorCode(controller.setOriginPaused("https://a.test/path", true)),
		).toBe(USER_CONTROL_ERROR_CODES.unsupportedOrigin);
		expect(storage.writes).toHaveLength(0);
	});
});

describe("UserControlController rule enablement", () => {
	it("changes only the selected record and keeps revision history", async () => {
		const untouched = makeRule({
			id: "rule-b",
			name: "Other",
			css: "body { color: blue; }",
			enabled: false,
			priority: 5,
			version: 2,
			updatedAt: BASE_TIME - 50,
			revisions: [{ version: 1, createdAt: BASE_TIME - 50 }],
		});
		const selected = makeRule();
		const { storage, controller } = setup([selected, untouched]);

		const result = await controller.setRuleEnabled("rule-a", false);

		expect(result).toEqual({
			operation: "set_rule_enabled",
			ruleId: "rule-a",
			enabled: false,
			changed: true,
		});

		const [stored, preserved] = storage.state.rules;
		expect(preserved).toEqual(untouched);
		expect(stored).toEqual({
			...selected,
			enabled: false,
			version: selected.version + 1,
			updatedAt: BASE_TIME + 10_000,
		});
		expect(stored?.revisions).toEqual(selected.revisions);
		expect(stored?.css).toBe(selected.css);
		expect(storage.writes).toEqual([{ key: "rules" }]);
	});

	it("keeps other rules from a later external change", async () => {
		const first = makeRule();
		const second = makeRule({ id: "rule-b", urlPattern: "https://b.test/*" });
		const { storage, controller } = setup([first, second]);

		// A second actor commits a third rule after the first queued action.
		storage.afterWrite = () => {
			storage.afterWrite = null;
			storage.state = {
				...storage.state,
				rules: [...storage.state.rules, makeRule({ id: "rule-c" })],
			};
		};

		const toggledFirst = controller.setRuleEnabled("rule-a", false);
		const toggledSecond = controller.setRuleEnabled("rule-b", false);
		await Promise.all([toggledFirst, toggledSecond]);

		// The second action re-read latest state instead of acting on a stale
		// snapshot, so the externally added record survives.
		expect(storage.state.rules.map((rule) => rule.id)).toEqual([
			"rule-a",
			"rule-b",
			"rule-c",
		]);
	});

	it("treats an already requested value as a successful no-op", async () => {
		const { storage, controller } = setup([makeRule({ enabled: false })]);

		const result = await controller.setRuleEnabled("rule-a", false);

		expect(result.changed).toBe(false);
		expect(storage.writes).toHaveLength(0);
		expect(storage.state.rules[0]?.version).toBe(3);
	});

	it("advances updatedAt strictly beyond the previous value", async () => {
		const previous = makeRule({ updatedAt: BASE_TIME });
		const { storage, controller } = setup([previous], [], BASE_TIME - 5_000);

		await controller.setRuleEnabled("rule-a", false);

		expect(storage.state.rules[0]?.updatedAt).toBe(BASE_TIME + 1);
	});

	it("rejects a missing rule without writing", async () => {
		const { storage, controller } = setup([makeRule()]);

		expect(await errorCode(controller.setRuleEnabled("rule-x", false))).toBe(
			USER_CONTROL_ERROR_CODES.ruleNotFound,
		);
		expect(storage.writes).toHaveLength(0);
	});

	it("rejects a deleted rule without writing", async () => {
		const tombstone = makeRule({
			enabled: false,
			css: "",
			deletedAt: BASE_TIME + 1,
		});
		const { storage, controller } = setup([tombstone]);

		expect(await errorCode(controller.setRuleEnabled("rule-a", true))).toBe(
			USER_CONTROL_ERROR_CODES.ruleDeleted,
		);
		expect(storage.writes).toHaveLength(0);
	});

	it("rejects an invalid rule ID without reading or writing", async () => {
		const { storage, controller } = setup([makeRule()]);

		expect(await errorCode(controller.setRuleEnabled("", true))).toBe(
			USER_CONTROL_ERROR_CODES.invalidRuleId,
		);
		expect(storage.writes).toHaveLength(0);
	});
});

describe("UserControlController failures and recovery", () => {
	it("leaves prior state intact when a write fails", async () => {
		const rule = makeRule();
		const { storage, controller } = setup([rule]);
		storage.failNextWrite = "rules";

		expect(await errorCode(controller.setRuleEnabled("rule-a", false))).toBe(
			USER_CONTROL_ERROR_CODES.storageFailed,
		);
		expect(storage.state.rules).toEqual([rule]);
		expect(storage.writes).toHaveLength(0);
	});

	it("runs later queued actions after a failed one", async () => {
		const rule = makeRule();
		const other = makeRule({ id: "rule-b" });
		const { storage, controller } = setup([rule, other]);
		storage.failNextWrite = "rules";

		const failed = controller.setRuleEnabled("rule-a", false);
		const recovered = controller.setRuleEnabled("rule-b", false);

		expect(await errorCode(failed)).toBe(
			USER_CONTROL_ERROR_CODES.storageFailed,
		);
		await expect(recovered).resolves.toMatchObject({ changed: true });
		expect(storage.state.rules[0]?.enabled).toBe(true);
		expect(storage.state.rules[1]?.enabled).toBe(false);
		expect(storage.writes).toEqual([{ key: "rules" }]);
	});

	it("reports a failed pause write without changing the list", async () => {
		const { storage, controller } = setup([], [PAUSED_ORIGIN]);
		storage.failNextWrite = "pausedOrigins";

		expect(
			await errorCode(controller.setOriginPaused("https://a.test", true)),
		).toBe(USER_CONTROL_ERROR_CODES.storageFailed);
		expect(storage.state.pausedOrigins).toEqual([PAUSED_ORIGIN]);

		const recovered = await controller.setOriginPaused("https://a.test", true);
		expect(recovered.changed).toBe(true);
		expect(storage.state.pausedOrigins).toEqual([
			PAUSED_ORIGIN,
			"https://a.test",
		]);
	});

	it("commits locally with no connection dependency", async () => {
		// The controller has no transport collaborator: the only way to observe
		// its result is extension storage, exactly as when the extension is
		// offline and the leader never sees the change until reconnection.
		const { storage, controller } = setup([makeRule({ enabled: false })]);

		const result = await controller.setRuleEnabled("rule-a", true);

		expect(result.changed).toBe(true);
		expect(storage.state.rules[0]?.enabled).toBe(true);
		expect(storage.writes).toEqual([{ key: "rules" }]);
	});
});

describe("UserControlController serialization", () => {
	it("runs queued actions one after another in arrival order", async () => {
		const { storage } = setup([
			makeRule({ id: "rule-a" }),
			makeRule({ id: "rule-b" }),
		]);
		const events: string[] = [];
		let release: (() => void) | undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let gateNextWrite = true;

		const gated: UserControlStorage = {
			async read() {
				events.push("read");
				return storage.read();
			},
			async writePausedOrigins(origins) {
				return storage.writePausedOrigins(origins);
			},
			async writeRules(rules) {
				events.push("write-start");
				if (gateNextWrite) {
					gateNextWrite = false;
					await gate;
				}
				await storage.writeRules(rules);
				events.push("write-end");
			},
		};
		const controller = new UserControlController({
			storage: gated,
			clock: fixedClock(BASE_TIME + 10_000),
		});

		const first = controller.setRuleEnabled("rule-a", false);
		await settle();
		const second = controller.setRuleEnabled("rule-b", false);
		await settle();

		// The second action cannot read while the first write is in flight.
		expect(events).toEqual(["read", "write-start"]);

		release?.();
		await Promise.all([first, second]);

		expect(events).toEqual([
			"read",
			"write-start",
			"write-end",
			"read",
			"write-start",
			"write-end",
		]);
		expect(storage.state.rules.map((rule) => rule.enabled)).toEqual([
			false,
			false,
		]);
		expect(storage.state.rules.map((rule) => rule.version)).toEqual([4, 4]);
	});
});
