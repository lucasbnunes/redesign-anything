import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StyleRule } from "@redesign-anything/shared";

/**
 * Create a unique temporary directory owned by one test.
 */
export async function createTempDir(prefix: string): Promise<string> {
	return mkdtemp(join(tmpdir(), prefix));
}

/**
 * Remove a temporary directory and everything below it.
 */
export async function removeTempDir(path: string): Promise<void> {
	await rm(path, { recursive: true, force: true });
}

/**
 * Build a valid initial rule for storage tests.
 */
export function createTestRule(overrides: Partial<StyleRule> = {}): StyleRule {
	const createdAt = overrides.updatedAt ?? 1_000;
	return {
		id: "rule-1",
		name: "Example",
		urlPattern: "https://example.com/*",
		patternType: "glob",
		css: "body { color: red; }",
		enabled: true,
		version: 1,
		updatedAt: createdAt,
		revisions: [{ version: 1, createdAt }],
		...overrides,
	};
}

/**
 * Wait until a predicate is true, polling on real time.
 */
export async function waitFor(
	predicate: () => boolean,
	timeoutMs = 3_000,
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) {
			throw new Error("Timed out waiting for condition");
		}
		await delay(10);
	}
}

/**
 * Wait for a fixed real-time duration.
 */
export function delay(ms: number): Promise<void> {
	return new Promise((resolve) => {
		setTimeout(resolve, ms);
	});
}

/**
 * Reserve and immediately release a loopback port.
 *
 * Failover tests need a real, stable port so several in-process instances can
 * compete for exactly the same address.
 */
export async function getFreePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port =
				typeof address === "object" && address !== null ? address.port : 0;
			server.close(() => {
				resolve(port);
			});
		});
	});
}
