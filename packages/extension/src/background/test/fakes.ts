/**
 * Structural fakes for background worker tests.
 *
 * This module imports only the worker's structural interfaces. It does not
 * import Node or React, so the controller tests exercise the same code paths
 * that the built worker uses.
 */
import type {
	AlarmsApiLike,
	ChromeLike,
	ListenerEventLike,
	RuntimeApiLike,
	StorageAreaLike,
	StorageChange,
	TabsApiLike,
	WebNavigationApiLike,
	WebSocketFactory,
	WebSocketLike,
} from "../types";

/** A minimal extension event with listener bookkeeping. */
export class FakeEvent<TArgs extends unknown[]> {
	readonly listeners: Array<(...args: TArgs) => void> = [];

	readonly addListener = (listener: (...args: TArgs) => void): void => {
		this.listeners.push(listener);
	};

	readonly removeListener = (listener: (...args: TArgs) => void): void => {
		const index = this.listeners.indexOf(listener);
		if (index >= 0) {
			this.listeners.splice(index, 1);
		}
	};

	emit(...args: TArgs): void {
		for (const listener of [...this.listeners]) {
			listener(...args);
		}
	}
}

/** An in-memory `chrome.storage.local` plus its change event. */
export class FakeChrome implements ChromeLike {
	readonly data: Record<string, unknown>;

	/** Every item object passed to `storage.local.set`, in order. */
	readonly writes: Array<Record<string, unknown>> = [];

	/** Every alarm created through the fake API, in order. */
	readonly alarmsCreated: Array<{
		name: string;
		info: { periodInMinutes?: number };
	}> = [];

	readonly storageChange = new FakeEvent<
		[Record<string, StorageChange>, string]
	>();
	readonly alarmEvent = new FakeEvent<[{ name: string }]>();
	readonly startupEvent = new FakeEvent<[]>();
	readonly installedEvent = new FakeEvent<[unknown]>();
	readonly messageEvent = new FakeEvent<
		[unknown, unknown, ((response?: unknown) => void)?]
	>();
	readonly tabActivatedEvent = new FakeEvent<[{ tabId: number }]>();
	readonly tabUpdatedEvent = new FakeEvent<[number, unknown]>();
	readonly webNavigationCommittedEvent = new FakeEvent<[unknown]>();

	readonly storage: ChromeLike["storage"];
	readonly alarms: AlarmsApiLike;
	readonly runtime: RuntimeApiLike;
	readonly tabs: TabsApiLike;
	readonly webNavigation: WebNavigationApiLike;

	constructor(initial: Record<string, unknown> = {}) {
		this.data = { ...initial };

		const local: StorageAreaLike = {
			get: async (keys) => {
				const names = typeof keys === "string" ? [keys] : [...keys];
				const result: Record<string, unknown> = {};
				for (const name of names) {
					if (name in this.data) {
						result[name] = this.data[name];
					}
				}
				return result;
			},
			set: async (items) => {
				this.#write(items);
			},
		};

		this.storage = {
			local,
			onChanged: this.storageChange,
		};

		this.alarms = {
			create: (name, info) => {
				this.alarmsCreated.push({ name, info });
			},
			onAlarm: this.alarmEvent,
		};

		this.runtime = {
			onStartup: this.startupEvent as ListenerEventLike<[]>,
			onInstalled: this.installedEvent,
			onMessage: this.messageEvent,
		};

		this.tabs = {
			onActivated: this.tabActivatedEvent,
			onUpdated: this.tabUpdatedEvent,
		};

		this.webNavigation = {
			onCommitted: this.webNavigationCommittedEvent,
		};
	}

	/** Write storage the way another extension actor would. */
	setExternal(items: Record<string, unknown>): void {
		this.#write(items);
	}

	/** Fire a change event for one key without writing storage. */
	emitChange(key: string, oldValue: unknown, newValue: unknown): void {
		const change: StorageChange =
			oldValue === undefined ? { newValue } : { oldValue, newValue };
		this.storageChange.emit({ [key]: change }, "local");
	}

	#write(items: Record<string, unknown>): void {
		this.writes.push(items);
		const changes: Record<string, StorageChange> = {};
		for (const [key, newValue] of Object.entries(items)) {
			const hadKey = key in this.data;
			const oldValue = this.data[key];
			this.data[key] = newValue;
			changes[key] = hadKey ? { oldValue, newValue } : { newValue };
		}
		this.storageChange.emit(changes, "local");
	}
}

/** A scriptable native-WebSocket substitute. */
export class FakeWebSocket implements WebSocketLike {
	readyState = 0;
	onopen: ((event: unknown) => void) | null = null;
	onmessage: ((event: { data: unknown }) => void) | null = null;
	onclose: ((event: unknown) => void) | null = null;
	onerror: ((event: unknown) => void) | null = null;

	readonly sent: string[] = [];

	constructor(readonly url: string) {}

	/** Mark the socket open and fire `open`. */
	open(): void {
		this.readyState = 1;
		this.onopen?.({});
	}

	/** Deliver one server message. */
	receive(message: unknown): void {
		this.onmessage?.({
			data: typeof message === "string" ? message : JSON.stringify(message),
		});
	}

	/** Close the socket from the server side. */
	serverClose(): void {
		this.readyState = 3;
		this.onclose?.({});
	}

	/** Fail the connection without a normal close frame. */
	fail(): void {
		this.readyState = 3;
		this.onerror?.({});
	}

	send(data: string): void {
		if (this.readyState !== 1) {
			throw new Error("FakeWebSocket is not open");
		}
		this.sent.push(data);
	}

	close(): void {
		this.readyState = 3;
		this.onclose?.({});
	}

	/** Every sent message, parsed from JSON. */
	messages(): Array<Record<string, unknown>> {
		return this.sent.map((data) => JSON.parse(data) as Record<string, unknown>);
	}

	/** Parsed messages with the given `type`. */
	messagesOfType(type: string): Array<Record<string, unknown>> {
		return this.messages().filter((message) => message.type === type);
	}
}

/** A socket factory that records every created socket. */
export interface SocketHarness {
	sockets: FakeWebSocket[];
	createWebSocket: WebSocketFactory;
	latest(): FakeWebSocket;
}

export function createSocketHarness(): SocketHarness {
	const sockets: FakeWebSocket[] = [];
	return {
		sockets,
		createWebSocket(url) {
			const socket = new FakeWebSocket(url);
			sockets.push(socket);
			return socket;
		},
		latest() {
			const socket = sockets.at(-1);
			if (socket === undefined) {
				throw new Error("No socket has been created");
			}
			return socket;
		},
	};
}
