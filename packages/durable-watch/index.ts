/**
 * durable-watch — session-scoped watcher for durable agent jobs.
 *
 * A session that submits a job owns it: the `tool_result` of a successful
 * submit (`research_submit`) hands the job UUID to this extension, and from
 * then on the footer shows how
 * many of the session's jobs are queued, still running, done, or failed, per
 * agent, each running job with its newest step number. A finished job is pushed
 * to the session as a custom
 * message the moment the poll sees it: `pi.sendMessage` with `deliverAs:
 * "steer"` while a turn is active, and with `triggerTurn: true` when the
 * session is idle, so the agent wakes within one poll interval to pull its
 * status and report and summarize the result. A completed and a failed job
 * alert differently: failed carries its error inline and asks only for
 * `research_status`. Every owned job wakes the
 * session exactly once. Nothing is persisted: ownership, alerts and the
 * footer all die with the session. Polling starts only when the session owns a
 * job and stops when every owned job is terminal: a session with no job never
 * reads a database or shows a footer.
 */

import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import {
  agentsFor,
  isSubmitTool,
  loadConfig,
  POLL_MS,
  reportToolName,
  STATUS_KEY,
  type AgentDescriptor,
} from "./config.ts";
import { DEFAULT_DEPS, type DurableWatchDeps, type JobOutcome, type JobRow } from "./deps.ts";

/** tasks.status value that means the job is finished. */
const TERMINAL_STATUS = "terminal";

/**
 * True when a tool result comes from any watched agent's submit tool, whether
 * the session calls it directly or through MCP, where the name carries an
 * `mcp__<server>__` prefix (e.g. `mcp__researcher__research_submit`).
 */
export function isSubmitResult(toolName: string, agents: readonly AgentDescriptor[]): boolean {
  return agents.some((agent) => isSubmitTool(agent, toolName));
}

/** Custom message type of a delivered alert. */
const ALERT_CUSTOM_TYPE = "durable-watch-alert";

const JOB_ID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** Alert content input: the finished job, its outcome, and the agent that owns it. */
interface Alert {
  agent: AgentDescriptor;
  jobId: string;
  brief: string;
  outcome: JobOutcome;
}

/** State of one session; created per extension factory call, never persisted. */
interface WatchState {
  /** Job UUIDs this session submitted. */
  owned: Set<string>;
  /** Job UUIDs whose alert has already been sent to the session. */
  announced: Set<string>;
  /** Which agent each owned job belongs to, by job UUID. */
  agentOf: Map<string, AgentDescriptor>;
  /** Non-terminal jobs, keyed by agent id then job UUID. */
  active: Map<string, Map<string, JobRow>>;
  /** Outcomes of owned jobs the poll saw terminal, kept for the session footer. */
  finished: Map<string, JobOutcome>;
  /** Last read error per agent id; cleared by the next successful poll. */
  watchError: Map<string, string>;
  /** Agents whose read-error alert already fired; re-armed by a good poll. */
  errorAnnounced: Set<string>;
  /** Clears the poll timer, or undefined when not polling. */
  timer: (() => void) | undefined;
  /** Latest handler context: the only place the footer UI is reachable from. */
  ctx: ExtensionContext | undefined;
  /**
   * Agents this session watches, resolved at load because pi rejects action
   * methods such as getSettings() while the extension factory runs.
   */
  agents: readonly AgentDescriptor[];
}

const createSessionState = (agents: readonly AgentDescriptor[]): WatchState => ({
  owned: new Set<string>(),
  announced: new Set<string>(),
  agentOf: new Map<string, AgentDescriptor>(),
  active: new Map<string, Map<string, JobRow>>(),
  finished: new Map<string, JobOutcome>(),
  watchError: new Map<string, string>(),
  errorAnnounced: new Set<string>(),
  timer: undefined,
  ctx: undefined,
  agents,
});

/** First job UUID in a tool result's text content, if any. */
const extractJobId = (content: (TextContent | ImageContent)[]): string | undefined => {
  const text = content.map((item) => (item.type === "text" ? item.text : "")).join("");
  const match = JOB_ID_PATTERN.exec(text);
  return match?.[0];
};

const alertText = (alert: Alert): string => {
  const report = reportToolName(alert.agent);
  const status = alert.agent.statusTool;
  const brief = alert.brief === "" ? "" : ` '${alert.brief}'`;
  if (alert.outcome.status === "failed") {
    return (
      `${alert.agent.label} job ${alert.jobId}${brief} failed: ${alert.outcome.message}. ` +
      `Call ${status}('${alert.jobId}') and report the failure to the user; there is no report to pull.`
    );
  }
  return (
    `${alert.agent.label} job ${alert.jobId}${brief} finished. Pull its status and report with ` +
    `${status}('${alert.jobId}') and ${report}('${alert.jobId}'), then give a concise summary and stop.`
  );
};

/** Alert text for an agent database the watcher could not read. */
const watchErrorText = (agent: AgentDescriptor, message: string): string =>
  `durable-watch: cannot read the ${agent.label} database: ${message}. Watching is paused until it reads again.`;

/** Deliver one alert into the session: steer a running turn, wake an idle one. */
const sendAlert = (pi: ExtensionAPI, state: WatchState, content: string): void => {
  const ctx = state.ctx;
  if (ctx !== undefined && !ctx.isIdle()) {
    pi.sendMessage(
      { customType: ALERT_CUSTOM_TYPE, content, display: true },
      { deliverAs: "steer" },
    );
  } else {
    pi.sendMessage(
      { customType: ALERT_CUSTOM_TYPE, content, display: true },
      { triggerTurn: true },
    );
  }
};

/**
 * The only slice of the theme the footer needs: the color renderer. Passing
 * just this keeps the footer builder a pure seam a test can drive with an
 * identity theme.
 */
export type FooterTheme = Pick<Theme, "fg">;

/** One agent's footer counts. */
export interface AgentCounts {
  readonly label: string;
  readonly queued: number;
  readonly running: number;
  readonly newestStep: number;
  readonly completed: number;
  readonly failed: number;
}

/**
 * Footer rows in the repo's hooks format: accent label, colon,
 * colored state. Queued, running, and completed are accent/dim; failed uses the
 * error color so a dead job never reads as done.
 */
export function buildFooterParts(counts: readonly AgentCounts[], theme: FooterTheme): string[] {
  const parts: string[] = [];
  for (const agent of counts) {
    // The colon rides inside the themed label span: an uncolored separator
    // between label and state reads as a rendering glitch in the footer.
    if (agent.queued > 0) {
      parts.push(
        ` ${theme.fg("accent", `${agent.label}:`)} ${theme.fg("dim", `${agent.queued} queued`)}`,
      );
    }
    if (agent.running > 0) {
      const running = `${agent.running} running (step ${agent.newestStep})`;
      parts.push(` ${theme.fg("accent", `${agent.label}:`)} ${theme.fg("accent", running)}`);
    }
    if (agent.completed > 0) {
      parts.push(
        ` ${theme.fg("accent", `${agent.label}:`)} ${theme.fg("dim", `${agent.completed} done`)}`,
      );
    }
    if (agent.failed > 0) {
      parts.push(
        ` ${theme.fg("accent", `${agent.label}:`)} ${theme.fg("error", `${agent.failed} failed`)}`,
      );
    }
  }
  return parts;
}

/**
 * Refresh the footer. Ownership is tracked per session, not per agent: each
 * watched agent reports its own running and finished counts from the jobs this
 * session submitted to it.
 */
const renderFooter = (state: WatchState): void => {
  const ctx = state.ctx;
  if (ctx === undefined || !ctx.hasUI) return;

  const counts: AgentCounts[] = state.agents.map((agent) => {
    const rows = state.active.get(agent.id);
    let newestStep = 0;
    for (const row of rows?.values() ?? []) {
      if (row.step > newestStep) newestStep = row.step;
    }
    let queued = 0;
    let completed = 0;
    let failed = 0;
    for (const jobId of state.owned) {
      if (state.agentOf.get(jobId) !== agent) continue;
      const outcome = state.finished.get(jobId);
      if (outcome === undefined) {
        if (!(rows?.has(jobId) ?? false)) queued += 1;
        continue;
      }
      if (outcome.status === "completed") completed += 1;
      else failed += 1;
    }
    return {
      label: agent.label,
      queued,
      running: rows?.size ?? 0,
      newestStep,
      completed,
      failed,
    };
  });

  const parts = buildFooterParts(counts, ctx.ui.theme);
  const watchErrors = state.agents
    .filter((agent) => state.watchError.has(agent.id))
    .map(
      (agent) =>
        ` ${ctx.ui.theme.fg("accent", `${agent.label}:`)} ${ctx.ui.theme.fg("error", "watch error")}`,
    );

  ctx.ui.setStatus(
    STATUS_KEY,
    parts.length === 0 && watchErrors.length === 0
      ? undefined
      : [...parts, ...watchErrors].join("  "),
  );
};

export const durableWatchExtension =
  (deps: DurableWatchDeps = DEFAULT_DEPS, loadConfigFn: typeof loadConfig = loadConfig) =>
  (pi: ExtensionAPI): void => {
    // Read at load: pi rejects action methods such as getSettings() until
    // loading finishes, and a factory throw fails the load loudly. The loader
    // is a parameter so specs never read the real settings file.
    const state = createSessionState(agentsFor(loadConfigFn()));

    /** True while any owned job has not yet reached a terminal outcome. */
    const hasUnfinished = (): boolean => {
      for (const jobId of state.owned) {
        if (!state.finished.has(jobId)) return true;
      }
      return false;
    };

    const stopPolling = (): void => {
      const stop = state.timer;
      state.timer = undefined;
      if (stop !== undefined) stop();
    };

    /** Read every agent database once, then refresh the footer. Never throws. */
    const poll = async (): Promise<void> => {
      if (!hasUnfinished()) return;
      try {
        const batches = await Promise.all(
          state.agents.map(async (agent) => {
            try {
              const rows = await deps.queryJobs(agent.dbPath, agent.kind);
              state.watchError.delete(agent.id);
              state.errorAnnounced.delete(agent.id);
              return rows;
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              state.watchError.set(agent.id, message);
              if (!state.errorAnnounced.has(agent.id)) {
                state.errorAnnounced.add(agent.id);
                sendAlert(pi, state, watchErrorText(agent, message));
              }
              return [];
            }
          }),
        );
        for (const [index, rows] of batches.entries()) {
          const agent = state.agents[index];
          if (agent === undefined) continue;
          for (const row of rows) {
            if (!state.owned.has(row.jobId)) continue;
            state.agentOf.set(row.jobId, agent);
            if (row.status === TERMINAL_STATUS) {
              state.active.get(agent.id)?.delete(row.jobId);
              if (state.announced.has(row.jobId)) continue;

              // Mark the job announced before sending: if the send throws,
              // the announced check blocks a retry storm on the next poll.
              state.announced.add(row.jobId);
              const outcome: JobOutcome = row.outcome ?? {
                status: "failed",
                message: "unknown outcome",
              };
              state.finished.set(row.jobId, outcome);
              sendAlert(
                pi,
                state,
                alertText({ agent, jobId: row.jobId, brief: row.brief, outcome }),
              );
            } else {
              const active = state.active.get(agent.id) ?? new Map<string, JobRow>();
              active.set(row.jobId, row);
              state.active.set(agent.id, active);
            }
          }
        }
        renderFooter(state);
        if (!hasUnfinished()) stopPolling();
      } catch {
        // The poll is best-effort: a broken UI or timer never reaches the session.
      }
    };

    pi.on("tool_result", (event, ctx) => {
      state.ctx = ctx;
      if (event.isError) return;
      const agent = state.agents.find((candidate) => isSubmitTool(candidate, event.toolName));
      if (agent === undefined) return;
      const jobId = extractJobId(event.content);
      if (jobId === undefined) return;
      state.owned.add(jobId);
      state.agentOf.set(jobId, agent);
      if (state.timer === undefined) {
        state.timer = deps.makeInterval(() => void poll(), POLL_MS);
      }
      void poll();
    });

    pi.on("session_start", (_event, ctx) => {
      state.ctx = ctx;
    });

    pi.on("session_shutdown", () => {
      stopPolling();
    });
  };

export default durableWatchExtension();
