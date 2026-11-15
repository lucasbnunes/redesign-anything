import type { StyleRule } from "@redesign-anything/shared";
import { StyleRuleSchema } from "@redesign-anything/shared";
import { beforeEach, describe, expect, it } from "vitest";
import {
	CACHE_STORAGE_KEY,
	type CacheStorage,
	readStyleCache,
	selectCachedRules,
	writeStyleCache,
} from "./cache";

/** A complete valid rule fixture; each test overrides only what it needs. */
function makeRule(overrides: Partial<StyleRule> = {}): StyleRule {
	return {
		id: "rule-1",
		name: "Fixture rule",
		urlPattern: window.location.href,
		patternType: "exact",
		css: "body { color: red; }",
		enabled: true,
		version: 1,
		updatedAt: 1_700_000_000_000,
		revisions: [{ version: 1, createdAt: 1_700_000_000_000 }],
		...overrides,
	};
}

function seedCache(value: unknown): void {
	window.localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(value));
}

function validPayload(
	overrides: Partial<Record<string, unknown>> = {},
): Record<string, unknown> {
	return {
		cacheVersion: 1,
		origin: window.location.origin,
		url: window.location.href,
		paused: false,
		rules: [makeRule()],
		...overrides,
	};
}

function throwingStorage(error: Error): CacheStorage {
	return {
		getItem() {
			throw error;
		},
		setItem() {
			throw error;
		},
		removeItem() {
			throw error;
		},
	};
}

beforeEach(() => {
	window.localStorage.clear();
});

describe("readStyleCache", () => {
	it("restores a valid cache for the current origin", () => {
		const url = window.location.href;
		const otherRule = makeRule({
			id: "rule-other",
			urlPattern: `${window.location.origin}/another-page`,
		});
		const laterRule = makeRule({ id: "rule-b", priority: 10 });
		const earlierRule = makeRule({ id: "rule-a", priority: -5 });

		seedCache(
			validPayload({ rules: [laterRule, otherRule, earlierRule], url }),
		);

		const result = readStyleCache();

		expect(result.status).toBe("ok");
		expect(result.cache).not.toBeNull();
		expect(result.cache?.cacheVersion).toBe(1);
		expect(result.cache?.origin).toBe(window.location.origin);
		expect(result.cache?.url).toBe(url);
		expect(result.cache?.paused).toBe(false);

		// Reading keeps payload order; selection re-applies the cascade.
		expect(result.cache?.rules.map((rule) => rule.id)).toEqual([
			"rule-b",
			"rule-other",
			"rule-a",
		]);
		expect(
			result.cache?.rules.every(
				(rule) => StyleRuleSchema.safeParse(rule).success,
			),
		).toBe(true);

		const selection = selectCachedRules(result.cache, url);
		expect(selection.paused).toBe(false);
		expect(selection.rules.map((rule) => rule.id)).toEqual([
			"rule-a",
			"rule-b",
		]);
	});

	it("rejects a cache that belongs to another origin", () => {
		seedCache(validPayload({ origin: "https://stale.example" }));

		const result = readStyleCache();

		expect(result).toEqual({ status: "other-origin", cache: null });
	});

	it("rejects malformed JSON", () => {
		window.localStorage.setItem(CACHE_STORAGE_KEY, '{"cacheVersion":');

		const result = readStyleCache();

		expect(result).toEqual({ status: "invalid", cache: null });
	});

	it("rejects an unsupported cache version", () => {
		seedCache(validPayload({ cacheVersion: 2 }));

		expect(readStyleCache()).toEqual({ status: "invalid", cache: null });
	});

	it("rejects the whole cache when one rule violates the shared schema", () => {
		const validRule = makeRule({ id: "rule-valid" });
		const invalidRule = { ...makeRule({ id: "rule-invalid" }) };
		Object.assign(invalidRule, { patternType: "wildcard" });

		// Prove the rejection comes from the real shared schema.
		expect(StyleRuleSchema.safeParse(validRule).success).toBe(true);
		expect(StyleRuleSchema.safeParse(invalidRule).success).toBe(false);

		seedCache(validPayload({ rules: [validRule, invalidRule] }));

		expect(readStyleCache()).toEqual({ status: "invalid", cache: null });
	});

	it("returns an empty result when no cache entry exists", () => {
		expect(readStyleCache()).toEqual({ status: "empty", cache: null });
	});

	it("handles unavailable storage without throwing", () => {
		const storage = throwingStorage(
			new DOMException("Storage is blocked", "SecurityError"),
		);

		expect(readStyleCache({ storage })).toEqual({
			status: "unavailable",
			cache: null,
		});
		expect(writeStyleCache([makeRule()], false, { storage })).toBe(false);
	});
});

describe("writeStyleCache", () => {
	it("stores only active rules that match the current URL and the pause state", () => {
		const url = window.location.href;
		const matchingRule = makeRule({ id: "rule-match" });
		const disabledRule = makeRule({ id: "rule-disabled", enabled: false });
		const deletedRule = makeRule({ id: "rule-deleted", deletedAt: 1 });
		const otherUrlRule = makeRule({
			id: "rule-other",
			urlPattern: `${window.location.origin}/other-page`,
		});

		const written = writeStyleCache(
			[matchingRule, disabledRule, deletedRule, otherUrlRule],
			false,
		);

		expect(written).toBe(true);
		const result = readStyleCache();
		expect(result.status).toBe("ok");
		expect(result.cache?.origin).toBe(window.location.origin);
		expect(result.cache?.url).toBe(url);
		expect(result.cache?.paused).toBe(false);
		expect(result.cache?.rules.map((rule) => rule.id)).toEqual(["rule-match"]);
		expect(StyleRuleSchema.safeParse(result.cache?.rules[0]).success).toBe(
			true,
		);
	});

	it("persists a paused state and restores no styles", () => {
		expect(writeStyleCache([makeRule()], true)).toBe(true);

		const result = readStyleCache();
		expect(result.status).toBe("ok");
		expect(result.cache?.paused).toBe(true);

		const selection = selectCachedRules(result.cache, window.location.href);
		expect(selection).toEqual({ paused: true, rules: [] });
	});

	it("handles a quota failure without throwing or changing the stored cache", () => {
		const entries = new Map<string, string>([
			[CACHE_STORAGE_KEY, "previous-value"],
		]);
		const quotaStorage: CacheStorage = {
			getItem(key) {
				return entries.get(key) ?? null;
			},
			setItem() {
				throw new DOMException("Quota exceeded", "QuotaExceededError");
			},
			removeItem(key) {
				entries.delete(key);
			},
		};

		expect(
			writeStyleCache([makeRule()], false, { storage: quotaStorage }),
		).toBe(false);
		expect(entries.get(CACHE_STORAGE_KEY)).toBe("previous-value");
	});
});
