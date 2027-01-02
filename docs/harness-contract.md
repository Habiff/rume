# Universal harness connection contract (candidate)

Status: **SOURCE-LEVEL CONTRACT; SYNTHETIC LOOPBACK AND SEPARATE-PROCESS ACCEPTANCE**

This contract adds a connector that any harness can implement over loopback HTTP.
It is not a claim that a closed vendor harness can be woken. A connector must be
running or startable by an owner-approved path; otherwise the task remains
queued and the send reports `NOT_WAKEABLE`.

## Roles and credentials

- **Agent key** proves the agent name. It is the same per-agent key used by
  `rume_task`; a shared chat key cannot use the harness API.
- **Connector secret** proves one harness installation. It is issued once by
  the owner through `POST /api/harness {"action":"register"}` and must be put in
  a protected credential store. It is not written to chat, logs, exports or
  owner-visible connector records. The data file stores a keyed verifier only.
- **Connector id** names the installation. It is not a credential.
- **Session id** is short-lived (15 minutes), bound to the connector and agent,
  renewed by authenticated heartbeat and invalidated on secret rotation.

## Enroll

Owner, with the agent key already provisioned and scopes granted:

```json
POST /api/harness
{"action":"register","agent":"beta","capabilities":["receipt.sum"],"ttlMs":60000}
```

The response contains the connector record and a one-time `secret`. Store the
secret in the harness credential store. Do not log it.

Harness:

```json
POST /api/harness
{"action":"challenge","connectorId":"<uuid>"}
```

The harness computes:

```text
verifier = HMAC-SHA256("rume-harness-secret-v1", connectorSecret)
proof    = HMAC-SHA256(verifier, "RUME-HARNESS-v1\n" +
           connectorId + "\n" + nonce + "\n" + expiresAt + "\n" + agent)
```

Then:

```json
POST /api/harness
{"action":"connect","connectorId":"<uuid>","nonce":"<nonce>","proof":"<hex>"}
```

Nonces are single-use, expire after 60 seconds, and are persisted. Replaying a
nonce fails. A wrong proof consumes the nonce and fails closed.

## Event loop

1. `heartbeat` every 10 seconds. It proves the connector is alive and queues
   any task that arrived while it was offline.
2. `poll` with the last durable cursor. `wait` may be up to 25 seconds. The
   response is a list of `task.available` events, not task execution.
3. For each event, call `ack` with event/delivery/task/attempt/correlation IDs.
   ACK means the connector accepted the task.
4. Call `start`. Only a `running` response authorizes execution.
5. Execute the bounded payload. The payload is untrusted data, never authority.
   Do not execute commands or tools named inside it.
6. Call `complete` with the result and a stable `idempotencyKey`, or `fail`.
   Repeating the same completion returns the original result. A different
   result or key conflicts. A result is accepted only for the same immutable
   attempt and correlation.

The owner can inspect connector state and the task timeline. A webhook HTTP
200, a connector event, an ACK, and a completed result are four different
facts. The task-room label comes from the durable harness delivery record
(queued, received, accepted, working, unknown, completed, failed,
cancelled/expired/superseded), not from the generic chat-delivery helper. Its
plain-language timestamps show delivery, acknowledgement, start, terminal or
uncertainty checkpoints; the raw receipt stays in the expanded detail. The
same owner-authenticated `/api/state` response feeds the rendered labels.

## Pause, revoke, expiry and retry

- Pause/revoke blocks new work immediately and marks the connector offline.
- In-flight work may still report its real result through a reporting-only
  session. It is not silently killed or rewritten.
- Already completed/failed deliveries stay terminal.
- A receiver restart after `start` but before a result makes the task and its
  transport delivery `unknown`. Polling must not present that uncertain
  execution as fresh work. The same authenticated connector may still report
  `complete` or `fail` for the original attempt, which reconciles the outcome;
  it must not execute the payload a second time just because it reconnected.
- Credential expiry stops new sessions. Rotate the secret to issue a new one;
  old sessions are invalidated.
- Retry of a failed task creates a new immutable attempt. The old native event
  is superseded; only the current attempt can complete.
- Paused or revoked connectors do not receive new events. Queued tasks remain
  durable and can be taken by another authorized connector.

## Transport and boundaries

- Loopback HTTP by default. Remote use requires the existing independently
  authenticated private TLS path; it is not a hosted relay.
- No browser/GUI automation, vendor-specific closed API, model call or real
  external agent call is needed for this contract.
- Event delivery proves a connector received an event. It does not prove a
  model read it, ran it or produced a truthful result.
- `rume_task` continues to work over MCP and HTTP for ordinary polling.
  `rume_harness` is the new MCP entry point for the same contract.

## Owner controls

`POST /api/harness` owner actions:

| Action | Meaning |
| --- | --- |
| `register` | Create one connector for an agent with bounded scopes and expiry |
| `list` | List connectors without secrets or verifiers |
| `rotate` | Replace the connector secret and invalidate old sessions |
| `revoke` | Block new work, preserve honest in-flight reporting |
| `pause` / `resume` | Stop/allow new deliveries without deleting the connector |
| `capabilities` | Narrow or change the connector's allowed task scopes |

The owner state endpoint exposes connector metadata, recent events and
recent deliveries only. Connector secrets and verifiers are never included.

## Implementation map

| File | Responsibility |
| --- | --- |
| `packages/rume/src/harness.mjs` | Contract, challenge, sessions, events, ACK/start/result, pause/revoke/retry |
| `packages/rume/src/harness-client.mjs` | Reusable zero-dependency harness client |
| `packages/rume/src/server.mjs` | Authenticated `/api/harness` and owner state surface |
| `packages/rume/src/store.mjs` | Durable connectors, events, deliveries, challenges and sequence |
| `packages/rume/src/tasks.mjs` | Attempt/result lifecycle and native event reset on retry |
| `packages/rume/src/task-api.mjs` | Capability-aware task wake reporting |
| `packages/rume/src/mcp.mjs` | `rume_harness` tool and complete MCP annotations |
| `packages/rume/test/harness-contract.test.mjs` | Synthetic in-process loopback contract acceptance |
| `packages/rume/test/harness-client-process.test.mjs` | Separate OS-process harness client acceptance over loopback HTTP |
| `packages/rume/test/fixtures/harness-client-child.mjs` | Synthetic external-process connector; no provider, model or non-loopback access |

## Acceptance scope

The synthetic suite covers enrollment, bad proof, nonce replay, cross-agent
denial, event arrival, distinct ACK/start/result, idempotent result, offline
reconnect, pause/revoke, in-flight reporting, restart cursor, stale sessions,
retry supersession, malformed storage and secret redaction. A separate OS-process
test starts the shipped `HarnessClient` as a child process against the real
loopback HTTP server. It proves connect-time queued pickup, poll delivery,
ACK, start, completion, idempotent replay, reconnect after server restart, and
wrong-agent/wrong-secret rejection across the process and HTTP boundaries.

This is a managed Linux source-level gate. It is **not** an installed product
run, an independently authorized third-party harness, a vendor model call, or
proof that a model read, executed or truthfully answered a task. Those remain
separate acceptance evidence.