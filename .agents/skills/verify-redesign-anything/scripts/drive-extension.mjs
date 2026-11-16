#!/usr/bin/env node
/**
 * Launch Chrome with the built Redesign Anything extension and drive pages
 * over the DevTools protocol (no Playwright dependency needed).
 *
 * Usage:
 *   node drive-extension.mjs launch
 *   node drive-extension.mjs open   --url <url>
 *   node drive-extension.mjs eval   --target <id> --expression '<js>'
 *   node drive-extension.mjs eval   --target <id> --expression-file <path>
 *   node drive-extension.mjs probe  --target <id> [--out <file>]
 *   node drive-extension.mjs widget --target <id> [--out <file>]
 *   node drive-extension.mjs ax     --target <id> [--role r] [--name n] [--contains] [--out <file>]
 *   node drive-extension.mjs click  --target <id> --role <role> [--name <name> | --contains <text>]
 *   node drive-extension.mjs drag   --target <id> --role <role> [--name <name>]
 *                                   (--to-corner top-left|top-right|bottom-left|bottom-right | --to x,y | --dx n --dy n)
 *   node drive-extension.mjs popup  [--target <fixtureTargetId>] [--timeout <ms>] [--out <file>]
 *   node drive-extension.mjs extension-target --surface popup|sidepanel [--wait <ms>] [--allow-missing] [--out <file>]
 *   node drive-extension.mjs close  --target <id>
 *   node drive-extension.mjs screenshot --target <id> --file <path.png>
 *   node drive-extension.mjs targets
 *   node drive-extension.mjs tabs [--out <file>]
 *   node drive-extension.mjs activate --tab <chromeTabId> | --target <cdpTargetId>
 *   node drive-extension.mjs stop
 *
 * `probe` is the standard read: injected style tags, computed color of the
 * `[data-probe]` element, and the zero-FOUC localStorage cache summary.
 *
 * `widget` pierces the floating control's OPEN shadow root
 * (`host.shadowRoot`) and reports its controls, geometry, stacking, and hit
 * test. `ax`, `click`, and `drag` locate elements by CDP accessibility role and
 * name and then dispatch real `Input.dispatchMouseEvent` pointer events.
 * `popup` calls the REAL `chrome.action.openPopup()` inside the extension
 * service worker and locates the resulting action surface target by extension
 * ID; it reports a typed `unsupported_browser`-family error instead of opening
 * an extension page in a normal tab. `extension-target` discovers one built
 * surface (Popup or Side Panel) by extension ID.
 *
 * `tabs` maps numeric Chrome tab IDs (the IDs `list_tabs` and `capture_screenshot`
 * accept) to string CDP target IDs (the IDs every other command accepts). The
 * mapping matches URLs exactly, so open fixture tabs with distinct query
 * strings when a run needs more than one.
 *
 * `screenshot` uses CDP `Page.captureScreenshot`; it does not exercise the MCP
 * `capture_screenshot` tool, which goes through the extension and Chrome's
 * capture quota.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	CACHE_STORAGE_KEY,
	evidenceDir,
	extensionDistPath,
	fail,
	findChromeBinary,
	isAlive,
	killPid,
	loadState,
	newRunId,
	saveState,
	sleep,
	waitUntilDead,
} from "./lib-state.mjs";

/** Minimal DevTools-protocol client over Node's native WebSocket. */
class Cdp {
	constructor(url) {
		this.url = url;
		this.nextId = 1;
		this.pending = new Map();
		this.ws = new WebSocket(url);
		this.ws.addEventListener("message", (event) => {
			const message = JSON.parse(event.data);
			if (typeof message.id === "number" && this.pending.has(message.id)) {
				const entry = this.pending.get(message.id);
				clearTimeout(entry.timer);
				this.pending.delete(message.id);
				if (message.error) {
					entry.reject(new Error(`${message.error.message} (${message.error.code ?? ""})`));
				} else {
					entry.resolve(message.result);
				}
			}
		});
		this.opened = new Promise((resolve, reject) => {
			this.ws.addEventListener("open", resolve);
			this.ws.addEventListener("error", () => reject(new Error(`WebSocket error for ${url}`)));
		});
	}

	async send(method, params = {}) {
		await this.opened;
		const id = this.nextId;
		this.nextId += 1;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`timeout waiting for ${method}`));
			}, 15_000);
			this.pending.set(id, { resolve, reject, timer });
			this.ws.send(JSON.stringify({ id, method, params }));
		});
	}

	close() {
		try {
			this.ws.close();
		} catch {
			// ignore
		}
	}
}

async function httpJson(url, method = "GET") {
	const response = await fetch(url, { method });
	if (!response.ok) {
		throw new Error(`${method} ${url} -> ${response.status}`);
	}
	return response.json();
}

async function debugTargets(state) {
	const list = await httpJson(`http://127.0.0.1:${state.chrome.port}/json/list`);
	return list.filter((target) => target.type === "page");
}

async function allTargets(state) {
	return httpJson(`http://127.0.0.1:${state.chrome.port}/json/list`);
}

async function withTargetSession(state, targetId, fn) {
	const targets = await allTargets(state);
	const target = targets.find((item) => item.id === targetId);
	if (!target) {
		throw new Error(
			`Target ${targetId} not found. Open targets: ${targets.map((item) => `${item.id} ${item.url}`).join("; ") || "none"}`,
		);
	}
	const cdp = new Cdp(target.webSocketDebuggerUrl);
	try {
		return await fn(cdp);
	} finally {
		cdp.close();
	}
}

/** The expression run inside the extension service worker to read Chrome tabs. */
const CHROME_TABS_EXPRESSION = `(async () => {
  const tabs = await chrome.tabs.query({});
  return tabs.map((tab) => ({
    tabId: tab.id ?? null,
    windowId: tab.windowId ?? null,
    url: typeof tab.url === "string" ? tab.url : "",
    title: typeof tab.title === "string" ? tab.title : "",
    active: tab.active === true,
  }));
})()`;

/** Find the extension's service worker target (the only Chrome-tab oracle). */
async function serviceWorkerTarget(state) {
	const targets = await allTargets(state);
	const worker = targets.find(
		(item) => item.type === "service_worker" && item.url.includes("service-worker-loader.js"),
	);
	if (!worker) {
		throw new Error(
			`No extension service worker target. Loaded targets: ${targets.map((item) => `${item.type} ${item.url}`).join("; ") || "none"}. Run \`drive-extension.mjs launch\` and check the extension build.`,
		);
	}
	return worker;
}

/** Read Chrome tab metadata through the extension service worker. */
async function chromeTabs(state) {
	const worker = await serviceWorkerTarget(state);
	const value = await evaluate(state, worker.id, CHROME_TABS_EXPRESSION);
	return Array.isArray(value) ? value : [];
}

/**
 * Pair numeric Chrome tab IDs with string CDP target IDs.
 *
 * URLs are matched exactly and each CDP page is used at most once, so two tabs
 * with the same URL cannot be told apart. Open fixture tabs with distinct
 * query strings (`?tab=a`, `?tab=b`) when the mapping must be deterministic.
 */
function mapChromeTabs(tabs, targets) {
	const pages = targets.filter((target) => target.type === "page");
	const used = new Set();
	return tabs.map((tab) => {
		const match = pages.find((page) => !used.has(page.id) && page.url === tab.url);
		if (match) {
			used.add(match.id);
		}
		return {
			...tab,
			cdpTargetId: match ? match.id : null,
			cdpTargetTitle: match ? match.title : null,
		};
	});
}

async function listTabs(state, out) {
	const tabs = await chromeTabs(state);
	const targets = await allTargets(state);
	const mapping = mapChromeTabs(tabs, targets);
	const payload = {
		ok: true,
		chromeTabs: tabs,
		cdpPageTargets: targets
			.filter((target) => target.type === "page")
			.map((target) => ({ id: target.id, url: target.url, title: target.title })),
		mapping,
		unmapped: mapping.filter((entry) => entry.cdpTargetId === null).map((entry) => entry.tabId),
	};
	const text = `${JSON.stringify(payload, null, 2)}\n`;
	if (out) {
		fs.writeFileSync(out, text);
	}
	process.stdout.write(text);
}

/**
 * Activate one tab deterministically over CDP.
 *
 * The caller names either the numeric Chrome tab ID (mapped to its CDP target)
 * or a CDP target ID directly. Success requires the extension to report that
 * tab active afterwards, so a silent no-op is not reported as activation.
 */
async function activate(state, options, out) {
	const tabs = await chromeTabs(state);
	const targets = await allTargets(state);
	const mapping = mapChromeTabs(tabs, targets);
	const before = mapping
		.filter((entry) => entry.active)
		.map((entry) => ({ tabId: entry.tabId, windowId: entry.windowId, url: entry.url }));

	let entry;
	if (options["--tab"] !== undefined) {
		if (options["--tab"] === true) {
			throw new Error("--tab needs a numeric Chrome tab ID value");
		}
		const tabId = Number(options["--tab"]);
		if (!Number.isInteger(tabId) || tabId <= 0) {
			throw new Error(
				`--tab needs a positive numeric Chrome tab ID (from \`tabs\` or \`list_tabs\`), not ${JSON.stringify(options["--tab"])}. A CDP target ID is a string; use --target for it.`,
			);
		}
		entry = mapping.find((item) => item.tabId === tabId);
		if (!entry) {
			throw new Error(
				`Chrome tab ${tabId} is not open. Known tab IDs: ${mapping.map((item) => item.tabId).join(", ") || "none"}.`,
			);
		}
		if (!entry.cdpTargetId) {
			throw new Error(
				`Chrome tab ${tabId} (${entry.url || "no URL"}) has no CDP page target. Restricted pages cannot be activated over CDP.`,
			);
		}
	} else if (options["--target"] !== undefined) {
		if (options["--target"] === true) {
			throw new Error("--target needs a string CDP target ID value");
		}
		const targetId = options["--target"];
		entry = mapping.find((item) => item.cdpTargetId === targetId);
		if (!entry) {
			throw new Error(
				`CDP target ${targetId} is not a mapped page. Run \`tabs\` first; target IDs are strings, Chrome tab IDs are numbers.`,
			);
		}
	} else {
		throw new Error("activate needs --tab <chromeTabId> or --target <cdpTargetId>");
	}

	await withTargetSession(state, entry.cdpTargetId, async (cdp) => {
		await cdp.send("Page.bringToFront");
	});

	const deadline = Date.now() + 5_000;
	let after = null;
	while (Date.now() < deadline) {
		const current = await chromeTabs(state);
		const active = current.find((tab) => tab.tabId === entry.tabId && tab.active === true);
		if (active) {
			after = { tabId: active.tabId, windowId: active.windowId, url: active.url };
			break;
		}
		await sleep(100);
	}
	if (after === null) {
		throw new Error(
			`Tab ${entry.tabId} did not become active within 5s; the extension still reports another active tab.`,
		);
	}

	const payload = {
		ok: true,
		via: "cdp",
		tabId: entry.tabId,
		targetId: entry.cdpTargetId,
		windowId: entry.windowId,
		before,
		after,
	};
	const text = `${JSON.stringify(payload, null, 2)}\n`;
	if (out) {
		fs.writeFileSync(out, text);
	}
	process.stdout.write(text);
}

/**
 * A browser that cannot present or expose one of the Slice 4 surfaces.
 *
 * The design requires an honest unverified report instead of substituting an
 * ordinary extension-page tab for the real toolbar Popup. Commands that need
 * the real surface throw this error, which the CLI prints as a typed JSON
 * failure (`code`) and never as a stack trace.
 */
class UnsupportedBrowserError extends Error {
	constructor(code, message, detail = {}) {
		super(message);
		this.name = "UnsupportedBrowserError";
		this.code = code;
		this.detail = detail;
	}
}

/** Built surfaces the helpers can discover, relative to the extension root. */
const SURFACE_PATHS = {
	popup: "src/popup/index.html",
	sidepanel: "src/sidepanel/index.html",
};

/** The extension ID that owns the loaded service worker. */
async function extensionId(state) {
	const worker = await serviceWorkerTarget(state);
	const match = /^chrome-extension:\/\/([a-p]{32})\//.exec(worker.url);
	if (!match) {
		throw new UnsupportedBrowserError(
			"extension_identity_unavailable",
			`Cannot read the extension ID from the service worker URL ${worker.url}.`,
			{ workerUrl: worker.url },
		);
	}
	return match[1];
}

/** The exact URL prefix of one built surface. */
function surfacePrefix(id, surface) {
	return `chrome-extension://${id}/${SURFACE_PATHS[surface]}`;
}

/** All CDP targets that belong to the given built surface. */
async function surfaceTargets(state, surface) {
	const id = await extensionId(state);
	const prefix = surfacePrefix(id, surface);
	const targets = await allTargets(state);
	return {
		id,
		prefix,
		targets: targets.filter((target) => target.url.startsWith(prefix)),
	};
}

/** Poll until a surface target appears, or return null at the deadline. */
async function waitForSurfaceTarget(state, surface, timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	let last = { id: null, prefix: null, targets: [] };
	while (Date.now() < deadline) {
		last = await surfaceTargets(state, surface);
		if (last.targets.length > 0) {
			return last;
		}
		await sleep(150);
	}
	return last;
}

/**
 * Open the REAL toolbar Popup and find its CDP target.
 *
 * `chrome.action.openPopup()` runs inside the loaded extension's service
 * worker — the same extension-evaluation channel `tabs` already uses — so the
 * browser creates the actual action surface anchored to the toolbar. The
 * target is then located dynamically by extension ID, never by opening an
 * extension HTML page in a normal tab.
 */
async function openPopup(state, options, out) {
	const timeoutMs = options["--timeout"] === undefined ? 8_000 : Number(options["--timeout"]);
	if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
		throw new Error("--timeout needs a positive number of milliseconds");
	}

	const worker = await serviceWorkerTarget(state);

	// The real action surface is anchored to the focused browser window, so
	// optionally bring the intended tab to the front first (the caller names
	// the fixture tab, exactly as a user would focus it before clicking the
	// toolbar icon).
	if (options["--target"] !== undefined) {
		if (options["--target"] === true) {
			throw new Error("--target needs a string CDP target ID value");
		}
		await withTargetSession(state, options["--target"], async (cdp) => {
			await cdp.send("Page.bringToFront");
		});
	}

	const tabsBefore = await chromeTabs(state);
	const targetsBefore = await allTargets(state);
	const openResult = await evaluate(
		state,
		worker.id,
		`(async () => {
  if (typeof chrome === "undefined" || !chrome.action || typeof chrome.action.openPopup !== "function") {
    return { supported: false, reason: "chrome.action.openPopup is unavailable" };
  }
  try {
    await chrome.action.openPopup();
    return { supported: true, opened: true };
  } catch (error) {
    return { supported: true, opened: false, reason: String(error) };
  }
})()`,
	);

	if (openResult?.supported !== true) {
		throw new UnsupportedBrowserError(
			"unsupported_browser",
			"This browser cannot open the real toolbar Popup: chrome.action.openPopup() is not available in the extension service worker. The Popup path stays unverified; an extension HTML tab is not a substitute.",
			{ workerUrl: worker.url, reason: openResult?.reason ?? null },
		);
	}
	if (openResult.opened !== true) {
		throw new UnsupportedBrowserError(
			"popup_open_failed",
			`chrome.action.openPopup() was rejected by this browser build: ${openResult.reason}. The Popup path stays unverified.`,
			{ workerUrl: worker.url },
		);
	}

	const found = await waitForSurfaceTarget(state, "popup", timeoutMs);
	if (found.targets.length === 0) {
		throw new UnsupportedBrowserError(
			"popup_target_not_found",
			`chrome.action.openPopup() resolved but no CDP target appeared for ${found.prefix} within ${timeoutMs}ms. This browser build does not expose the action surface to CDP, so the Popup path stays unverified.`,
			{
				extensionId: found.id,
				expectedPrefix: found.prefix,
				targets: (await allTargets(state)).map((target) => ({
					id: target.id,
					type: target.type,
					url: target.url,
				})),
			},
		);
	}

	const popup = found.targets[0];
	const tabsAfter = await chromeTabs(state);
	const targetsAfter = await allTargets(state);
	const payload = {
		ok: true,
		surface: "popup",
		extensionId: found.id,
		popupTargetId: popup.id,
		popupTargetType: popup.type,
		popupUrl: popup.url,
		popupTitle: popup.title,
		via: "chrome.action.openPopup in the extension service worker",
		workerTargetId: worker.id,
		tabCount: { before: tabsBefore.length, after: tabsAfter.length },
		chromeTabDelta: tabsAfter.length - tabsBefore.length,
		// The action surface has the extension's own origin URL, but it is a
		// popup window target, not a tab: the Chrome tab count above proves no
		// tab was created for it.
		extensionOwnedTarget: popup.url.startsWith(`chrome-extension://${found.id}/`),
		targetsBefore: targetsBefore.map((target) => ({
			id: target.id,
			type: target.type,
			url: target.url,
		})),
		targetsAfter: targetsAfter.map((target) => ({
			id: target.id,
			type: target.type,
			url: target.url,
		})),
	};
	const text = `${JSON.stringify(payload, null, 2)}\n`;
	if (out) {
		fs.writeFileSync(out, text);
	}
	process.stdout.write(text);
}

/** Discover one built surface target, optionally waiting for it to appear. */
async function extensionTarget(state, options, out) {
	const surface = options["--surface"];
	if (surface !== "popup" && surface !== "sidepanel") {
		throw new Error("--surface must be popup or sidepanel");
	}
	const waitMs = options["--wait"] === undefined ? 0 : Number(options["--wait"]);
	if (!Number.isFinite(waitMs) || waitMs < 0) {
		throw new Error("--wait needs a non-negative number of milliseconds");
	}

	const found = await waitForSurfaceTarget(state, surface, waitMs);
	if (found.targets.length === 0 && options["--allow-missing"] !== true) {
		throw new UnsupportedBrowserError(
			"surface_target_not_found",
			`No CDP target found for the ${surface} surface (${found.prefix}) after ${waitMs}ms.`,
			{
				extensionId: found.id,
				expectedPrefix: found.prefix,
				surface,
			},
		);
	}

	const payload = {
		ok: true,
		surface,
		extensionId: found.id,
		expectedPrefix: found.prefix,
		found: found.targets.length > 0,
		targets: found.targets.map((target) => ({
			id: target.id,
			type: target.type,
			url: target.url,
			title: target.title,
		})),
	};
	const text = `${JSON.stringify(payload, null, 2)}\n`;
	if (out) {
		fs.writeFileSync(out, text);
	}
	process.stdout.write(text);
}

/**
 * Read the full accessibility tree of a target.
 *
 * The tree is the same accessibility data assistive technology receives; it
 * flattens open shadow roots, so role and name lookups reach the widget's
 * shadow content and the Popup controls alike.
 */
async function accessibilityNodes(cdp) {
	await cdp.send("Accessibility.enable");
	const tree = await cdp.send("Accessibility.getFullAXTree", {});
	return tree.nodes
		.filter((node) => node.ignored !== true)
		.map((node) => {
			const properties = Array.isArray(node.properties) ? node.properties : [];
			const property = (name) => {
				const entry = properties.find((item) => item.name === name);
				return entry === undefined ? undefined : entry.value?.value;
			};
			return {
				role: node.role?.value ?? null,
				name: typeof node.name?.value === "string" ? node.name.value : "",
				value: node.value?.value ?? null,
				backendDOMNodeId: node.backendDOMNodeId ?? null,
				disabled: property("disabled") === true,
				checked: property("checked"),
				expanded: property("expanded"),
				focused: property("focused"),
			};
		});
}

/** Match one accessibility node by exact role and (optionally) exact name. */
function matchAccessibilityNode(nodes, role, name, contains) {
	return nodes.filter((node) => {
		if (role !== undefined && node.role !== role) {
			return false;
		}
		if (name === undefined) {
			return true;
		}
		if (contains) {
			return node.name.includes(name);
		}
		return node.name === name;
	});
}

/** The viewport rectangle of one backend DOM node. */
async function backendNodeRect(cdp, objectId) {
	const result = await cdp.send("Runtime.callFunctionOn", {
		objectId,
		returnByValue: true,
		functionDeclaration: `function () {
  const rect = this.getBoundingClientRect();
  return {
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    tag: this.tagName ?? null,
    type: this.getAttribute ? this.getAttribute("type") : null,
    text: (this.innerText ?? this.textContent ?? "").trim().slice(0, 120),
  };
}`,
	});
	return result.result?.value ?? null;
}

/** Resolve a backend DOM node to a runtime object usable by DOM calls. */
async function backendNodeObject(cdp, backendDOMNodeId) {
	const resolved = await cdp.send("DOM.resolveNode", { backendNodeId: backendDOMNodeId });
	return resolved.object?.objectId ?? null;
}

/** Scroll one element into the viewport centre. */
async function scrollIntoView(cdp, objectId) {
	await cdp.send("Runtime.callFunctionOn", {
		objectId,
		returnByValue: true,
		functionDeclaration: `function () {
  this.scrollIntoView({ block: "center", inline: "center" });
  return true;
}`,
	});
}

/**
 * Find a point that really receives pointer input for an accessible element.
 *
 * React Aria (and CSS visually-hidden patterns) keep the semantic `input`
 * clipped inside a 1×1 wrapper while the clickable surface is the ancestor
 * label. Hit testing the clipped input would land on an unrelated row, so the
 * helper ascends to the nearest ancestor whose centre is the topmost hit and
 * reports which element received the pointer.
 */
async function hitTestablePoint(cdp, objectId) {
	const result = await cdp.send("Runtime.callFunctionOn", {
		objectId,
		returnByValue: true,
		functionDeclaration: `function () {
  const self = this;
  const isHit = (node) => {
    if (typeof node.getBoundingClientRect !== "function") return null;
    const rect = node.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    // A node inside a shadow root must be hit-tested in its own tree:
    // document.elementFromPoint() retargets the result to the host.
    const root = node.getRootNode();
    const scope = root && typeof root.elementFromPoint === "function" ? root : document;
    const hit = scope.elementFromPoint(x, y);
    if (hit === null) return null;
    if (hit === node || node.contains(hit)) {
      return { x, y, hitTag: hit.tagName };
    }
    return null;
  };
  const parentOf = (node) => {
    if (node.parentElement !== null) return node.parentElement;
    const root = node.getRootNode();
    return root && root.host ? root.host : null;
  };
  const own = isHit(self);
  if (own !== null) {
    return { ...own, via: self.tagName.toLowerCase(), viaSlot: self.getAttribute("data-slot") };
  }
  let node = parentOf(self);
  const guard = new Set();
  while (node !== null && guard.size < 32) {
    if (guard.has(node)) break;
    guard.add(node);
    const found = isHit(node);
    if (found !== null) {
      return {
        ...found,
        via: node.tagName.toLowerCase(),
        viaSlot: node.getAttribute ? node.getAttribute("data-slot") : null,
      };
    }
    node = parentOf(node);
  }
  return null;
}`,
	});
	return result.result?.value ?? null;
}

/** Resolve an accessibility locator into one visible, positioned element. */
async function locate(cdp, options) {
	const role = options["--role"];
	const name = options["--name"];
	const contains = options["--contains"] !== undefined;
	if (typeof role !== "string" || role.length === 0) {
		throw new Error("A locator needs --role <role>");
	}
	if (name !== undefined && name !== true && typeof name !== "string") {
		throw new Error("--name needs a string");
	}
	const requestedIndex = options["--index"] === undefined ? 0 : Number(options["--index"]);
	if (!Number.isInteger(requestedIndex) || requestedIndex < 0) {
		throw new Error("--index needs a non-negative integer");
	}

	const nodes = await accessibilityNodes(cdp);
	const matches = matchAccessibilityNode(
		nodes,
		role,
		typeof name === "string" ? name : undefined,
		contains,
	);
	if (matches.length === 0) {
		const nearby = nodes
			.filter((node) => node.role === role)
			.slice(0, 12)
			.map((node) => `${node.role}:${JSON.stringify(node.name)}`);
		throw new Error(
			`No accessible ${role} matched ${JSON.stringify(name ?? "*")}. ${role} nodes on the target: ${nearby.join(", ") || "none"}`,
		);
	}

	await cdp.send("DOM.enable");
	const located = [];
	for (const node of matches) {
		if (node.backendDOMNodeId === null) {
			continue;
		}
		const objectId = await backendNodeObject(cdp, node.backendDOMNodeId);
		if (objectId === null) {
			continue;
		}
		let rect = await backendNodeRect(cdp, objectId);
		if (rect === null || rect.width <= 0 || rect.height <= 0) {
			continue;
		}
		const viewport = await cdp.send("Runtime.evaluate", {
			expression: "({ width: window.innerWidth, height: window.innerHeight })",
			returnByValue: true,
		});
		const size = viewport.result?.value ?? { width: 0, height: 0 };
		const centre = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
		const offscreen =
			centre.x < 0 || centre.y < 0 || centre.x > size.width || centre.y > size.height;
		if (offscreen) {
			await scrollIntoView(cdp, objectId);
			await sleep(120);
			rect = await backendNodeRect(cdp, objectId);
			if (rect === null || rect.width <= 0 || rect.height <= 0) {
				continue;
			}
		}
		const point = await hitTestablePoint(cdp, objectId);
		located.push({
			node,
			rect,
			scrolledIntoView: offscreen,
			point: point === null ? null : { x: point.x, y: point.y },
			pointVia: point === null ? null : `${point.via}${point.viaSlot ? `[data-slot=${point.viaSlot}]` : ""}`,
		});
	}
	if (located.length === 0) {
		throw new Error(
			`Accessible ${role} ${JSON.stringify(name ?? "*")} has no visible box; it cannot be clicked by pointer.`,
		);
	}
	const chosen = located[Math.min(requestedIndex, located.length - 1)];
	if (chosen.point === null) {
		throw new Error(
			`Accessible ${role} ${JSON.stringify(name ?? "*")} has no pointer-receiving point: every ancestor is clipped or covered, so a real pointer click cannot reach it.`,
		);
	}
	return {
		...chosen,
		candidates: located.length,
	};
}

/** Dispatch one trusted pointer press/release at a viewport point. */
async function pointerClick(cdp, point) {
	await cdp.send("Input.dispatchMouseEvent", {
		type: "mouseMoved",
		x: point.x,
		y: point.y,
		buttons: 0,
	});
	await cdp.send("Input.dispatchMouseEvent", {
		type: "mousePressed",
		x: point.x,
		y: point.y,
		button: "left",
		buttons: 1,
		clickCount: 1,
	});
	await sleep(30);
	await cdp.send("Input.dispatchMouseEvent", {
		type: "mouseReleased",
		x: point.x,
		y: point.y,
		button: "left",
		buttons: 0,
		clickCount: 1,
	});
}

/** Click the element matched by an accessibility role/name locator. */
async function clickByRole(state, options, out) {
	return withTargetSession(state, options["--target"], async (cdp) => {
		const target = await locate(cdp, options);
		if (target.node.disabled) {
			throw new Error(
				`Refusing to click disabled ${target.node.role} ${JSON.stringify(target.node.name)}; a disabled control cannot prove the user path.`,
			);
		}
		await pointerClick(cdp, target.point);
		const payload = {
			ok: true,
			action: "click",
			via: "CDP Input.dispatchMouseEvent (mousePressed/mouseReleased)",
			matched: {
				role: target.node.role,
				name: target.node.name,
				disabled: target.node.disabled,
				checked: target.node.checked ?? null,
				rect: target.rect,
			},
			point: target.point,
			pointVia: target.pointVia,
			candidates: target.candidates,
			scrolledIntoView: target.scrolledIntoView,
		};
		const text = `${JSON.stringify(payload, null, 2)}\n`;
		if (out) {
			fs.writeFileSync(out, text);
		}
		process.stdout.write(text);
	});
}

/** Parse `--dx`/`--dy`, `--to x,y`, or `--to-corner` into a destination. */
async function dragDestination(cdp, options, start) {
	const corner = options["--to-corner"];
	if (typeof corner === "string") {
		if (!["top-left", "top-right", "bottom-left", "bottom-right"].includes(corner)) {
			throw new Error("--to-corner must be top-left, top-right, bottom-left, or bottom-right");
		}
		const size = await cdp.send("Runtime.evaluate", {
			expression: "({ width: window.innerWidth, height: window.innerHeight })",
			returnByValue: true,
		});
		const viewport = size.result.value;
		const inset = 48;
		return {
			x: corner.endsWith("right") ? viewport.width - inset : inset,
			y: corner.startsWith("bottom") ? viewport.height - inset : inset,
			viewport,
		};
	}

	const to = options["--to"];
	if (typeof to === "string") {
		const [x, y] = to.split(",").map((value) => Number(value.trim()));
		if (!Number.isFinite(x) || !Number.isFinite(y)) {
			throw new Error("--to needs coordinates as x,y");
		}
		return { x, y };
	}

	const dx = options["--dx"] === undefined ? 0 : Number(options["--dx"]);
	const dy = options["--dy"] === undefined ? 0 : Number(options["--dy"]);
	if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
		throw new Error("--dx and --dy need numbers");
	}
	return { x: start.x + dx, y: start.y + dy };
}

/**
 * Drag the element matched by an accessibility locator.
 *
 * Real CDP mouse events with pointer movement are dispatched, so the page sees
 * a genuine drag instead of a synthetic pointer event. The default path moves
 * well past the control's 4 px activation threshold, and the helper reports the
 * travelled distance so evidence can prove the threshold was exceeded.
 */
async function dragByRole(state, options, out) {
	const steps = options["--steps"] === undefined ? 10 : Number(options["--steps"]);
	if (!Number.isInteger(steps) || steps < 2) {
		throw new Error("--steps needs an integer of at least 2");
	}

	return withTargetSession(state, options["--target"], async (cdp) => {
		const target = await locate(cdp, options);
		const destination = await dragDestination(cdp, options, target.point);
		const movedPx = Math.hypot(destination.x - target.point.x, destination.y - target.point.y);
		if (movedPx < 8) {
			throw new Error(
				`The requested drag moves only ${movedPx.toFixed(1)}px; the control's activation threshold is 4px, so choose a larger distance.`,
			);
		}

		const path = [{ x: target.point.x, y: target.point.y }];
		await cdp.send("Input.dispatchMouseEvent", {
			type: "mouseMoved",
			x: target.point.x,
			y: target.point.y,
			buttons: 0,
		});
		await cdp.send("Input.dispatchMouseEvent", {
			type: "mousePressed",
			x: target.point.x,
			y: target.point.y,
			button: "left",
			buttons: 1,
			clickCount: 1,
		});

		for (let step = 1; step <= steps; step += 1) {
			// Ease in: the first movement must be small enough to stay inside
			// the pressed element so the page can set pointer capture before
			// the pointer leaves it. A real drag moves in small increments;
			// one large jump would deliver the first move to another element
			// and the interaction would never start.
			const fraction = (step / steps) ** 2;
			const point = {
				x: target.point.x + (destination.x - target.point.x) * fraction,
				y: target.point.y + (destination.y - target.point.y) * fraction,
			};
			path.push(point);
			await cdp.send("Input.dispatchMouseEvent", {
				type: "mouseMoved",
				x: point.x,
				y: point.y,
				button: "left",
				buttons: 1,
			});
			await sleep(20);
		}

		await cdp.send("Input.dispatchMouseEvent", {
			type: "mouseReleased",
			x: destination.x,
			y: destination.y,
			button: "left",
			buttons: 0,
			clickCount: 1,
		});
		await sleep(250);

		// The released control often re-places itself (corner snapping), so the
		// after-rect is read through a fresh accessibility lookup.
		const after = await locate(cdp, options);
		const payload = {
			ok: true,
			action: "drag",
			via: "CDP Input.dispatchMouseEvent (mousePressed/mouseMoved/mouseReleased)",
			matched: {
				role: target.node.role,
				name: target.node.name,
				disabled: target.node.disabled,
			},
			start: target.point,
			destination,
			movedPx: Math.round(movedPx * 10) / 10,
			activationThresholdPx: 4,
			exceedsThreshold: movedPx > 4,
			steps,
			path,
			before: target.rect,
			after: after.rect,
			scrolledIntoView: target.scrolledIntoView,
		};
		const text = `${JSON.stringify(payload, null, 2)}\n`;
		if (out) {
			fs.writeFileSync(out, text);
		}
		process.stdout.write(text);
	});
}

/**
 * Independent Shadow DOM probe for the floating control.
 *
 * The script reads the extension-owned host and pierces its OPEN shadow root
 * with `host.shadowRoot`. It reads no page fixture state, so the result stays
 * independent of the page-side `__verifyFloatingToggleProbe` helper.
 */
const WIDGET_PROBE_SCRIPT = `(() => {
  const hosts = [...document.querySelectorAll("[data-redesign-anything-floating-toggle]")];
  const host = hosts[0] ?? null;
  const base = { url: location.href, hostCount: hosts.length, present: host !== null };
  if (host === null) {
    return { ...base, shadowRootOpen: false, controls: [], alert: null };
  }
  const root = host.shadowRoot;
  const rect = host.getBoundingClientRect();
  const computed = getComputedStyle(host);
  const controls = root
    ? [...root.querySelectorAll("button")].map((button) => ({
        name: (button.getAttribute("aria-label") || button.textContent || "").trim(),
        disabled: button.disabled,
      }))
    : [];
  const surface = root ? root.querySelector(".surface") : null;
  const surfaceRect = surface ? surface.getBoundingClientRect() : null;
  const point = surfaceRect
    ? { x: surfaceRect.left + surfaceRect.width / 2, y: surfaceRect.top + surfaceRect.height / 2 }
    : { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  const hitHost = document.elementFromPoint(point.x, point.y);
  const hitInner = root ? root.elementFromPoint(point.x, point.y) : null;
  return {
    ...base,
    shadowRootOpen: root !== null,
    shadowStyleLength: root
      ? [...root.querySelectorAll("style")].reduce((total, style) => total + (style.textContent || "").length, 0)
      : 0,
    host: {
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      computed: {
        position: computed.position,
        display: computed.display,
        zIndex: computed.zIndex,
        visibility: computed.visibility,
        opacity: computed.opacity,
        transform: computed.transform,
        margin: computed.margin,
      },
      inline: {
        position: host.style.getPropertyValue("position"),
        display: host.style.getPropertyValue("display"),
        zIndex: host.style.getPropertyValue("z-index"),
        visibility: host.style.getPropertyValue("visibility"),
      },
      attributes: {
        corner: host.getAttribute("data-corner"),
        collapsed: host.getAttribute("data-collapsed"),
        dragging: host.getAttribute("data-dragging"),
        captureHidden: host.getAttribute("data-capture-hidden"),
      },
    },
    surface: surfaceRect
      ? {
          rect: { x: surfaceRect.x, y: surfaceRect.y, width: surfaceRect.width, height: surfaceRect.height },
          paused: surface.getAttribute("data-paused"),
          pending: surface.getAttribute("data-pending"),
        }
      : null,
    controls,
    alert: root ? (root.querySelector('[role="alert"]')?.textContent ?? null) : null,
    hitTest: {
      point,
      hostIsTop: hitHost === host,
      hitTag: hitHost ? hitHost.tagName : null,
      innerTag: hitInner ? hitInner.tagName : null,
      innerName: hitInner
        ? (hitInner.getAttribute("aria-label") || (hitInner.textContent || "").trim().slice(0, 40))
        : null,
    },
    viewport: { width: innerWidth, height: innerHeight },
  };
})()`;

/** Run the independent Shadow DOM widget probe against one page target. */
async function widgetProbe(state, targetId, out) {
	const value = await evaluate(state, targetId, WIDGET_PROBE_SCRIPT);
	const payload = { ok: true, widget: value };
	const text = `${JSON.stringify(payload, null, 2)}\n`;
	if (out) {
		fs.writeFileSync(out, text);
	}
	process.stdout.write(text);
}

async function launch() {
	const state = loadState();
	if (state.chrome && isAlive(state.chrome.pid)) {
		process.stderr.write(`Chrome already running from this skill (PID ${state.chrome.pid}).\n`);
		process.stdout.write(`${JSON.stringify({ ok: true, ...state.chrome, reused: true }, null, 2)}\n`);
		return;
	}
	const chrome = findChromeBinary();
	if (!chrome) {
		fail(
			"No Chrome binary found. Set REDESIGN_VERIFY_CHROME to a chrome.exe path and retry.",
		);
	}
	if (!fs.existsSync(path.join(extensionDistPath(), "manifest.json"))) {
		fail(
			`Missing extension build: ${extensionDistPath()}. Run \`npm run build\` first.`,
		);
	}

	const runId = state.runId ?? newRunId();
	const profileDir = path.join(os.tmpdir(), `redesign-verify-${runId}`, "chrome-profile");
	fs.mkdirSync(profileDir, { recursive: true });

	const child = spawn(
		chrome,
		[
			"--headless=new",
			`--user-data-dir=${profileDir}`,
			`--load-extension=${extensionDistPath()}`,
			"--remote-debugging-port=0",
			"--no-first-run",
			"--no-default-browser-check",
			"--disable-background-networking",
			"about:blank",
		],
		{
			// detached: true keeps Chrome alive after this helper exits, so later
			// helper commands can keep driving the same browser instance.
			detached: true,
			stdio: ["ignore", "ignore", "pipe"],
			windowsHide: true,
		},
	);

	let stderr = "";
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk) => {
		stderr += chunk;
	});

	const deadline = Date.now() + 20_000;
	let match = null;
	while (Date.now() < deadline && !match) {
		match = /DevTools listening on (ws:\/\/\S+)/.exec(stderr);
		if (!match) {
			if (child.exitCode !== null) {
				fail(`Chrome exited during launch (code=${child.exitCode}).\n${stderr.slice(-2000)}`);
			}
			await sleep(150);
		}
	}
	if (!match) {
		killPid(child.pid);
		fail(`Chrome did not report a DevTools endpoint.\n${stderr.slice(-2000)}`);
	}

	const browserWs = match[1];
	const debugPort = Number(/:(\d+)\//.exec(browserWs)?.[1]);
	// Wait for the target list to answer (Chrome is fully up at that point).
	let ready = false;
	for (let attempt = 0; attempt < 50 && !ready; attempt += 1) {
		try {
			await httpJson(`http://127.0.0.1:${debugPort}/json/list`);
			ready = true;
		} catch {
			await sleep(200);
		}
	}
	if (!ready) {
		killPid(child.pid);
		fail("Chrome DevTools endpoint never answered /json/list.");
	}

	const next = { ...state, runId };
	next.chrome = {
		pid: child.pid,
		port: debugPort,
		browserWs,
		profileDir,
		launchedAt: new Date().toISOString(),
	};
	next.evidenceDir = evidenceDir(runId);
	saveState(next);
	process.stdout.write(
		`${JSON.stringify({ ok: true, pid: child.pid, debugPort, browserWs, profileDir }, null, 2)}\n`,
	);
	process.exit(0); // Chrome's stderr pipe would otherwise keep this process alive
}

async function open(url) {
	const state = loadState();
	if (!state.chrome || !isAlive(state.chrome.pid)) {
		fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
	}
	// /json/new requires PUT on modern Chrome; it reliably creates the tab but
	// does not always honor the url param, so navigate over CDP afterwards.
	const target = await httpJson(
		`http://127.0.0.1:${state.chrome.port}/json/new?${new URLSearchParams({ url: "about:blank" })}`,
		"PUT",
	);
	const targetId = target.id;
	await withTargetSession(state, targetId, async (cdp) => {
		await cdp.send("Page.enable");
		await cdp.send("Page.navigate", { url });
	});
	// Wait until the target reports the requested URL (or a document load
	// finished) so the caller can probe immediately.
	const deadline = Date.now() + 15_000;
	while (Date.now() < deadline) {
		const current = (await debugTargets(state)).find((item) => item.id === targetId);
		if (current && current.url.startsWith(url)) {
			break;
		}
		await sleep(200);
	}
	process.stdout.write(
		`${JSON.stringify({ ok: true, targetId, url }, null, 2)}\n`,
	);
}

const PROBE_SCRIPT = `(() => {
  const styles = [...document.querySelectorAll("style[data-redesign-id]")].map((s) => ({
    id: s.getAttribute("data-redesign-id"),
    cssLength: (s.textContent || "").length,
  }));
  const probe = document.querySelector("[data-probe]");
  const probeColor = probe ? getComputedStyle(probe).color : null;
  let cache = null;
  try {
    const raw = localStorage.getItem(${JSON.stringify(CACHE_STORAGE_KEY)});
    if (raw) {
      const parsed = JSON.parse(raw);
      cache = {
        cacheVersion: parsed.cacheVersion,
        origin: parsed.origin,
        paused: parsed.paused,
        ruleIds: Array.isArray(parsed.rules) ? parsed.rules.map((r) => r.id) : null,
      };
    }
  } catch {}
  return { url: location.href, styles, probeColor, cache };
})()`;

async function evaluate(state, targetId, expression) {
	return withTargetSession(state, targetId, async (cdp) => {
		const result = await cdp.send("Runtime.evaluate", {
			expression,
			returnByValue: true,
			awaitPromise: true,
		});
		if (result.exceptionDetails) {
			const description = result.exceptionDetails.exception?.description
				?? result.exceptionDetails.text;
			throw new Error(`Page evaluation failed: ${description}`);
		}
		return result.result.value;
	});
}

async function reloadTarget(state, targetId) {
	await withTargetSession(state, targetId, async (cdp) => {
		await cdp.send("Page.enable");
		await cdp.send("Page.reload", { ignoreCache: false });
	});
	// Give the content script time to run at document_start and reconcile.
	await sleep(1200);
	process.stdout.write(`${JSON.stringify({ ok: true, targetId, reloaded: true }, null, 2)}\n`);
}

async function screenshot(state, targetId, file) {
	const data = await withTargetSession(state, targetId, async (cdp) =>
		cdp.send("Page.captureScreenshot", { format: "png" }));
	fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
	fs.writeFileSync(file, Buffer.from(data.data, "base64"));
	process.stdout.write(`${JSON.stringify({ ok: true, file }, null, 2)}\n`);
}

async function stop() {
	const state = loadState();
	if (state.chrome) {
		const { pid, profileDir } = state.chrome;
		if (isAlive(pid)) {
			killPid(pid);
			await waitUntilDead(pid);
			await sleep(1000); // let Chrome's child processes tear down
		}
		try {
			fs.rmSync(profileDir, { recursive: true, force: true });
		} catch {
			// Profile cleanup is best-effort.
		}
		const stopped = { pid };
		delete state.chrome;
		saveState(state);
		process.stdout.write(`${JSON.stringify({ ok: true, stopped }, null, 2)}\n`);
	} else {
		process.stdout.write(`${JSON.stringify({ ok: true, stopped: null }, null, 2)}\n`);
	}
}

const args = process.argv.slice(2);
const command = args[0];
const rest = args.slice(1);
const argv = {};
for (let index = 0; index < rest.length; index += 1) {
	if (rest[index].startsWith("--")) {
		argv[rest[index]] = rest[index + 1]?.startsWith("--") ? true : rest[index + 1];
		if (argv[rest[index]] !== true) index += 1;
	}
}

try {
	switch (command) {
		case "launch":
			await launch();
			break;
		case "open":
			await open(argv["--url"]);
			break;
		case "eval": {
			const state = loadState();
			if (!state.chrome || !isAlive(state.chrome.pid)) {
				fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
			}
			let expression = argv["--expression"];
			if (argv["--expression-file"] !== undefined) {
				if (argv["--expression-file"] === true) {
					throw new Error("--expression-file needs a file path");
				}
				expression = fs
					.readFileSync(argv["--expression-file"], "utf8")
					.replace(/^\uFEFF/, "");
			}
			if (typeof expression !== "string") {
				throw new Error("eval needs --expression '<js>' or --expression-file <path>");
			}
			const value = await evaluate(state, argv["--target"], expression);
			const text = `${JSON.stringify({ ok: true, value }, null, 2)}\n`;
			if (argv["--out"]) {
				fs.writeFileSync(argv["--out"], text);
			}
			process.stdout.write(text);
			break;
		}
		case "probe": {
			const state = loadState();
			if (!state.chrome || !isAlive(state.chrome.pid)) {
				fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
			}
			const value = await evaluate(state, argv["--target"], PROBE_SCRIPT);
			const payload = { ok: true, probe: value };
			const text = `${JSON.stringify(payload, null, 2)}\n`;
			if (argv["--out"]) {
				fs.writeFileSync(argv["--out"], text);
			}
			process.stdout.write(text);
			break;
		}
		case "reload": {
			const state = loadState();
			if (!state.chrome || !isAlive(state.chrome.pid)) {
				fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
			}
			await reloadTarget(state, argv["--target"]);
			break;
		}
		case "screenshot": {
			const state = loadState();
			if (!state.chrome || !isAlive(state.chrome.pid)) {
				fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
			}
			await screenshot(state, argv["--target"], argv["--file"]);
			break;
		}
		case "targets": {
			const state = loadState();
			if (!state.chrome || !isAlive(state.chrome.pid)) {
				fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
			}
			const targets = await allTargets(state);
			process.stdout.write(
				`${JSON.stringify(
					{ ok: true, targets: targets.map((item) => ({ id: item.id, type: item.type, url: item.url, title: item.title })) },
					null,
					2,
				)}\n`,
			);
			break;
		}
		case "tabs": {
			const state = loadState();
			if (!state.chrome || !isAlive(state.chrome.pid)) {
				fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
			}
			await listTabs(state, argv["--out"]);
			break;
		}
		case "activate": {
			const state = loadState();
			if (!state.chrome || !isAlive(state.chrome.pid)) {
				fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
			}
			await activate(state, argv, argv["--out"]);
			break;
		}
		case "widget": {
			const state = loadState();
			if (!state.chrome || !isAlive(state.chrome.pid)) {
				fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
			}
			await widgetProbe(state, argv["--target"], argv["--out"]);
			break;
		}
		case "ax": {
			const state = loadState();
			if (!state.chrome || !isAlive(state.chrome.pid)) {
				fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
			}
			const role = argv["--role"];
			const name = argv["--name"];
			const contains = argv["--contains"] !== undefined;
			const limit = argv["--limit"] === undefined ? 50 : Number(argv["--limit"]);
			const nodes = await withTargetSession(state, argv["--target"], async (cdp) => {
				const all = await accessibilityNodes(cdp);
				return matchAccessibilityNode(
					all,
					typeof role === "string" ? role : undefined,
					typeof name === "string" ? name : undefined,
					contains,
				);
			});
			const payload = {
				ok: true,
				targetId: argv["--target"],
				count: nodes.length,
				nodes: nodes.slice(0, Number.isFinite(limit) ? limit : 50),
			};
			const text = `${JSON.stringify(payload, null, 2)}\n`;
			if (argv["--out"]) {
				fs.writeFileSync(argv["--out"], text);
			}
			process.stdout.write(text);
			break;
		}
		case "click": {
			const state = loadState();
			if (!state.chrome || !isAlive(state.chrome.pid)) {
				fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
			}
			await clickByRole(state, argv, argv["--out"]);
			break;
		}
		case "drag": {
			const state = loadState();
			if (!state.chrome || !isAlive(state.chrome.pid)) {
				fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
			}
			await dragByRole(state, argv, argv["--out"]);
			break;
		}
		case "popup": {
			const state = loadState();
			if (!state.chrome || !isAlive(state.chrome.pid)) {
				fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
			}
			await openPopup(state, argv, argv["--out"]);
			break;
		}
		case "extension-target": {
			const state = loadState();
			if (!state.chrome || !isAlive(state.chrome.pid)) {
				fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
			}
			await extensionTarget(state, argv, argv["--out"]);
			break;
		}
		case "close": {
			const state = loadState();
			if (!state.chrome || !isAlive(state.chrome.pid)) {
				fail("Chrome is not running. Run `node drive-extension.mjs launch` first.");
			}
			if (argv["--target"] === undefined || argv["--target"] === true) {
				throw new Error("close needs --target <cdpTargetId>");
			}
			const response = await fetch(
				`http://127.0.0.1:${state.chrome.port}/json/close/${argv["--target"]}`,
			);
			const body = await response.text();
			const payload = {
				ok: response.ok,
				closed: body.trim(),
				targetId: argv["--target"],
			};
			process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
			break;
		}
		case "stop":
			await stop();
			break;
		default:
			process.stderr.write(
				"Usage: node drive-extension.mjs launch|open|activate|eval|probe|reload|screenshot|tabs|targets|widget|ax|click|drag|popup|extension-target|stop\n",
			);
			process.exit(2);
	}
} catch (error) {
	if (error instanceof UnsupportedBrowserError) {
		// A typed, machine-readable report: the surface stays unverified, and
		// no substitute tab is opened.
		const payload = {
			ok: false,
			code: error.code,
			error: error.message,
			detail: error.detail,
		};
		process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
		process.stderr.write(`${error.code}: ${error.message}\n`);
		process.exit(1);
	}
	process.stderr.write(`${error.message}\n`);
	process.exit(1);
}
