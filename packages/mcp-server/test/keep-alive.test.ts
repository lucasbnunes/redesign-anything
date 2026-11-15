import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { LoopbackBridge } from "../src/bridge.js";
import {
	DEFAULT_KEEPALIVE_INTERVAL_MS,
	KeepAliveMonitor,
	keepAlivePingMessage,
	keepAlivePongMessage,
} from "../src/keep-alive.js";
import { delay } from "./helpers.js";

afterEach(() => {
	vi.useRealTimers();
});

function fakeTransport(): {
	transport: {
		open: boolean;
		pings: number;
		stale: number;
		isOpen: () => boolean;
		sendPing: () => void;
		onStale: () => void;
	};
} {
	const state = {
		open: true,
		pings: 0,
		stale: 0,
		isOpen: () => state.open,
		sendPing: () => {
			state.pings += 1;
		},
		onStale: () => {
			state.stale += 1;
			state.open = false;
		},
	};
	return { transport: state };
}

describe("keep-alive monitor", () => {
	it("pings every interval and resets staleness on pong", () => {
		vi.useFakeTimers();
		const { transport } = fakeTransport();
		const monitor = new KeepAliveMonitor({
			intervalMs: DEFAULT_KEEPALIVE_INTERVAL_MS,
			isOpen: transport.isOpen,
			sendPing: transport.sendPing,
			onStale: transport.onStale,
		});

		monitor.start();
		vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS);
		expect(transport.pings).toBe(1);
		expect(monitor.awaitingPong).toBe(true);

		monitor.receivePong();
		vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS);
		expect(transport.pings).toBe(2);
		expect(transport.stale).toBe(0);
		expect(monitor.running).toBe(true);
	});

	it("disconnects a socket that misses a pong", () => {
		vi.useFakeTimers();
		const { transport } = fakeTransport();
		const monitor = new KeepAliveMonitor({
			intervalMs: 20_000,
			isOpen: transport.isOpen,
			sendPing: transport.sendPing,
			onStale: transport.onStale,
		});

		monitor.start();
		vi.advanceTimersByTime(20_000);
		expect(transport.pings).toBe(1);

		vi.advanceTimersByTime(20_000);
		expect(transport.stale).toBe(1);
		expect(monitor.running).toBe(false);
		expect(monitor.awaitingPong).toBe(false);

		vi.advanceTimersByTime(60_000);
		expect(transport.pings).toBe(1);
		expect(transport.stale).toBe(1);
	});

	it("stops pinging when the socket is gone", () => {
		vi.useFakeTimers();
		const { transport } = fakeTransport();
		const monitor = new KeepAliveMonitor({
			intervalMs: 1_000,
			isOpen: transport.isOpen,
			sendPing: transport.sendPing,
			onStale: transport.onStale,
		});
		monitor.start();
		transport.open = false;
		vi.advanceTimersByTime(1_000);
		expect(transport.pings).toBe(0);
		expect(monitor.running).toBe(false);
	});
});

describe("bridge keep-alive", () => {
	const bridges: LoopbackBridge[] = [];
	afterEach(async () => {
		await Promise.all(bridges.splice(0).map(async (bridge) => bridge.close()));
	});

	it("keeps responding peers and terminates silent ones", async () => {
		const bridge = new LoopbackBridge({
			port: 0,
			keepAliveIntervalMs: 60,
		});
		await bridge.listen();
		bridges.push(bridge);
		bridge.attach({
			application: {
				listRules: async () => [],
				getRule: async () => {
					throw new Error("unused");
				},
				upsertRule: async () => {
					throw new Error("unused");
				},
				patchRuleCss: async () => {
					throw new Error("unused");
				},
				toggleRule: async () => {
					throw new Error("unused");
				},
				deleteRule: async () => {
					throw new Error("unused");
				},
				revertRule: async () => {
					throw new Error("unused");
				},
			},
			sync: {
				add: () => undefined,
				remove: () => undefined,
				broadcast: () => undefined,
				handleMessage: () => undefined,
			},
		});

		const socket = new WebSocket(bridge.extensionUrl);
		let responsive = true;
		socket.on("message", (data) => {
			const message = JSON.parse(String(data)) as { type?: string };
			if (message.type === "ping" && responsive) {
				socket.send(keepAlivePongMessage());
			}
		});

		await new Promise<void>((resolve, reject) => {
			socket.once("open", () => resolve());
			socket.once("error", reject);
		});

		expect(JSON.parse(keepAlivePingMessage())).toEqual({
			protocolVersion: 1,
			type: "ping",
		});
		expect(JSON.parse(keepAlivePongMessage())).toEqual({
			protocolVersion: 1,
			type: "pong",
		});

		await delay(220);
		expect(socket.readyState).toBe(WebSocket.OPEN);

		responsive = false;
		await new Promise<void>((resolve) => {
			socket.once("close", () => resolve());
		});
		expect(socket.readyState).not.toBe(WebSocket.OPEN);
	});
});
