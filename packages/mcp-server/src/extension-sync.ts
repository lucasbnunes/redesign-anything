/**
 * Leader-side synchronization with connected extension replicas.
 *
 * The leader owns the durable store. A connected extension starts with an
 * `extension-hello` summary set, both peers request the records they are
 * missing, and complete validated records move in both directions. Incoming
 * extension winners are committed through the storage single-writer queue
 * exactly as received, so synchronization never increments a version or
 * updates a timestamp.
 */
import type {
	CssPreviewEntry,
	ExtensionMessage,
	RuleSummary,
	StyleRule,
} from "@redesign-anything/shared";
import {
	compareRuleMetadata,
	compareRules,
	createRuleSummary,
	PROTOCOL_VERSION,
	reconcileRuleSummaries,
} from "@redesign-anything/shared";
import type { RuleStorage } from "./storage.js";

/**
 * The storage operations the synchronization layer needs.
 */
export type SyncStorage = Pick<
	RuleStorage,
	"applyMutation" | "getRule" | "listRules"
>;

/**
 * A connected peer the leader can send JSON messages to.
 */
export interface SyncSocket {
	send(data: string): void;
	close(): void;
}

/**
 * The bridge-facing contract for extension synchronization.
 *
 * Tests can supply a minimal implementation instead of a full leader store.
 */
export interface ExtensionSyncHandler {
	/** Register an extension socket that receives broadcasts. */
	add(socket: SyncSocket): void;
	/** Forget a closed extension socket. */
	remove(socket: SyncSocket): void;
	/** Push one committed record to every connected extension. */
	broadcast(rule: StyleRule): void;
	/** Handle one validated extension message. */
	handleMessage(
		socket: SyncSocket,
		message: ExtensionMessage,
	): Promise<void> | void;
}

/**
 * The result of merging incoming peer records.
 */
interface Acceptance {
	/** Records that were written to durable storage. */
	accepted: StyleRule[];
	/**
	 * Local records that won by the canonical tie-break while their conflict
	 * metadata matched. They must be returned to the peer so identical
	 * timestamps still converge.
	 */
	aliases: StyleRule[];
}

function compareIds(a: StyleRule, b: StyleRule): number {
	if (a.id < b.id) {
		return -1;
	}
	if (a.id > b.id) {
		return 1;
	}
	return 0;
}

/**
 * Key a rule list by ID for the shared reconciliation helpers.
 */
function toRuleMap(rules: readonly StyleRule[]): Map<string, StyleRule> {
	const map = new Map<string, StyleRule>();
	for (const rule of rules) {
		map.set(rule.id, rule);
	}
	return map;
}

function safeSend(socket: SyncSocket, payload: string): void {
	try {
		socket.send(payload);
	} catch {
		// A broken socket is removed by its own close handler; a failed write
		// must never block a durable commit or another peer's update.
	}
}

function encode(message: unknown): string {
	return JSON.stringify(message);
}

/**
 * Track extension sockets and reconcile their replicas with the leader store.
 */
export class LeaderExtensionSync implements ExtensionSyncHandler {
	readonly #storage: SyncStorage;
	readonly #sockets = new Set<SyncSocket>();

	constructor(storage: SyncStorage) {
		this.#storage = storage;
	}

	/** Number of connected extension peers. */
	get size(): number {
		return this.#sockets.size;
	}

	/** Register a new extension socket. */
	add(socket: SyncSocket): void {
		this.#sockets.add(socket);
	}

	/** Remove a closed extension socket. */
	remove(socket: SyncSocket): void {
		this.#sockets.delete(socket);
	}

	/**
	 * Push one committed record to every connected extension.
	 *
	 * Committed records already carry their final version and timestamps, so
	 * peers store them unchanged.
	 */
	broadcast(rule: StyleRule): void {
		const payload = encode({
			protocolVersion: PROTOCOL_VERSION,
			type: "rule-update",
			rule,
		});
		for (const socket of this.#sockets) {
			safeSend(socket, payload);
		}
	}

	/**
	 * Push one ephemeral preview set or clear to every connected extension.
	 *
	 * Content is sent only over the socket: it never enters storage,
	 * summaries, or reconciliation. A null entry clears the preview.
	 */
	broadcastPreview(ruleId: string, entry: CssPreviewEntry | null): void {
		const payload = encode({
			protocolVersion: PROTOCOL_VERSION,
			type: "preview-update",
			ruleId,
			entry,
		});
		for (const socket of this.#sockets) {
			safeSend(socket, payload);
		}
	}

	/**
	 * Summaries for every known local rule, including tombstones.
	 */
	localSummaries(): RuleSummary[] {
		return this.#storage.listRules().map(createRuleSummary);
	}

	/**
	 * Handle one validated extension message.
	 */
	async handleMessage(
		socket: SyncSocket,
		message: ExtensionMessage,
	): Promise<void> {
		switch (message.type) {
			case "extension-hello":
				await this.#handleSummaries(socket, message.summaries, true);
				return;
			case "rule-summaries":
				await this.#handleSummaries(socket, message.summaries, false);
				return;
			case "rule-request":
				this.#handleRequest(socket, message.ids);
				return;
			case "rule-transfer":
				await this.#handleIncoming(socket, message.rules);
				return;
			case "rule-update":
				await this.#handleIncoming(socket, [message.rule]);
				return;
			case "protocol-error":
				// The peer already reported a rejected message; no state change.
				return;
			case "ping":
				safeSend(
					socket,
					encode({ protocolVersion: PROTOCOL_VERSION, type: "pong" }),
				);
				return;
			case "pong":
				return;
		}
	}

	/**
	 * Compare a peer summary set with local state and request what is needed.
	 *
	 * Equal-metadata IDs are requested as well: the summary cannot reveal
	 * divergent content, and the complete-record canonical tie-break must run
	 * so both replicas converge deterministically.
	 */
	async #handleSummaries(
		socket: SyncSocket,
		summaries: readonly RuleSummary[],
		replyWithLocalSummaries: boolean,
	): Promise<void> {
		const local = this.#storage.listRules();
		const plan = reconcileRuleSummaries(toRuleMap(local), summaries);

		if (replyWithLocalSummaries) {
			safeSend(
				socket,
				encode({
					protocolVersion: PROTOCOL_VERSION,
					type: "rule-summaries",
					summaries: local.map(createRuleSummary),
				}),
			);
		}

		const ids = [...new Set([...plan.toRequest, ...plan.inSync])];
		if (ids.length > 0) {
			safeSend(
				socket,
				encode({
					protocolVersion: PROTOCOL_VERSION,
					type: "rule-request",
					ids,
				}),
			);
		}
	}

	/**
	 * Send complete local records, including tombstones, for requested IDs.
	 */
	#handleRequest(socket: SyncSocket, ids: readonly string[]): void {
		const rules: StyleRule[] = [];
		for (const id of ids) {
			const rule = this.#storage.getRule(id);
			if (rule !== undefined) {
				rules.push(rule);
			}
		}
		if (rules.length === 0) {
			return;
		}
		safeSend(
			socket,
			encode({
				protocolVersion: PROTOCOL_VERSION,
				type: "rule-transfer",
				rules,
			}),
		);
	}

	/**
	 * Durably accept peer winners without rewriting their metadata.
	 */
	async #handleIncoming(
		socket: SyncSocket,
		incoming: readonly StyleRule[],
	): Promise<void> {
		let acceptance: Acceptance;
		try {
			acceptance = await this.#accept(incoming);
		} catch (error) {
			this.#reportProtocolError(
				socket,
				"commit-failed",
				error instanceof Error ? error.message : String(error),
			);
			return;
		}

		// A local record that only wins by the canonical tie-break is sent
		// back so a peer with equal metadata converges to the same content.
		for (const rule of acceptance.aliases) {
			safeSend(
				socket,
				encode({
					protocolVersion: PROTOCOL_VERSION,
					type: "rule-update",
					rule,
				}),
			);
		}
	}

	/**
	 * Merge peer winners through the storage single-writer queue.
	 *
	 * The comparison runs inside the mutator with the queue's authoritative
	 * snapshot, so concurrent peers and local operations cannot resurrect an
	 * older record.
	 */
	async #accept(incoming: readonly StyleRule[]): Promise<Acceptance> {
		const sorted = [...incoming].sort(compareIds);
		const result = await this.#storage.applyMutation((current) => {
			const next = new Map(current);
			let changed = false;
			for (const rule of sorted) {
				const local = next.get(rule.id);
				if (local === undefined) {
					next.set(rule.id, rule);
					changed = true;
					continue;
				}
				if (compareRules(local, rule) < 0) {
					next.set(rule.id, rule);
					changed = true;
				}
			}
			return changed ? next : current;
		});

		if (!result.ok) {
			throw result.error;
		}

		const accepted = result.changes.changed;
		const acceptedIds = new Set(accepted.map((rule) => rule.id));
		const aliases: StyleRule[] = [];
		for (const rule of sorted) {
			if (acceptedIds.has(rule.id)) {
				continue;
			}
			const local = this.#storage.getRule(rule.id);
			if (
				local !== undefined &&
				compareRuleMetadata(local, rule) === 0 &&
				compareRules(local, rule) > 0
			) {
				aliases.push(local);
			}
		}

		return { accepted, aliases };
	}

	#reportProtocolError(
		socket: SyncSocket,
		code: string,
		message: string,
	): void {
		safeSend(
			socket,
			encode({
				protocolVersion: PROTOCOL_VERSION,
				type: "protocol-error",
				code,
				message,
			}),
		);
	}
}
