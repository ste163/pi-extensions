# durable-watch

Watches the durable jobs the current session submitted
and tells the agent when one of them finishes, with the job's real outcome:
completed, or failed with its error message. Failed, faulted, orphaned, and
aborted jobs all read as failed; a terminal row with no readable outcome is
failed too, never done.

Everything is session-scoped. The extension keeps its state in memory, keyed
to the session that created it; nothing is written to disk, and when the
session ends, ownership, alerts, and the footer entry die with it. A job
submitted in one session is not watched from another.

## Ownership

A session owns the jobs it submits. When a `research_submit`
call finishes without an error, the extension reads the job UUID out of the
tool result text and adds it to the session's owned set. Jobs submitted
elsewhere — by another session, by hand, in a previous run — are never
tracked, because the session has no claim on them.

The job UUID is the identifier the tools speak: `tasks.record->>'$.jobId'`
in the agent database, not the integer `tasks.id`. Alerts and the tool calls
the alert recommends (`research_status('<jobId>')`, `research_report('<jobId>')`)
all use that UUID.

## Footer

While the session has UI, a footer status reports how its owned jobs are
doing, one row per watched agent, in the order queued, running, done, failed:
how many are queued (dim `queued`: submitted, no task row yet), how many are
running, tagged with the highest step number seen among them — the step count
is the number of `done` submissions on the task's conversation — how many
completed (dim `done`), and how many failed (error-colored `failed`, aborted
included). Finished counts persist for the session. A database read that fails
shows an error-colored `watch error` next to the agent until a later poll reads
it again. A session with no owned job shows nothing.

When the session has nothing to report the status is cleared so the row does
not stay stale. In non-UI modes (`ctx.hasUI` false) the footer is never
touched.

A research job that is still queued has no task row yet: it lives in the
researcher's own queue document. The watcher sees only jobs that reached the
model, so a queued job joins the footer when it starts, and its queue position
comes from `research_status`.

## Wake-up

A finished job is pushed to the session the moment a poll sees it. The
extension calls `pi.sendMessage` with the custom type
`durable-watch-alert`: when the session is idle the send carries
`triggerTurn: true`, so it wakes the agent itself; when a turn is active
(`ctx.isIdle()` false) the message goes out with `deliverAs: "steer"` and
lands in the running turn. A completed alert tells the agent to pull the job's
status and report — `research_status`/`research_report` — summarize it, and
stop. A failed alert carries the error message inline and asks only for
`research_status` and a failure report; there is no report to pull. A database
read error sends one alert naming the database and the reason, re-armed only
after a poll reads successfully again.

Each owned job wakes the session exactly once: the job is marked announced
before the send, so a send that throws cannot retry on the next poll, and a
second poll of the same terminal row is skipped. Jobs that finished remain in
the footer's completed or failed count for the session.

Polling starts when a successful submit claims an owned job: a poll runs
right away and the timer polls every 5 seconds while any owned job is queued
or running, so a terminal job wakes the session within about five seconds.
The timer stops once every owned job is terminal, and a later submit arms it
again. `session_start` only records the handler context: a session with no
owned job never reads a database. A missing, locked, or unreadable database
sends one alert and shows in the footer until it reads again; UI and send
failures stay swallowed.

## Configuration

Resolved at extension load from the `durable-watch` namespace in pi's settings
file. It is not read through `pi.getSettings()`: pi rejects action methods
while the extension factory runs, and a factory throw fails the load loudly.
The path is `PI_CODING_AGENT_DIR/settings.json` (default
`~/.pi/agent/settings.json`), so only the user-level file is read and
project-level overrides do not apply to this namespace.

```json
{ "durable-watch": { "dbPath": "~/.pi/agent/durable/research.sqlite" } }
```

`dbPath` is the only setting and it is required. There is no default and no
environment variable: an absent namespace or a missing key throws
`ConfigError` naming the key, and the extension fails to load rather than
silently watching nothing. A leading `~/` expands against the home directory.

Polling interval, the footer status key, and the agent's tool names are
product constants, not config. The read is open-only: the watcher never writes
to a database.

## Status

This is the live-first build. `index.spec.ts` covers the extension factory,
the lifecycle handlers, the per-agent footer counts, and which tool results
count as a submit for each agent. The SQL and the schema facts the query
relies on (`tasks`, `conversations`, `submissions`, and the `record` JSON
shape) were verified against the live databases by the orchestrator, not by
this extension's tests.
