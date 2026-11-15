# Leader follower failover

Several MCP client sessions can run at once: the first process binds `127.0.0.1:43120` and leads (owns disk, watcher, broadcasts); later ones become followers that forward every tool call to the leader. When the leader exits, an idle follower waits 50–200 ms before it tries to bind. It serves the same durable store only when the processes use the same configured data directory.

## Sub-features

- `forwarding` — a follower process answers tool calls by proxying to the leader.
- `takeover` — after the leader dies, a follower binds the port and keeps serving.
- `durable-across-failover` — the data store survives the handover unchanged when both processes use the same configured data directory.
- `port-security` — HTTP(S) browser origins are rejected on the bridge; only extension origins and Origin-less local processes are accepted.

## How to get to it (user POV)

- Every MCP client session is its own server process; users only see "it works" while leaders come and go.
- Failover is invisible: rules created before a leader exit are still there afterwards.

## Driving it with verify-redesign-anything

Preconditions:

- Leader live (started via `scripts/server.mjs start`), doctor green.
- At least one rule exists in the store (see [MCP rule management](./mcp-rule-management.md)).

- **Forwarding.** Run `mcp-call.mjs --data-dir <dir> --out <evidence>/mcp-list-forwarded.json list_rules` while the leader holds the port. The call's own process runs as a follower (its output still succeeds); afterwards `scripts/server.mjs status` must still show the same leader PID owning the port — the follower never wrote disk directly.
- **Leader exit.** Run `scripts/server.mjs stop`. Confirm with `scripts/server.mjs status` that the port is free.
- **Takeover by a fresh process.** Run `mcp-call.mjs --data-dir <dir> --out <evidence>/mcp-list-after-handover.json list_rules` — its process binds the now-free port, becomes leader, and answers from disk. Immediately run `scripts/server.mjs start` to install a persistent leader for the rest of the run.
- **Durability.** The `list_rules` output after the handover contains every rule from before the leader exit, unchanged (ids, versions, timestamps).
- **Idle-follower takeover.** Start a long-lived follower in the background: `node .agents/skills/verify-redesign-anything/scripts/mcp-call.mjs --data-dir <dir> --args-file .agents/skills/verify-redesign-anything/payloads/delete-rule.json --hold 30000 --pid-file <evidence>\follower.pid delete_rule` (use a disposable rule id). While it holds, stop the leader; after ~1 s check `netstat -ano | findstr :43120` — the LISTENING owner is the held follower's PID from the pid file.
- **Port security.** Send an HTTP request with a browser origin: `node --input-type=module -e "const r=await fetch('http://127.0.0.1:43120/rpc',{headers:{Origin:'http://127.0.0.1:43121'}}); console.log(r.status)"`. Expected: `403`. Do not use a relative URL from the fixture page; it targets port 43121, not the bridge.
- **Proof.** Record the port owner PID before and after the handover (status outputs), plus the rule list before/after.

## Gotchas

- Only one process can lead at a time. `scripts/server.mjs start` refuses to start if port 43120 is already owned; if ownership changes during startup, check the reported role and confirm it with `scripts/server.mjs status` before driving.
- If the port is owned by a process this skill did not start, stop and ask the user — never kill it and never drive through it.
- `mcp-call.mjs` processes are short-lived: with `--hold N` a follower stays connected for N ms after its call, which is what makes the takeover test observable.
- After a takeover, the extension needs a wake trigger (page reload) plus up to a minute (reconnect alarm) to resync; see [Live sync and hot reload](./live-sync-hot-reload.md) gotchas.
