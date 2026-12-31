# Researcher Enhancement Plan

## Problem

Prior research results are retrieved through `research_report(jobId)`, but the researcher does not expose a list or history operation. A future session may not have the job ID needed to retrieve an earlier result.

Without that context, direct database inspection becomes a broad fallback for discovering IDs and can expose raw state that the researcher tools would not return.

## Solution

Add a read-only `research_history` MCP tool to the researcher server. It lists jobs with their real status and metadata only; after choosing a job, call the existing `research_report(jobId)` to retrieve its synthesis and full report.

### Input

- `limit` — optional positive integer, no upper bound. Absent means 50. The tool description documents the default.
- `status` — optional filter, one of `queued`, `running`, `done`, `failed`, `aborted`. Absent means every status.

The input schema uses the server's existing zod dependency for the shape (`limit` positive integer, `status` enum).

### Result contract

One line per job, newest first by `createdAt` (ties broken by `jobId` descending), metadata only:

- `jobId`: the research job identifier.
- `topic`: the submitted research topic, one-line context.
- `status`: the same wording `research_status` uses — `queued at position N`, `researching: pass N`, `done`, `failed: <message>`, `aborted`. `done` implies a report exists.

Format: `Job <jobId> on "<topic>": <status>`. No full reports, conversation contents, or generated summaries are included. An empty list answers `No research jobs recorded.`

`status` filters on the coarse category; `limit` applies after filtering. Newest-first ordering and the limit are documented in the tool description.

An entry whose `taskId` is present but whose task row cannot be read is omitted from the list. An entry without a `taskId` is a queued job and is listed as `queued`.

### Read-only rule

The tool reads only: `snapshot(JobsDoc)` plus `getTask` per entry to derive status. It never calls `tick()`, never pumps the queue, and leaves the queue and lease untouched.

## Verification

Spec coverage in `mcp-tools.spec.ts`:

- empty history answers `No research jobs recorded.`
- queued, running, done, failed, and aborted jobs each show the `research_status` wording
- `status` filter returns only matching categories; no match answers the empty text
- newest-first ordering and `limit` boundary (fewer than limit, exactly limit, more than limit, absent default 50); the `createdAt` tie breaks by `jobId` descending
- a job whose task row cannot be read is omitted; a queued job without `taskId` is listed as `queued`
- the call leaves queue and lease unchanged (no `tick`)

This is a future enhancement and is separate from the current web-search milestone.
