# pi-to-go

Drive a running pi session from a browser on your LAN.

The **bridge** loads as a pi extension in `tui` and `rpc` mode and holds a socket
to the **api-hub**, a plain node process pi starts on demand. The hub serves the
page and an HTTP API on the LAN; each attached pi session is a **harness**.

## Setup

Add the `pi-to-go` namespace to pi's settings once per machine. All three keys
are required:

```json
{
  "pi-to-go": {
    "port": 4599,
    "bind": "192.0.2.10",
    "advertise": "192.0.2.10"
  }
}
```

The file is `<agentDir>/settings.json`, where `<agentDir>` is
`PI_CODING_AGENT_DIR` when set and `~/.pi/agent` otherwise. `bind` is an
interface address, never `0.0.0.0`, and `advertise` is the address clients dial —
both are addresses, so nothing has to resolve for a phone to reach the hub.
There are no defaults for these three values: a missing or invalid namespace
throws when the extension loads, and an api-hub that cannot read it exits with
the reason in its log.

The socket (`~/.pi-to-go/hub.sock`) and log (`~/.pi-to-go/hub.log`) are product
paths, not configuration. One hub serves every session on the machine, so no
repository carries a config file and every repository works the same way. A
session starts at most three hubs, stops when a port is already held, and the
log resets when it reaches 10 MiB.

Then run `pi` anywhere. The extension starts the hub if none is listening and
registers the harness.

## Using it

Open `http://<advertise>:<port>`. The rail lists harnesses and aborts one with
`[Abort]`; the chat shows the conversation as pi delivers it; the composer sends,
steers mid-run or queues a follow-up. When pi waits on a terminal dialog the page
shows `blocked` — the answer is terminal-only, by design.

## Endpoints

| Method | Path                        | Purpose                                                       |
| ------ | --------------------------- | ------------------------------------------------------------- |
| GET    | `/`                         | the page                                                      |
| GET    | `/api/health`               | liveness, uptime, bind address, counts, drops                 |
| GET    | `/api/harnesses`            | every connected harness with live state                       |
| GET    | `/api/harness/<id>/history` | settled turns only                                            |
| GET    | `/api/harness/<id>/stream`  | SSE frames                                                    |
| POST   | `/api/harness/<id>/chat`    | send text: `{"type":"auto\|steer\|followUp","message":"..."}` |
| POST   | `/api/harness/<id>/abort`   | abort the active run                                          |

`{ok:true}` is a handoff, not a completed turn: the turn arrives on the stream.
POSTs require `Content-Type: application/json` and, when `Origin` is present, the
hub's own origin. Types are in `wire.ts`, guards in `api-hub/router.ts`.

## Limits

- No authentication and no encryption: anyone on the LAN can drive any harness.
- No remote approvals. Only the terminal answers a prompt.
- No durability: quit pi and the hub exits five seconds after its last bridge.
- Tool output, tool durations and thinking text are not on the wire, so the page
  shows tool rows with state only.
- Single-interface bind: a device on another subnet sees nothing.

## Development

`npm run e2e:pi-to-go` runs the end-to-end gate against real `pi --mode rpc`
harnesses. It resolves the provider from pi's settings and models files
(`defaultProvider`/`defaultModel`, the provider's `baseUrl`, and the model's
`contextWindow` and `reasoning`); `runtime/env` and the
`PI_TO_GO_E2E_PROVIDER_*` environment variables override those values for a run
against another box. It keeps its scratch tree and run log under `runtime/`.
