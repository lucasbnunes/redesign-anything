/**
 * Leader-owned durable resources: storage, the rule service, and the watcher.
 *
 * Only a process that won the bridge election opens these resources, so a
 * follower never loads or repairs rule disk state on its own.
 */
import type { StyleRule } from "@redesign-anything/shared";
import {
	createLeaderApplication,
	type RuleApplication,
} from "./application.js";
import type { BrowserApplication } from "./browser-broker.js";
import { LeaderExtensionSync } from "./extension-sync.js";
import { RuleService } from "./service.js";
import { RuleStorage } from "./storage.js";
import type { ExternalStylesheetEdit } from "./watcher.js";
import { StylesheetWatcher } from "./watcher.js";

/**
 * Hooks the coordinator supplies to committed or external changes.
 */
export interface LeaderResourceOptions {
	dataDir: string;
	/**
	 * Browser delegate for the leader application.
	 *
	 * The coordinator passes the bridge's broker so browser calls reach the
	 * extension socket the bridge owns. Without one every browser call fails
	 * with `extension_unavailable`.
	 */
	browser?: BrowserApplication;
	/** Per-file watcher debounce override, mainly for tests. */
	debounceMs?: number;
	/** Called once per committed rule, after durability. */
	onCommittedRule?: (rule: StyleRule) => void | Promise<void>;
	/** Replaces the default external-edit commit. */
	onExternalEdit?: (
		edit: ExternalStylesheetEdit,
		storage: RuleStorage,
	) => void | Promise<void>;
	/** Replaces the default external-delete repair. */
	onExternalDelete?: (
		ruleId: string,
		storage: RuleStorage,
	) => void | Promise<void>;
}

/**
 * A live leader store and everything that feeds it.
 */
export interface LeaderResources {
	storage: RuleStorage;
	service: RuleService;
	watcher: StylesheetWatcher;
	sync: LeaderExtensionSync;
	application: RuleApplication;
	close: () => Promise<void>;
}

/**
 * Open storage, start watching, and build the leader application.
 */
export async function openLeaderResources(
	options: LeaderResourceOptions,
): Promise<LeaderResources> {
	const storage = await RuleStorage.open({ dataDir: options.dataDir });
	const service = new RuleService(
		storage,
		options.onCommittedRule === undefined
			? {}
			: { onCommitted: options.onCommittedRule },
	);

	const watcher = new StylesheetWatcher({
		stylesDir: storage.stylesDir,
		lookupRule: (ruleId) => storage.getRule(ruleId),
		onExternalEdit: async (edit) => {
			if (options.onExternalEdit !== undefined) {
				await options.onExternalEdit(edit, storage);
				return;
			}
			await service.applyExternalEdit(edit.ruleId, edit.css);
		},
		onExternalDelete: async (ruleId) => {
			if (options.onExternalDelete !== undefined) {
				await options.onExternalDelete(ruleId, storage);
				return;
			}
			const rule = storage.getRule(ruleId);
			if (rule !== undefined && rule.deletedAt === undefined) {
				await storage.writeStylesheet(ruleId, rule.css);
			}
		},
		...(options.debounceMs === undefined
			? {}
			: { debounceMs: options.debounceMs }),
	});

	const sync = new LeaderExtensionSync(storage);
	const unsubscribe = storage.subscribeStylesheetPlans((stylesheets) => {
		for (const stylesheet of stylesheets) {
			watcher.markExpected(stylesheet.path, stylesheet.css);
		}
	});

	try {
		await watcher.start();
	} catch (error) {
		unsubscribe();
		service.close();
		await watcher.stop();
		throw error;
	}

	return {
		storage,
		service,
		watcher,
		sync,
		application: createLeaderApplication(service, options.browser, sync),
		close: async () => {
			unsubscribe();
			service.close();
			await watcher.stop();
		},
	};
}
