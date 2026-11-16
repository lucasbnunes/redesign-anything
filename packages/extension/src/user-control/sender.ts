/**
 * Sender identity checks for the extension-local user-control bridge.
 *
 * Only this extension may use the bridge. An origin mutation that comes from
 * a content script must also agree with the sender tab's current origin, so
 * a page cannot pause an unrelated site.
 */
import { isHttpOrigin, type UserControlRequest } from "./contract";

/** The `chrome.runtime.MessageSender` fields the bridge reads. */
export interface MessageSenderLike {
	id?: string;
	url?: string;
	tab?: {
		id?: number;
		url?: string;
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read the sender fields from an unvalidated Chrome sender value. */
export function readMessageSender(raw: unknown): MessageSenderLike {
	if (!isRecord(raw)) {
		return {};
	}

	const sender: MessageSenderLike = {};
	if (typeof raw.id === "string") {
		sender.id = raw.id;
	}
	if (typeof raw.url === "string") {
		sender.url = raw.url;
	}

	const tab = raw.tab;
	if (isRecord(tab)) {
		const tabLike: { id?: number; url?: string } = {};
		if (typeof tab.id === "number") {
			tabLike.id = tab.id;
		}
		if (typeof tab.url === "string") {
			tabLike.url = tab.url;
		}
		sender.tab = tabLike;
	}

	return sender;
}

/** Whether the sender is this extension. */
export function isExtensionSender(
	sender: MessageSenderLike,
	extensionId: string,
): boolean {
	return extensionId.length > 0 && sender.id === extensionId;
}

/**
 * Resolve the sender tab's exact HTTP(S) origin.
 *
 * Returns `null` for an extension page (no tab), a restricted page, or any
 * URL this build cannot treat as a supported origin.
 */
export function senderTabOrigin(sender: MessageSenderLike): string | null {
	const url = sender.tab?.url ?? sender.url;
	if (url === undefined) {
		return null;
	}

	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return null;
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return null;
	}
	return isHttpOrigin(parsed.origin) ? parsed.origin : null;
}

/**
 * Return why a sender may not run a request, or `null` when it may.
 *
 * Extension pages (the Popup) have no tab, so they may mutate any exact
 * origin. A content-script sender must name its own tab origin.
 */
export function senderRejection(
	sender: MessageSenderLike,
	request: UserControlRequest,
	extensionId: string,
): string | null {
	if (!isExtensionSender(sender, extensionId)) {
		return "The request did not come from this extension";
	}

	if (request.operation !== "set_origin_paused") {
		return null;
	}

	// No tab means an extension page such as the Popup, not a page script.
	if (sender.tab === undefined) {
		return null;
	}

	const origin = senderTabOrigin(sender);
	if (origin === null) {
		return "The sender tab has no supported HTTP(S) origin";
	}
	if (origin !== request.params.origin) {
		return "The origin does not match the sender tab";
	}

	return null;
}
