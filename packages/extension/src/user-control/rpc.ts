/**
 * Loopback RPC transport for leader-only user-control operations.
 *
 * Reverting a rule needs the leader's disk history, so it cannot be answered
 * from extension storage. The leader already serves `/rpc` with the shared
 * request and response schemas; this module only supplies the injectable
 * fetch-like function the background uses to reach that endpoint. It never
 * creates a socket, so it cannot become a second connection.
 */

/** The leader's loopback RPC endpoint. */
export const LEADER_RPC_URL = "http://127.0.0.1:43120/rpc";

/** The response fields a transport call reads. */
export interface RpcFetchResponse {
	status: number;
	json(): Promise<unknown>;
}

/**
 * A fetch-like function that sends one JSON POST.
 *
 * The shape is narrow on purpose: a test replaces it with a plain function
 * instead of a full `Response`, and the background passes the global `fetch`
 * unchanged.
 */
export type RpcFetch = (
	url: string,
	init: {
		method: "POST";
		headers: Record<string, string>;
		body: string;
	},
) => Promise<RpcFetchResponse>;

/** The transport the background uses: the global fetch, resolved lazily. */
export const systemRpcFetch: RpcFetch = (url, init) => fetch(url, init);
