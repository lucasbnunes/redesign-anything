import {
	canonicalRuleEncoding,
	compareRuleMetadata,
	compareRules,
	compareRuleToSummary,
	createRuleSummary,
	reconcileRuleSummaries,
	reconcileRules,
	type StyleRule,
	selectRuleWinner,
} from "@redesign-anything/shared";
import { describe, expect, it } from "vitest";

const BASE_TIME = 1_700_000_000_000;

/** A complete, valid rule fixture used as the base for conflict variants. */
function rule(overrides: Partial<StyleRule> = {}): StyleRule {
	return {
		id: "rule-1",
		name: "Dark theme",
		urlPattern: "https://example.com/*",
		patternType: "glob",
		css: "body { background: #111; color: #eee; }",
		enabled: true,
		version: 1,
		updatedAt: BASE_TIME,
		revisions: [{ version: 1, createdAt: BASE_TIME }],
		...overrides,
	};
}

function tombstone(overrides: Partial<StyleRule> = {}): StyleRule {
	return rule({
		enabled: false,
		css: "",
		version: 2,
		updatedAt: BASE_TIME + 100,
		deletedAt: BASE_TIME + 100,
		...overrides,
	});
}

describe("createRuleSummary", () => {
	it("copies the conflict metadata of an active rule", () => {
		const summary = createRuleSummary(rule({ version: 4 }));

		expect(summary).toEqual({
			id: "rule-1",
			updatedAt: BASE_TIME,
			version: 4,
		});
		expect("deletedAt" in summary).toBe(false);
	});

	it("includes the tombstone timestamp for a deleted rule", () => {
		const summary = createRuleSummary(tombstone());

		expect(summary).toEqual({
			id: "rule-1",
			updatedAt: BASE_TIME + 100,
			version: 2,
			deletedAt: BASE_TIME + 100,
		});
	});
});

describe("compareRuleMetadata", () => {
	it("ranks a higher updatedAt first", () => {
		const older = rule({ updatedAt: BASE_TIME });
		const newer = rule({ updatedAt: BASE_TIME + 1 });

		expect(compareRuleMetadata(newer, older)).toBeGreaterThan(0);
		expect(compareRuleMetadata(older, newer)).toBeLessThan(0);
	});

	it("does not let a higher version beat a newer timestamp", () => {
		const olderButHigherVersion = rule({
			updatedAt: BASE_TIME,
			version: 9,
		});
		const newerButLowerVersion = rule({
			updatedAt: BASE_TIME + 1,
			version: 2,
		});

		expect(
			compareRuleMetadata(newerButLowerVersion, olderButHigherVersion),
		).toBeGreaterThan(0);
	});

	it("ranks a higher version first when timestamps are equal", () => {
		const lower = rule({ version: 2 });
		const higher = rule({ version: 3 });

		expect(compareRuleMetadata(higher, lower)).toBeGreaterThan(0);
		expect(compareRuleMetadata(lower, higher)).toBeLessThan(0);
	});

	it("ranks a tombstone first when timestamps and versions are equal", () => {
		const active = rule({ version: 2 });
		const deleted = rule({
			version: 2,
			enabled: false,
			css: "",
			deletedAt: BASE_TIME + 50,
		});

		expect(compareRuleMetadata(deleted, active)).toBeGreaterThan(0);
		expect(compareRuleMetadata(active, deleted)).toBeLessThan(0);
	});

	it("ranks the later tombstone first when both are deleted", () => {
		const earlier = tombstone({ deletedAt: BASE_TIME + 100 });
		const later = tombstone({ deletedAt: BASE_TIME + 200 });

		expect(compareRuleMetadata(later, earlier)).toBeGreaterThan(0);
	});

	it("reports identical metadata as equal", () => {
		expect(compareRuleMetadata(rule(), rule())).toBe(0);
	});
});

describe("canonicalRuleEncoding", () => {
	it("is independent of property insertion order", () => {
		const original = rule();
		const reordered = {
			revisions: original.revisions,
			updatedAt: original.updatedAt,
			version: original.version,
			enabled: original.enabled,
			css: original.css,
			patternType: original.patternType,
			urlPattern: original.urlPattern,
			name: original.name,
			id: original.id,
		} satisfies StyleRule;

		expect(canonicalRuleEncoding(original)).toBe(
			canonicalRuleEncoding(reordered),
		);
	});

	it("differs for divergent content with identical metadata", () => {
		expect(canonicalRuleEncoding(rule({ css: "a {}" }))).not.toBe(
			canonicalRuleEncoding(rule({ css: "b {}" })),
		);
	});
});

describe("compareRules", () => {
	it("uses metadata before content", () => {
		const older = rule({ updatedAt: BASE_TIME, css: "z {}" });
		const newer = rule({ updatedAt: BASE_TIME + 1, css: "a {}" });

		expect(compareRules(newer, older)).toBeGreaterThan(0);
	});

	it("breaks equal-metadata ties with the canonical encoding", () => {
		const first = rule({ css: "a {}" });
		const second = rule({ css: "b {}" });
		const expectedWinner =
			canonicalRuleEncoding(first) > canonicalRuleEncoding(second)
				? first
				: second;

		expect(compareRules(first, second)).toBe(-compareRules(second, first));
		expect(selectRuleWinner(first, second) === expectedWinner).toBe(true);
	});

	it("treats identical content as equal", () => {
		expect(compareRules(rule(), rule())).toBe(0);
	});
});

describe("compareRuleToSummary", () => {
	it("reflects metadata precedence", () => {
		const local = rule({ updatedAt: BASE_TIME + 1 });
		const remoteSummary = createRuleSummary(rule({ updatedAt: BASE_TIME }));

		expect(compareRuleToSummary(local, remoteSummary)).toBeGreaterThan(0);
	});
});

describe("selectRuleWinner", () => {
	it("returns the present side when the other record is missing", () => {
		const local = rule();

		expect(selectRuleWinner(undefined, local)).toBe(local);
		expect(selectRuleWinner(local, undefined)).toBe(local);
		expect(selectRuleWinner(undefined, undefined)).toBeUndefined();
	});

	it("selects a newer local record", () => {
		const local = rule({ updatedAt: BASE_TIME + 1 });
		const remote = rule();

		expect(selectRuleWinner(local, remote)).toBe(local);
	});

	it("selects a newer remote record", () => {
		const local = rule();
		const remote = rule({ updatedAt: BASE_TIME + 1 });

		expect(selectRuleWinner(local, remote)).toBe(remote);
	});

	it("prefers the higher version when timestamps are equal", () => {
		const local = rule({ version: 2 });
		const remote = rule({ version: 3 });

		expect(selectRuleWinner(local, remote)).toBe(remote);
		expect(selectRuleWinner(remote, local)).toBe(remote);
	});

	it("prefers a tombstone when timestamps and versions are equal", () => {
		const local = tombstone();
		const remote = rule({ version: 2, updatedAt: BASE_TIME + 100 });

		expect(selectRuleWinner(local, remote)).toBe(local);
		expect(selectRuleWinner(remote, local)).toBe(local);
	});

	it("converges on the same canonical winner regardless of argument order", () => {
		const first = rule({ css: "body { color: red; }" });
		const second = rule({ css: "body { color: blue; }" });

		expect(selectRuleWinner(first, second)).toBe(
			selectRuleWinner(second, first),
		);
	});
});

describe("reconcileRules", () => {
	it("stores remote records missing locally", () => {
		const remote = rule();

		expect(reconcileRules(new Map(), { [remote.id]: remote })).toEqual({
			toStore: [remote],
			toSend: [],
			inSync: [],
		});
	});

	it("sends local records missing remotely", () => {
		const local = rule();

		expect(reconcileRules({ [local.id]: local }, new Map())).toEqual({
			toStore: [],
			toSend: [local.id],
			inSync: [],
		});
	});

	it("stores the remote record when the remote timestamp is newer", () => {
		const local = rule({ id: "rule-a" });
		const remote = rule({ id: "rule-a", updatedAt: BASE_TIME + 1 });

		const merge = reconcileRules(
			new Map([[local.id, local]]),
			new Map([[remote.id, remote]]),
		);

		expect(merge.toStore).toEqual([remote]);
		expect(merge.toSend).toEqual([]);
		expect(merge.inSync).toEqual([]);
	});

	it("keeps the local record when the local timestamp is newer", () => {
		const local = rule({ id: "rule-a", updatedAt: BASE_TIME + 1 });
		const remote = rule({ id: "rule-a" });

		const merge = reconcileRules(
			new Map([[local.id, local]]),
			new Map([[remote.id, remote]]),
		);

		expect(merge.toStore).toEqual([]);
		expect(merge.toSend).toEqual(["rule-a"]);
	});

	it("keeps local tombstones that beat an older active remote copy", () => {
		const local = tombstone({ id: "rule-a" });
		const remote = rule({ id: "rule-a", updatedAt: BASE_TIME });

		const merge = reconcileRules(
			new Map([[local.id, local]]),
			new Map([[remote.id, remote]]),
		);

		expect(merge.toStore).toEqual([]);
		expect(merge.toSend).toEqual(["rule-a"]);
		expect(selectRuleWinner(local, remote)?.deletedAt).toBe(local.deletedAt);
	});

	it("stores a newer remote tombstone", () => {
		const local = rule({ id: "rule-a", updatedAt: BASE_TIME });
		const remote = tombstone({ id: "rule-a" });

		const merge = reconcileRules(
			new Map([[local.id, local]]),
			new Map([[remote.id, remote]]),
		);

		expect(merge.toStore).toEqual([remote]);
		expect(merge.toStore[0]?.deletedAt).toBe(remote.deletedAt);
	});

	it("reports identical records as in sync", () => {
		const local = rule();

		const merge = reconcileRules(
			new Map([[local.id, local]]),
			new Map([[local.id, rule()]]),
		);

		expect(merge).toEqual({ toStore: [], toSend: [], inSync: ["rule-1"] });
	});

	it("applies the canonical tie-break to equal-metadata divergence", () => {
		const local = rule({ id: "rule-a", css: "a {}" });
		const remote = rule({ id: "rule-a", css: "b {}" });
		const expectedWinner =
			canonicalRuleEncoding(local) > canonicalRuleEncoding(remote)
				? local
				: remote;

		const merge = reconcileRules(
			new Map([[local.id, local]]),
			new Map([[remote.id, remote]]),
		);

		if (expectedWinner === local) {
			expect(merge).toEqual({
				toStore: [],
				toSend: ["rule-a"],
				inSync: [],
			});
		} else {
			expect(merge).toEqual({
				toStore: [remote],
				toSend: [],
				inSync: [],
			});
		}
	});

	it("preserves the winner's source metadata exactly", () => {
		const remote = rule({
			version: 7,
			updatedAt: BASE_TIME + 500,
			revisions: [
				{ version: 1, createdAt: BASE_TIME },
				{ version: 7, createdAt: BASE_TIME + 500, summary: "Patch" },
			],
		});
		const local = rule({ version: 3 });

		const merge = reconcileRules(
			new Map([[local.id, local]]),
			new Map([[remote.id, remote]]),
		);

		expect(merge.toStore).toHaveLength(1);
		expect(merge.toStore[0]).toBe(remote);
		expect(merge.toStore[0]?.version).toBe(7);
		expect(merge.toStore[0]?.updatedAt).toBe(BASE_TIME + 500);
		expect(merge.toStore[0]?.revisions).toEqual(remote.revisions);
	});

	it("returns plans in stable ID order", () => {
		const localA = rule({ id: "a" });
		const localC = rule({ id: "c" });
		const remoteB = rule({ id: "b" });
		const remoteC = rule({ id: "c", updatedAt: BASE_TIME + 1 });

		const merge = reconcileRules(
			{ a: localA, c: localC },
			{ b: remoteB, c: remoteC },
		);

		expect(merge.toSend).toEqual(["a"]);
		expect(merge.toStore).toEqual([remoteB, remoteC]);
	});
});

describe("reconcileRuleSummaries", () => {
	it("requests complete records that are missing locally", () => {
		const remote = rule();
		const summary = createRuleSummary(remote);

		expect(reconcileRuleSummaries(new Map(), [summary])).toEqual({
			toRequest: [remote.id],
			toSend: [],
			inSync: [],
		});
	});

	it("sends local records that are missing remotely", () => {
		const local = rule();

		expect(reconcileRuleSummaries({ [local.id]: local }, [])).toEqual({
			toRequest: [],
			toSend: [local.id],
			inSync: [],
		});
	});

	it("requests records when the remote summary is newer", () => {
		const local = rule();
		const summary = createRuleSummary(rule({ updatedAt: BASE_TIME + 1 }));

		expect(reconcileRuleSummaries({ [local.id]: local }, [summary])).toEqual({
			toRequest: [local.id],
			toSend: [],
			inSync: [],
		});
	});

	it("sends records when local metadata is newer", () => {
		const local = rule({ updatedAt: BASE_TIME + 1 });
		const summary = createRuleSummary(rule());

		expect(reconcileRuleSummaries({ [local.id]: local }, [summary])).toEqual({
			toRequest: [],
			toSend: [local.id],
			inSync: [],
		});
	});

	it("requests records when only the remote version is higher", () => {
		const local = rule({ version: 2 });
		const summary = createRuleSummary(rule({ version: 3 }));

		expect(reconcileRuleSummaries({ [local.id]: local }, [summary])).toEqual({
			toRequest: [local.id],
			toSend: [],
			inSync: [],
		});
	});

	it("reports equal metadata as in sync", () => {
		const local = tombstone();
		const summary = createRuleSummary(tombstone());

		expect(reconcileRuleSummaries({ [local.id]: local }, [summary])).toEqual({
			toRequest: [],
			toSend: [],
			inSync: [local.id],
		});
	});
});
