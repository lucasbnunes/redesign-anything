import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { StyleRule } from "@redesign-anything/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RuleServiceOptions } from "../src/service.js";
import { RuleService } from "../src/service.js";
import { RuleStorage } from "../src/storage.js";
import { createTempDir, removeTempDir } from "./helpers.js";

interface Fixture {
	dataDir: string;
	storage: RuleStorage;
	service: RuleService;
	close: () => Promise<void>;
}

const fixtures: Fixture[] = [];

afterEach(async () => {
	await Promise.all(
		fixtures.splice(0).map(async (fixture) => {
			fixture.service.close();
			await removeTempDir(fixture.dataDir);
		}),
	);
});

async function createFixture(
	options: RuleServiceOptions = {},
): Promise<Fixture> {
	const dataDir = await createTempDir("redesign-service-");
	const storage = await RuleStorage.open({ dataDir });
	const service = new RuleService(storage, options);
	const fixture: Fixture = {
		dataDir,
		storage,
		service,
		close: async () => {
			service.close();
			await removeTempDir(dataDir);
		},
	};
	fixtures.push(fixture);
	return fixture;
}

async function createRule(fixture: Fixture, css = "body { color: red; }") {
	return fixture.service.upsertRule({
		name: "Example",
		urlPattern: "https://example.com/*",
		patternType: "glob",
		css,
	});
}

describe("RuleService create and update", () => {
	it("creates an enabled urlpattern rule with a generated ID and version 1", async () => {
		const fixture = await createFixture({ now: () => 1_000 });

		const rule = await fixture.service.upsertRule({
			name: "Example",
			urlPattern: "https://example.com/*",
			css: "body { color: red; }",
		});

		expect(rule.id).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
		);
		expect(rule).toMatchObject({
			name: "Example",
			urlPattern: "https://example.com/*",
			patternType: "urlpattern",
			css: "body { color: red; }",
			enabled: true,
			version: 1,
			updatedAt: 1_000,
		});
		expect(rule.priority).toBeUndefined();
		expect(rule.deletedAt).toBeUndefined();
		expect(rule.revisions).toEqual([{ version: 1, createdAt: 1_000 }]);
		expect(fixture.storage.getRule(rule.id)).toEqual(rule);
	});

	it("creates a rule with a caller-supplied unknown ID", async () => {
		const fixture = await createFixture();

		const rule = await fixture.service.upsertRule({
			id: "caller-id",
			name: "Example",
			urlPattern: "https://example.com/*",
			css: "body {}",
		});

		expect(rule.id).toBe("caller-id");
		expect(rule.version).toBe(1);
	});

	it("updates an existing rule, increments version and timestamp, and records a revision", async () => {
		let now = 1_000;
		const fixture = await createFixture({ now: () => now });
		const created = await createRule(fixture);
		now = 2_000;

		const updated = await fixture.service.upsertRule({
			id: created.id,
			name: "Renamed",
			urlPattern: "https://example.com/*",
			css: "body { color: blue; }",
		});

		expect(updated.id).toBe(created.id);
		expect(updated.name).toBe("Renamed");
		expect(updated.css).toBe("body { color: blue; }");
		expect(updated.version).toBe(2);
		expect(updated.updatedAt).toBe(2_000);
		expect(updated.revisions).toEqual([
			{ version: 1, createdAt: 1_000 },
			{ version: 2, createdAt: 2_000, summary: "Updated CSS" },
		]);
	});

	it("preserves omitted optional fields and adds no revision when CSS is unchanged", async () => {
		let now = 1_000;
		const fixture = await createFixture({ now: () => now });
		const created = await fixture.service.upsertRule({
			name: "Example",
			urlPattern: "https://example.com/*",
			patternType: "glob",
			css: "body {}",
			enabled: false,
			priority: 5,
		});
		now = 2_000;

		const updated = await fixture.service.upsertRule({
			id: created.id,
			name: "Renamed",
			urlPattern: "https://example.com/*",
			css: "body {}",
		});

		expect(updated.patternType).toBe("glob");
		expect(updated.enabled).toBe(false);
		expect(updated.priority).toBe(5);
		expect(updated.version).toBe(2);
		expect(updated.updatedAt).toBe(2_000);
		expect(updated.revisions).toEqual(created.revisions);
	});

	it("normalizes CRLF CSS on create and update", async () => {
		const fixture = await createFixture();
		const created = await createRule(fixture, "a {\r\n\tcolor: red;\r\n}");

		expect(created.css).toBe("a {\n\tcolor: red;\n}");
	});

	it("rejects updating a tombstoned ID", async () => {
		const fixture = await createFixture();
		const created = await createRule(fixture);
		const tombstone = await fixture.service.deleteRule({ id: created.id });

		await expect(
			fixture.service.upsertRule({
				id: created.id,
				name: "Resurrected",
				urlPattern: "https://example.com/*",
				css: "body {}",
			}),
		).rejects.toMatchObject({ code: "rule_deleted" });

		expect(fixture.storage.getRule(created.id)).toEqual(tombstone);
	});
});

describe("RuleService toggle", () => {
	it("disables and re-enables a rule without changing CSS, URL, or revisions", async () => {
		let now = 1_000;
		const fixture = await createFixture({ now: () => now });
		const created = await createRule(fixture);
		now = 2_000;

		const disabled = await fixture.service.toggleRule({
			id: created.id,
			enabled: false,
		});
		expect(disabled.enabled).toBe(false);
		expect(disabled.version).toBe(2);
		expect(disabled.updatedAt).toBe(2_000);
		expect(disabled.css).toBe(created.css);
		expect(disabled.urlPattern).toBe(created.urlPattern);
		expect(disabled.patternType).toBe(created.patternType);
		expect(disabled.revisions).toEqual(created.revisions);
		expect(await fixture.storage.listHistoryVersions(created.id)).toEqual([1]);

		now = 3_000;
		const enabled = await fixture.service.toggleRule({
			id: created.id,
			enabled: true,
		});
		expect(enabled.enabled).toBe(true);
		expect(enabled.version).toBe(3);
		expect(enabled.updatedAt).toBe(3_000);
		expect(enabled.revisions).toEqual(created.revisions);
	});

	it("fails for unknown and deleted rules", async () => {
		const fixture = await createFixture();
		await expect(
			fixture.service.toggleRule({ id: "missing", enabled: false }),
		).rejects.toMatchObject({ code: "rule_not_found" });

		const created = await createRule(fixture);
		await fixture.service.deleteRule({ id: created.id });
		await expect(
			fixture.service.toggleRule({ id: created.id, enabled: true }),
		).rejects.toMatchObject({ code: "rule_deleted" });
	});
});

describe("RuleService delete", () => {
	it("creates a tombstone and removes the active stylesheet", async () => {
		const fixture = await createFixture();
		const created = await createRule(fixture);
		expect(await fixture.storage.readStylesheet(created.id)).toBe(created.css);

		const tombstone = await fixture.service.deleteRule({ id: created.id });

		expect(tombstone.deletedAt).toBe(tombstone.updatedAt);
		expect(tombstone.version).toBe(created.version + 1);
		expect(tombstone.css).toBe(created.css);
		expect(tombstone.revisions).toEqual(created.revisions);
		expect(await fixture.storage.readStylesheet(created.id)).toBeUndefined();
		expect(fixture.storage.getRule(created.id)).toEqual(tombstone);
	});

	it("is idempotent for an already tombstoned rule", async () => {
		const fixture = await createFixture();
		const created = await createRule(fixture);
		const first = await fixture.service.deleteRule({ id: created.id });

		const second = await fixture.service.deleteRule({ id: created.id });

		expect(second).toEqual(first);
		expect(fixture.storage.getRule(created.id)).toEqual(first);
	});

	it("fails for an unknown rule", async () => {
		const fixture = await createFixture();
		await expect(
			fixture.service.deleteRule({ id: "missing" }),
		).rejects.toMatchObject({ code: "rule_not_found" });
	});
});

describe("RuleService reads", () => {
	it("returns a known tombstone from getRule and fails for an unknown ID", async () => {
		const fixture = await createFixture();
		const created = await createRule(fixture);
		const tombstone = await fixture.service.deleteRule({ id: created.id });

		expect(fixture.service.getRule(created.id)).toEqual(tombstone);
		expect(() => fixture.service.getRule("missing")).toThrow(/does not exist/);
	});

	it("lists active matching summaries and hides disabled and deleted rules", async () => {
		const fixture = await createFixture();
		const matching = await fixture.service.upsertRule({
			name: "Matching",
			urlPattern: "https://example.com/*",
			patternType: "glob",
			css: "body {}",
		});
		const disabled = await fixture.service.upsertRule({
			name: "Disabled",
			urlPattern: "https://example.com/*",
			patternType: "glob",
			css: "body {}",
			enabled: false,
		});
		const other = await fixture.service.upsertRule({
			name: "Other",
			urlPattern: "https://other.test/*",
			patternType: "glob",
			css: "body {}",
		});
		const deleted = await fixture.service.upsertRule({
			name: "Deleted",
			urlPattern: "https://example.com/*",
			patternType: "glob",
			css: "body {}",
		});
		await fixture.service.deleteRule({ id: deleted.id });

		const all = fixture.service.listRules();
		expect(all.map((summary) => summary.id).sort()).toEqual(
			[matching.id, other.id].sort(),
		);
		expect(Object.keys(all[0] ?? {}).sort()).toEqual([
			"id",
			"updatedAt",
			"version",
		]);

		const matchingOnly = fixture.service.listRules({
			url: "https://example.com/page",
		});
		expect(matchingOnly.map((summary) => summary.id)).toEqual([matching.id]);

		const withDisabled = fixture.service.listRules({
			url: "https://example.com/page",
			includeDisabled: true,
		});
		expect(withDisabled.map((summary) => summary.id).sort()).toEqual(
			[matching.id, disabled.id].sort(),
		);
		expect(withDisabled.some((summary) => summary.id === deleted.id)).toBe(
			false,
		);
	});
});

describe("RuleService timestamps", () => {
	it("keeps timestamps strictly monotonic under rapid concurrent edits", async () => {
		const fixture = await createFixture({ now: () => 1_000 });
		const created = await createRule(fixture);

		await Promise.all([
			fixture.service.toggleRule({ id: created.id, enabled: false }),
			fixture.service.toggleRule({ id: created.id, enabled: true }),
			fixture.service.toggleRule({ id: created.id, enabled: false }),
		]);

		const final = fixture.service.getRule(created.id);
		expect(final.version).toBe(created.version + 3);
		expect(final.updatedAt).toBe(created.updatedAt + 3);
	});
});

describe("RuleService CSS patches", () => {
	it("applies ordered patches with a new version, revision, and snapshot", async () => {
		let now = 1_000;
		const fixture = await createFixture({ now: () => now });
		const created = await createRule(
			fixture,
			"body { color: red; margin: 0; }",
		);
		now = 2_000;

		const patched = await fixture.service.patchRuleCss({
			id: created.id,
			patches: [
				{ search: "color: red", replacement: "color: blue" },
				{ search: "margin: 0", replacement: "margin: 8px" },
			],
		});

		expect(patched.css).toBe("body { color: blue; margin: 8px; }");
		expect(patched.version).toBe(2);
		expect(patched.updatedAt).toBe(2_000);
		expect(patched.revisions.at(-1)).toEqual({
			version: 2,
			createdAt: 2_000,
			summary: "Patched CSS",
		});
		expect(await fixture.storage.readStylesheet(created.id)).toBe(patched.css);
		expect(await fixture.storage.readHistorySnapshot(created.id, 2)).toBe(
			patched.css,
		);
	});

	it("fails with the failing index and changes nothing when a search block is absent", async () => {
		const fixture = await createFixture();
		const created = await createRule(fixture, "body { color: red; }");

		await expect(
			fixture.service.patchRuleCss({
				id: created.id,
				patches: [{ search: "not-there", replacement: "x" }],
			}),
		).rejects.toMatchObject({
			code: "patch_conflict",
			details: { failingIndex: 0 },
		});

		await expectNoChange(fixture, created);
	});

	it("fails with the failing index when a search block is ambiguous and no earlier patch persists", async () => {
		const fixture = await createFixture();
		const created = await createRule(
			fixture,
			"a { color: red; } b { color: red; }",
		);

		await expect(
			fixture.service.patchRuleCss({
				id: created.id,
				patches: [
					{ search: "color: red", replacement: "color: blue" },
					{ search: "}", replacement: "}" },
				],
			}),
		).rejects.toMatchObject({
			code: "patch_conflict",
			details: { failingIndex: 0 },
		});

		await expectNoChange(fixture, created);
	});

	it("reports the index of the second failing patch after the first would have applied", async () => {
		const fixture = await createFixture();
		const created = await createRule(
			fixture,
			"body { color: red; } a { margin: 0; }",
		);

		await expect(
			fixture.service.patchRuleCss({
				id: created.id,
				patches: [
					{ search: "color: red", replacement: "color: blue" },
					{ search: "margin: 0; margin: 0;", replacement: "x" },
				],
			}),
		).rejects.toMatchObject({
			code: "patch_conflict",
			details: { failingIndex: 1 },
		});

		await expectNoChange(fixture, created);
	});

	it("fails for unknown and deleted rules", async () => {
		const fixture = await createFixture();
		await expect(
			fixture.service.patchRuleCss({
				id: "missing",
				patches: [{ search: "a", replacement: "b" }],
			}),
		).rejects.toMatchObject({ code: "rule_not_found" });

		const created = await createRule(fixture);
		await fixture.service.deleteRule({ id: created.id });
		await expect(
			fixture.service.patchRuleCss({
				id: created.id,
				patches: [{ search: "red", replacement: "blue" }],
			}),
		).rejects.toMatchObject({ code: "rule_deleted" });
	});

	it("normalizes CRLF before matching", async () => {
		const fixture = await createFixture();
		const created = await createRule(fixture, "a {\r\n\tcolor: red;\r\n}");

		const patched = await fixture.service.patchRuleCss({
			id: created.id,
			patches: [{ search: "color: red;\n", replacement: "color: blue;\n" }],
		});

		expect(patched.css).toBe("a {\n\tcolor: blue;\n}");
	});
});

describe("RuleService revert", () => {
	async function createHistory(fixture: Fixture): Promise<StyleRule> {
		const created = await createRule(fixture, "body { color: red; }");
		await fixture.service.patchRuleCss({
			id: created.id,
			patches: [{ search: "red", replacement: "blue" }],
		});
		return fixture.service.patchRuleCss({
			id: created.id,
			patches: [{ search: "blue", replacement: "green" }],
		});
	}

	it("reverts to an explicit revision as a new version", async () => {
		let now = 1_000;
		const fixture = await createFixture({ now: () => now });
		const current = await createHistory(fixture);
		now = 9_000;

		const reverted = await fixture.service.revertRule({
			id: current.id,
			version: 1,
		});

		expect(reverted.css).toBe("body { color: red; }");
		expect(reverted.version).toBe(4);
		expect(reverted.updatedAt).toBe(9_000);
		expect(reverted.revisions.at(-1)).toEqual({
			version: 4,
			createdAt: 9_000,
			summary: "Reverted to version 1",
		});
		expect(await fixture.storage.readHistorySnapshot(current.id, 4)).toBe(
			reverted.css,
		);
		expect(await fixture.storage.readStylesheet(current.id)).toBe(reverted.css);
	});

	it("reverts to the immediately preceding revision when the version is omitted", async () => {
		const fixture = await createFixture();
		const current = await createHistory(fixture);

		const reverted = await fixture.service.revertRule({ id: current.id });

		expect(reverted.css).toBe("body { color: blue; }");
		expect(reverted.version).toBe(4);
		expect(reverted.revisions.at(-1)?.summary).toBe("Reverted to version 2");
	});

	it("fails for an unavailable revision without changing state", async () => {
		const fixture = await createFixture();
		const current = await createHistory(fixture);

		await expect(
			fixture.service.revertRule({ id: current.id, version: 99 }),
		).rejects.toMatchObject({ code: "revision_not_found" });

		await expectNoChange(fixture, current);
	});

	it("fails when no preceding revision exists", async () => {
		const fixture = await createFixture();
		const created = await createRule(fixture);

		await expect(
			fixture.service.revertRule({ id: created.id }),
		).rejects.toMatchObject({ code: "no_previous_revision" });

		await expectNoChange(fixture, created);
	});

	it("fails when the revision metadata exists but its snapshot is gone", async () => {
		const fixture = await createFixture();
		const current = await createHistory(fixture);
		await rm(join(fixture.storage.historyDirectory(current.id), "1.css"), {
			force: true,
		});

		await expect(
			fixture.service.revertRule({ id: current.id, version: 1 }),
		).rejects.toMatchObject({ code: "revision_not_found" });

		expect(fixture.storage.getRule(current.id)).toEqual(current);
		expect(await fixture.storage.readStylesheet(current.id)).toBe(current.css);
		expect(await fixture.storage.listHistoryVersions(current.id)).toEqual([
			2, 3,
		]);
	});
});

describe("RuleService committed-change emission", () => {
	it("emits the committed record only after files are written", async () => {
		const seen: Array<{ rule: StyleRule; persisted: string | undefined }> = [];
		const holder: { fixture?: Fixture } = {};
		const fixture = await createFixture({
			onCommitted: async (rule) => {
				seen.push({
					rule,
					persisted: await holder.fixture?.storage.readStylesheet(rule.id),
				});
			},
		});
		holder.fixture = fixture;
		const created = await createRule(fixture);

		const patched = await fixture.service.patchRuleCss({
			id: created.id,
			patches: [{ search: "red", replacement: "blue" }],
		});

		const last = seen.at(-1);
		expect(seen).toHaveLength(2);
		expect(last?.rule).toEqual(patched);
		expect(last?.persisted).toBe(patched.css);
	});

	it("does not emit when a mutation fails", async () => {
		const onCommitted = vi.fn();
		const fixture = await createFixture({ onCommitted });
		const created = await createRule(fixture);
		onCommitted.mockClear();

		await expect(
			fixture.service.patchRuleCss({
				id: created.id,
				patches: [{ search: "absent", replacement: "x" }],
			}),
		).rejects.toMatchObject({ code: "patch_conflict" });

		expect(onCommitted).not.toHaveBeenCalled();
	});
});

describe("RuleService external edits", () => {
	it("commits a genuine edit as a new CSS version", async () => {
		const fixture = await createFixture();
		const created = await createRule(fixture);

		const updated = await fixture.service.applyExternalEdit(
			created.id,
			"body { color: blue; }",
		);

		expect(updated?.version).toBe(2);
		expect(updated?.css).toBe("body { color: blue; }");
		expect(updated?.revisions.at(-1)?.summary).toBe("External stylesheet edit");
	});

	it("ignores identical content and tombstoned rules", async () => {
		const fixture = await createFixture();
		const created = await createRule(fixture);

		expect(
			await fixture.service.applyExternalEdit(created.id, created.css),
		).toBeUndefined();

		await fixture.service.deleteRule({ id: created.id });
		expect(
			await fixture.service.applyExternalEdit(created.id, "body {}"),
		).toBeUndefined();
		expect(fixture.storage.getRule(created.id)?.version).toBe(2);
	});

	it("ignores empty CSS with no version, revision, broadcast, or stylesheet write", async () => {
		const onCommitted = vi.fn();
		const fixture = await createFixture({ onCommitted });
		const created = await createRule(fixture);
		onCommitted.mockClear();
		const stylesheetBefore = await fixture.storage.readStylesheet(created.id);

		expect(
			await fixture.service.applyExternalEdit(created.id, ""),
		).toBeUndefined();

		const after = fixture.storage.getRule(created.id);
		expect(after?.version).toBe(created.version);
		expect(after?.css).toBe(created.css);
		expect(after?.revisions).toEqual(created.revisions);
		expect(onCommitted).not.toHaveBeenCalled();
		expect(await fixture.storage.readStylesheet(created.id)).toBe(
			stylesheetBefore,
		);
	});
});

/** Assert that a synchronous call throws a service error with one code. */
function expectErrorCode(action: () => unknown, code: string): void {
	let thrown: unknown;
	try {
		action();
	} catch (error) {
		thrown = error;
	}
	expect(thrown).toMatchObject({ code });
}

describe("RuleService previews", () => {
	it("resolves a set without changing the rule version, revisions, or files", async () => {
		let now = 1_000;
		const fixture = await createFixture({ now: () => now });
		const created = await createRule(fixture);
		const indexPath = join(fixture.dataDir, "rules.json");
		const indexBefore = await readFile(indexPath, "utf8");

		now = 2_000;
		const resolution = fixture.service.previewRule({
			id: created.id,
			css: "body { color: blue; }",
		});

		expect(resolution).toEqual({
			id: created.id,
			baseVersion: 1,
			entry: { css: "body { color: blue; }", baseVersion: 1 },
		});
		await expectNoChange(fixture, created);
		expect(await readFile(indexPath, "utf8")).toBe(indexBefore);
	});

	it("normalizes CRLF line endings in supplied CSS", async () => {
		const fixture = await createFixture();
		const created = await createRule(fixture);

		const resolution = fixture.service.previewRule({
			id: created.id,
			css: "body {\r\n\tcolor: red;\r\n}\r\n",
		});

		expect(resolution.entry?.css).toBe("body {\n\tcolor: red;\n}\n");
	});

	it("stamps the current committed version on every repeated set", async () => {
		let now = 1_000;
		const fixture = await createFixture({ now: () => now });
		const created = await createRule(fixture);
		const first = fixture.service.previewRule({
			id: created.id,
			css: "body { color: blue; }",
		});

		now = 2_000;
		await fixture.service.patchRuleCss({
			id: created.id,
			patches: [{ search: "red", replacement: "green" }],
		});
		const second = fixture.service.previewRule({
			id: created.id,
			css: "body { color: purple; }",
		});

		expect(first.baseVersion).toBe(1);
		expect(second.baseVersion).toBe(2);
		expect(second.entry).toEqual({
			css: "body { color: purple; }",
			baseVersion: 2,
		});
		expect(fixture.storage.getRule(created.id)?.version).toBe(2);
	});

	it("clears idempotently without changing rule state", async () => {
		const fixture = await createFixture();
		const created = await createRule(fixture);

		const first = fixture.service.previewRule({
			id: created.id,
			clear: true,
		});
		const second = fixture.service.previewRule({
			id: created.id,
			clear: true,
		});

		expect(first).toEqual({
			id: created.id,
			baseVersion: 1,
			entry: null,
		});
		expect(second).toEqual(first);
		await expectNoChange(fixture, created);
	});

	it("rejects unknown and tombstoned rules with their existing codes", async () => {
		const fixture = await createFixture();
		const created = await createRule(fixture);

		expectErrorCode(
			() => fixture.service.previewRule({ id: "missing", css: "body { }" }),
			"rule_not_found",
		);

		const tombstone = await fixture.service.deleteRule({ id: created.id });
		expectErrorCode(
			() =>
				fixture.service.previewRule({
					id: created.id,
					css: "body { color: blue; }",
				}),
			"rule_deleted",
		);
		expect(fixture.storage.getRule(created.id)).toEqual(tombstone);
	});

	it("rejects params that supply both actions or neither", async () => {
		const fixture = await createFixture();
		const created = await createRule(fixture);

		expectErrorCode(
			() =>
				fixture.service.previewRule({
					id: created.id,
					css: "body { }",
					clear: true,
				}),
			"invalid_params",
		);
		expectErrorCode(
			() => fixture.service.previewRule({ id: created.id }),
			"invalid_params",
		);
		expectErrorCode(
			() =>
				fixture.service.previewRule({
					id: created.id,
					css: "body { }",
					clear: false,
				}),
			"invalid_params",
		);
	});
});

/**
 * Assert that a failed operation left the record, stylesheet, and history
 * exactly as they were.
 */
async function expectNoChange(
	fixture: Fixture,
	before: StyleRule,
): Promise<void> {
	const after = fixture.storage.getRule(before.id);
	expect(after).toEqual(before);
	expect(await fixture.storage.listHistoryVersions(before.id)).toEqual(
		before.revisions.map((revision) => revision.version),
	);
	expect(await fixture.storage.readStylesheet(before.id)).toBe(before.css);
	expect(
		await fixture.storage.readHistorySnapshot(before.id, before.version),
	).toBe(before.css);
}
