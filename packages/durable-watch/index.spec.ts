import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import { agentsFor } from "./config.ts";
import type { DurableWatchDeps } from "./deps.ts";
import {
  type AgentCounts,
  type FooterTheme,
  buildFooterParts,
  durableWatchExtension,
  isSubmitResult,
} from "./index.ts";
import type { JobOutcome, JobRow } from "./deps.ts";

type Factory = ReturnType<typeof durableWatchExtension>;
type Pi = Parameters<Factory>[0];

/** Identity theme: fg hands back its text, so footer output stays plain. */
const identityTheme: FooterTheme = {
  fg: (_color: ThemeColor, text: string) => text,
};

type HandlerName = "session_start" | "tool_result" | "session_shutdown";
type Handler = (event: never, ctx: never) => unknown;

interface FakePi {
  registered: string[];
  handlers: Record<HandlerName, Handler | undefined>;
  sent: { customType: string; content: string; display: boolean }[];
  sentOptions: { triggerTurn?: boolean; deliverAs?: string }[];
  statusCalls: { key: string; text: string | undefined }[];
  on(event: string, handler: Handler): void;
  sendMessage(
    message: { customType: string; content: string; display: boolean },
    options: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
  ): void;
  ui: { setStatus(key: string, text: string | undefined): void; theme: FooterTheme };
}

const DB_PATH = "/db/research.sqlite";

const WATCH_AGENTS = agentsFor({ dbPath: DB_PATH });

/** The namespace the factory reads at load; no spec touches the real file. */
const watchConfigFor = () => ({ dbPath: DB_PATH });

const createFakePi = (): FakePi => {
  const registered: string[] = [];
  const handlers: Record<HandlerName, Handler | undefined> = {
    session_start: undefined,
    tool_result: undefined,
    session_shutdown: undefined,
  };
  const sent: { customType: string; content: string; display: boolean }[] = [];
  const sentOptions: { triggerTurn?: boolean; deliverAs?: string }[] = [];
  const statusCalls: { key: string; text: string | undefined }[] = [];
  return {
    registered,
    handlers,
    sent,
    sentOptions,
    statusCalls,
    on(event, handler) {
      registered.push(event);
      (handlers as Record<string, Handler>)[event] = handler;
    },
    sendMessage(message, options) {
      sent.push(message);
      sentOptions.push(options);
    },
    ui: {
      setStatus(key, text) {
        statusCalls.push({ key, text });
      },
      theme: identityTheme,
    },
  };
};

/**
 * The context the extension reads: UI availability, idle state, and the
 * footer sink. The extension renders the footer through the handler context
 * (`ctx.ui.setStatus`), not `pi.ui`, so the fake context writes into the fake
 * pi's recorded status calls.
 */
const createCtx = (pi: FakePi, opts: { hasUI?: boolean; idle?: boolean } = {}) => ({
  hasUI: opts.hasUI ?? true,
  isIdle: () => opts.idle ?? true,
  ui: {
    setStatus: (key: string, text: string | undefined) => {
      pi.statusCalls.push({ key, text });
    },
    theme: identityTheme,
  },
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const JOB = "12345678-1234-1234-1234-1234567890ab";
const OTHER_JOB = "87654321-4321-4321-4321-4321567890ab";

/** tasks.kind of the watched agent; the row map is keyed by it. */
const RESEARCH_KIND = "research.job";

/**
 * Deps whose databases answer with fixed rows per agent kind, so no test
 * depends on where the database actually lives on this machine.
 */
const rowDeps = (
  rows: Partial<Record<string, JobRow[]>>,
  opts: { throwOn?: string; intervalFires?: (fn: () => void) => void } = {},
): DurableWatchDeps => ({
  queryJobs: async (_dbPath: string, kind: string) => {
    if (opts.throwOn === kind) throw new Error("locked db");
    return rows[kind] ?? [];
  },
  makeInterval: (fn) => {
    if (opts.intervalFires !== undefined) opts.intervalFires(fn);
    return () => undefined;
  },
});

const row = (
  jobId: string,
  status: string,
  brief: string,
  step: number,
  outcome: JobOutcome | null = status === "terminal" ? { status: "completed" } : null,
): JobRow => ({
  jobId,
  status,
  brief,
  step,
  outcome,
});

/** Start the extension and drive its first poll. */
const start = async (deps: DurableWatchDeps, pi: FakePi, ctx = createCtx(pi)): Promise<void> => {
  durableWatchExtension(deps, watchConfigFor)(pi as unknown as Pi);
  await pi.handlers.session_start?.({} as never, ctx as never);
  await settle();
};

const createFakeDeps = (): DurableWatchDeps => ({
  queryJobs: async () => [],
  makeInterval: () => () => {},
});

test("the extension reads its database path from the settings namespace", async () => {
  const paths: string[] = [];
  const deps: DurableWatchDeps = {
    queryJobs: async (dbPath: string) => {
      paths.push(dbPath);
      return [row(JOB, "running", "topic", 1)];
    },
    makeInterval: () => () => {},
  };
  const pi = createFakePi();
  await start(deps, pi);
  await pi.handlers.tool_result?.(
    {
      toolName: "research_submit",
      isError: false,
      content: [{ type: "text", text: JOB }],
    } as never,
    createCtx(pi) as never,
  );
  await settle();
  assert.deepEqual(paths, [DB_PATH]);
});

test("a session with no owned job never touches a database", async () => {
  const pi = createFakePi();
  let queries = 0;
  const deps: DurableWatchDeps = {
    queryJobs: async () => {
      queries += 1;
      return [row(JOB, "terminal", "topic", 1)];
    },
    makeInterval: () => () => {},
  };
  await start(deps, pi);
  assert.equal(queries, 0);
  assert.deepEqual(pi.sent, []);
  assert.deepEqual(pi.statusCalls, []);
});

test("an unconfigured watcher fails the load loudly instead of polling nothing", () => {
  const pi = createFakePi();
  assert.throws(
    () =>
      durableWatchExtension(createFakeDeps(), () => {
        throw new Error("settings.json is missing the durable-watch namespace");
      })(pi as unknown as Pi),
    /missing the durable-watch namespace/,
  );
});

test("returns an extension factory", () => {
  const factory: Factory = durableWatchExtension(createFakeDeps());
  assert.equal(typeof factory, "function");
});

test("registers the three lifecycle handlers", () => {
  const pi = createFakePi();
  durableWatchExtension(createFakeDeps())(pi as unknown as Pi);
  assert.deepEqual(pi.registered.toSorted(), ["session_shutdown", "session_start", "tool_result"]);
});

test("fake pi exposes a void sendMessage", () => {
  const pi = createFakePi();
  durableWatchExtension(createFakeDeps())(pi as unknown as Pi);
  assert.equal(typeof pi.sendMessage, "function");
});

test("footer part counts queued jobs first", () => {
  const parts = buildFooterParts(
    [{ label: "research", queued: 2, running: 0, newestStep: 0, completed: 0, failed: 0 }],
    identityTheme,
  );
  assert.deepEqual(parts, [" research: 2 queued"]);
});

test("footer part counts running jobs with the newest step", () => {
  const counts: AgentCounts[] = [
    { label: "research", queued: 0, running: 2, newestStep: 7, completed: 0, failed: 0 },
  ];
  const parts = buildFooterParts(counts, identityTheme);
  assert.deepEqual(parts, [" research: 2 running (step 7)"]);
});

test("footer part counts finished jobs", () => {
  const parts = buildFooterParts(
    [{ label: "research", queued: 0, running: 0, newestStep: 0, completed: 1, failed: 0 }],
    identityTheme,
  );
  assert.deepEqual(parts, [" research: 1 done"]);
});

test("footer part counts failed jobs in the error color", () => {
  const colors: { color: ThemeColor; text: string }[] = [];
  const theme: FooterTheme = {
    fg: (color, text) => {
      colors.push({ color, text });
      return text;
    },
  };
  const parts = buildFooterParts(
    [{ label: "research", queued: 0, running: 0, newestStep: 0, completed: 1, failed: 2 }],
    theme,
  );
  assert.deepEqual(parts, [" research: 1 done", " research: 2 failed"]);
  assert.ok(colors.some((call) => call.color === "error" && call.text === "2 failed"));
  assert.ok(colors.some((call) => call.color === "dim" && call.text === "1 done"));
});

test("footer reports one row per count: queued, running, then finished", () => {
  const parts = buildFooterParts(
    [
      { label: "research", queued: 1, running: 1, newestStep: 4, completed: 1, failed: 0 },
      { label: "research", queued: 0, running: 2, newestStep: 9, completed: 0, failed: 1 },
    ],
    identityTheme,
  );
  assert.deepEqual(parts, [
    " research: 1 queued",
    " research: 1 running (step 4)",
    " research: 1 done",
    " research: 2 running (step 9)",
    " research: 1 failed",
  ]);
});

test("footer is empty with no running and no finished jobs", () => {
  const parts = buildFooterParts(
    [{ label: "research", queued: 0, running: 0, newestStep: 0, completed: 0, failed: 0 }],
    identityTheme,
  );
  assert.deepEqual(parts, []);
});

test("isSubmitResult accepts the researcher's submit tool, bare and MCP-prefixed", () => {
  assert.equal(isSubmitResult("research_submit", WATCH_AGENTS), true);
  assert.equal(isSubmitResult("mcp__researcher__research_submit", WATCH_AGENTS), true);
});

test("isSubmitResult ignores other tools", () => {
  assert.equal(isSubmitResult("read", WATCH_AGENTS), false);
  assert.equal(isSubmitResult("research_status", WATCH_AGENTS), false);
  assert.equal(isSubmitResult("mcp__researcher__research_report", WATCH_AGENTS), false);
  assert.equal(isSubmitResult("submit", WATCH_AGENTS), false);
});

// ---------------------------------------------------------------------------
// Session behaviour: ownership, wake-up, footer

test("an owned running job shows in the footer with its step", async () => {
  const pi = createFakePi();
  const deps = rowDeps({ [RESEARCH_KIND]: [row(JOB, "running", "Qwen4 speed", 3)] });
  await start(deps, pi);
  await pi.handlers.tool_result?.(
    {
      toolName: "mcp__researcher__research_submit",
      isError: false,
      content: [{ type: "text", text: `queued job ${JOB}` }],
    } as never,
    createCtx(pi) as never,
  );
  await settle();

  const last = pi.statusCalls.at(-1);
  assert.equal(last?.text, " research: 1 running (step 3)");
  assert.deepEqual(pi.sent, []);
});

test("a finished owned job wakes an idle session with its agent's tools", async () => {
  const pi = createFakePi();
  const deps = rowDeps({ [RESEARCH_KIND]: [row(JOB, "terminal", "Qwen4 speed", 4)] });
  await start(deps, pi);
  await pi.handlers.tool_result?.(
    {
      toolName: "research_submit",
      isError: false,
      content: [{ type: "text", text: `job ${JOB} accepted` }],
    } as never,
    createCtx(pi) as never,
  );
  await settle();

  assert.equal(pi.sent.length, 1);
  const text = pi.sent[0]?.content ?? "";
  assert.ok(text.includes(JOB));
  assert.ok(text.includes("research_status"));
  assert.ok(text.includes("research_report"));
  assert.ok(text.includes("Qwen4 speed"));
  assert.equal(pi.sentOptions[0]?.triggerTurn, true);
});

test("a finished owned job steers a running turn", async () => {
  const pi = createFakePi();
  const deps = rowDeps({ [RESEARCH_KIND]: [row(JOB, "terminal", "build the thing", 9)] });
  await start(deps, pi, createCtx(pi, { idle: false }));
  await pi.handlers.tool_result?.(
    {
      toolName: "mcp__researcher__research_submit",
      isError: false,
      content: [{ type: "text", text: JOB }],
    } as never,
    createCtx(pi, { idle: false }) as never,
  );
  await settle();

  assert.equal(pi.sent.length, 1);
  assert.equal(pi.sentOptions[0]?.deliverAs, "steer");
  assert.equal(pi.sentOptions[0]?.triggerTurn, undefined);
  assert.ok((pi.sent[0]?.content ?? "").includes("research_report"));
});

test("each owned job wakes the session exactly once", async () => {
  const pi = createFakePi();
  let fire: (() => void) | undefined;
  const deps = rowDeps(
    { [RESEARCH_KIND]: [row(JOB, "terminal", "topic", 1)] },
    {
      intervalFires: (fn) => {
        fire = fn;
      },
    },
  );
  await start(deps, pi);
  await pi.handlers.tool_result?.(
    {
      toolName: "research_submit",
      isError: false,
      content: [{ type: "text", text: JOB }],
    } as never,
    createCtx(pi) as never,
  );
  await settle();
  assert.equal(pi.sent.length, 1);

  // Later polls see the same terminal row and stay quiet.
  fire?.();
  await settle();
  assert.equal(pi.sent.length, 1);
});

test("jobs owned by other sessions never alert", async () => {
  const pi = createFakePi();
  const deps = rowDeps({ [RESEARCH_KIND]: [row(JOB, "terminal", "topic", 2)] });
  await start(deps, pi);
  await settle();
  assert.deepEqual(pi.sent, []);
  assert.equal(pi.statusCalls.at(-1)?.text, undefined);
});

test("an errored submit claims nothing", async () => {
  const pi = createFakePi();
  const deps = rowDeps({ [RESEARCH_KIND]: [row(JOB, "terminal", "topic", 2)] });
  await start(deps, pi);
  await pi.handlers.tool_result?.(
    { toolName: "research_submit", isError: true, content: [{ type: "text", text: JOB }] } as never,
    createCtx(pi) as never,
  );
  await settle();
  assert.deepEqual(pi.sent, []);
});

test("a submit result with no job id claims nothing", async () => {
  const pi = createFakePi();
  const deps = rowDeps({ [RESEARCH_KIND]: [row(JOB, "terminal", "topic", 2)] });
  await start(deps, pi);
  await pi.handlers.tool_result?.(
    {
      toolName: "research_submit",
      isError: false,
      content: [{ type: "text", text: "no uuid here" }],
    } as never,
    createCtx(pi) as never,
  );
  await settle();
  assert.deepEqual(pi.sent, []);
});

test("a failed owned job hands over the error inline and skips the report tool", async () => {
  const pi = createFakePi();
  const deps = rowDeps({
    [RESEARCH_KIND]: [
      row(JOB, "terminal", "Qwen4 speed", 4, {
        status: "failed",
        message: "pass 1 failed: model_error",
      }),
    ],
  });
  await start(deps, pi);
  await pi.handlers.tool_result?.(
    {
      toolName: "research_submit",
      isError: false,
      content: [{ type: "text", text: `job ${JOB} accepted` }],
    } as never,
    createCtx(pi) as never,
  );
  await settle();

  assert.equal(pi.sent.length, 1);
  const text = pi.sent[0]?.content ?? "";
  assert.ok(text.includes("failed"));
  assert.ok(text.includes("pass 1 failed: model_error"));
  assert.ok(text.includes("research_status"));
  assert.ok(!text.includes("research_report"));
  assert.equal(pi.sentOptions[0]?.triggerTurn, true);
  assert.equal(pi.statusCalls.at(-1)?.text, " research: 1 failed");
});

test("an aborted job reads as failed, not done", async () => {
  const pi = createFakePi();
  const deps = rowDeps({
    [RESEARCH_KIND]: [row(JOB, "terminal", "topic", 1, { status: "failed", message: "aborted" })],
  });
  await start(deps, pi);
  await pi.handlers.tool_result?.(
    {
      toolName: "research_submit",
      isError: false,
      content: [{ type: "text", text: JOB }],
    } as never,
    createCtx(pi) as never,
  );
  await settle();

  assert.ok((pi.sent[0]?.content ?? "").includes("aborted"));
  assert.ok(!(pi.sent[0]?.content ?? "").includes("research_report"));
  assert.equal(pi.statusCalls.at(-1)?.text, " research: 1 failed");
});

test("a terminal row without an outcome still reads as failed", async () => {
  const pi = createFakePi();
  const deps = rowDeps({ [RESEARCH_KIND]: [row(JOB, "terminal", "topic", 1, null)] });
  await start(deps, pi);
  await pi.handlers.tool_result?.(
    {
      toolName: "research_submit",
      isError: false,
      content: [{ type: "text", text: JOB }],
    } as never,
    createCtx(pi) as never,
  );
  await settle();

  assert.ok((pi.sent[0]?.content ?? "").includes("unknown outcome"));
  assert.equal(pi.statusCalls.at(-1)?.text, " research: 1 failed");
});

test("finished counts persist in the footer for the session", async () => {
  const pi = createFakePi();
  let fire: (() => void) | undefined;
  const deps = rowDeps(
    {
      [RESEARCH_KIND]: [
        row(JOB, "terminal", "one", 1, { status: "completed" }),
        row(OTHER_JOB, "terminal", "two", 2, { status: "failed", message: "boom" }),
      ],
    },
    {
      intervalFires: (fn) => {
        fire = fn;
      },
    },
  );
  await start(deps, pi);
  const submit = async (jobId: string): Promise<void> => {
    await pi.handlers.tool_result?.(
      {
        toolName: "research_submit",
        isError: false,
        content: [{ type: "text", text: jobId }],
      } as never,
      createCtx(pi) as never,
    );
    await settle();
  };
  await submit(JOB);
  await submit(OTHER_JOB);
  assert.equal(pi.statusCalls.at(-1)?.text, " research: 1 done   research: 1 failed");

  fire?.();
  await settle();
  assert.equal(pi.sent.length, 2);
  assert.equal(pi.statusCalls.at(-1)?.text, " research: 1 done   research: 1 failed");
});

test("a broken agent database alerts once and shows a footer error until it reads again", async () => {
  const pi = createFakePi();
  let failing = true;
  let fire: (() => void) | undefined;
  const deps: DurableWatchDeps = {
    queryJobs: async () => {
      if (failing) throw new Error("locked db");
      return [];
    },
    makeInterval: (fn) => {
      fire = fn;
      return () => undefined;
    },
  };
  await start(deps, pi);
  await pi.handlers.tool_result?.(
    {
      toolName: "research_submit",
      isError: false,
      content: [{ type: "text", text: JOB }],
    } as never,
    createCtx(pi) as never,
  );
  await settle();

  assert.equal(pi.sent.length, 1);
  assert.ok((pi.sent[0]?.content ?? "").includes("cannot read the research database: locked db"));
  assert.ok((pi.statusCalls.at(-1)?.text ?? "").includes("research: watch error"));
  assert.ok((pi.statusCalls.at(-1)?.text ?? "").includes("research: 1 queued"));

  fire?.();
  await settle();
  assert.equal(pi.sent.length, 1);

  failing = false;
  fire?.();
  await settle();
  assert.equal(pi.statusCalls.at(-1)?.text, " research: 1 queued");

  failing = true;
  fire?.();
  await settle();
  assert.equal(pi.sent.length, 2);
});

test("the footer follows a job from queued to running to done, then polling stops", async () => {
  const pi = createFakePi();
  let rows: JobRow[] = [];
  let fire: (() => void) | undefined;
  let arms = 0;
  let stops = 0;
  const deps: DurableWatchDeps = {
    queryJobs: async () => rows,
    makeInterval: (fn) => {
      arms += 1;
      fire = fn;
      return () => {
        stops += 1;
      };
    },
  };
  await start(deps, pi);
  const submit = async (jobId: string): Promise<void> => {
    await pi.handlers.tool_result?.(
      {
        toolName: "research_submit",
        isError: false,
        content: [{ type: "text", text: jobId }],
      } as never,
      createCtx(pi) as never,
    );
    await settle();
  };
  await submit(JOB);
  assert.equal(pi.statusCalls.at(-1)?.text, " research: 1 queued");
  assert.equal(arms, 1);

  rows = [row(JOB, "running", "topic", 2)];
  fire?.();
  await settle();
  assert.equal(pi.statusCalls.at(-1)?.text, " research: 1 running (step 2)");

  rows = [row(JOB, "terminal", "topic", 3, { status: "completed" })];
  fire?.();
  await settle();
  assert.equal(pi.statusCalls.at(-1)?.text, " research: 1 done");
  assert.equal(pi.sent.length, 1);
  assert.equal(stops, 1);

  rows = [];
  await submit(OTHER_JOB);
  assert.equal(arms, 2);
  assert.equal(pi.statusCalls.at(-1)?.text, " research: 1 queued   research: 1 done");
});

test("the poll timer is armed on submit and cancelled at shutdown", async () => {
  const pi = createFakePi();
  const counts = { armed: 0, stopped: 0 };
  const deps: DurableWatchDeps = {
    queryJobs: async () => [],
    makeInterval: () => {
      counts.armed += 1;
      return () => {
        counts.stopped += 1;
      };
    },
  };
  await start(deps, pi);
  assert.equal(counts.armed, 0);
  await pi.handlers.tool_result?.(
    {
      toolName: "research_submit",
      isError: false,
      content: [{ type: "text", text: JOB }],
    } as never,
    createCtx(pi) as never,
  );
  await settle();
  assert.equal(counts.armed, 1);
  pi.handlers.session_shutdown?.({} as never, createCtx(pi) as never);
  assert.equal(counts.stopped, 1);
});

test("the footer is untouched without UI", async () => {
  const pi = createFakePi();
  const deps = rowDeps({ [RESEARCH_KIND]: [row(JOB, "running", "topic", 2)] });
  await start(deps, pi, createCtx(pi, { hasUI: false }));
  await pi.handlers.tool_result?.(
    {
      toolName: "research_submit",
      isError: false,
      content: [{ type: "text", text: JOB }],
    } as never,
    createCtx(pi, { hasUI: false }) as never,
  );
  await settle();
  assert.deepEqual(pi.statusCalls, []);
});

test("the footer aggregates the watched agent's owned jobs into one row", async () => {
  const pi = createFakePi();
  const deps = rowDeps({
    [RESEARCH_KIND]: [row(JOB, "running", "topic", 2), row(OTHER_JOB, "running", "brief", 7)],
  });
  await start(deps, pi);
  await pi.handlers.tool_result?.(
    {
      toolName: "research_submit",
      isError: false,
      content: [{ type: "text", text: JOB }],
    } as never,
    createCtx(pi) as never,
  );
  await settle();
  await pi.handlers.tool_result?.(
    {
      toolName: "mcp__researcher__research_submit",
      isError: false,
      content: [{ type: "text", text: OTHER_JOB }],
    } as never,
    createCtx(pi) as never,
  );
  await settle();
  assert.equal(pi.statusCalls.at(-1)?.text, " research: 2 running (step 7)");
});

test("the poll timer refreshes the footer on its own", async () => {
  const pi = createFakePi();
  let fire: (() => void) | undefined;
  const deps = rowDeps(
    { [RESEARCH_KIND]: [row(JOB, "running", "topic", 5)] },
    {
      intervalFires: (fn) => {
        fire = fn;
      },
    },
  );
  await start(deps, pi);
  await pi.handlers.tool_result?.(
    {
      toolName: "research_submit",
      isError: false,
      content: [{ type: "text", text: JOB }],
    } as never,
    createCtx(pi) as never,
  );
  await settle();
  assert.equal(pi.statusCalls.at(-1)?.text, " research: 1 running (step 5)");

  // The timer's own poll must refresh the footer again, not just the first one.
  assert.ok(fire !== undefined, "expected the extension to arm its poll timer");
  const before = pi.statusCalls.length;
  fire();
  await settle();

  assert.ok(pi.statusCalls.length > before, "expected the timer to drive a footer refresh");
  assert.equal(pi.statusCalls.at(-1)?.text, " research: 1 running (step 5)");
});

test("a footer that throws never reaches the session", async () => {
  const pi = createFakePi();
  const deps = rowDeps({ [RESEARCH_KIND]: [row(JOB, "running", "topic", 1)] });
  const ctx = {
    hasUI: true,
    isIdle: () => true,
    ui: {
      setStatus: () => {
        throw new Error("ui gone");
      },
      theme: identityTheme,
    },
  };

  durableWatchExtension(deps)(pi as unknown as Pi);
  await pi.handlers.session_start?.({} as never, ctx as never);
  await pi.handlers.tool_result?.(
    {
      toolName: "research_submit",
      isError: false,
      content: [{ type: "text", text: JOB }],
    } as never,
    ctx as never,
  );
  await settle();

  assert.deepEqual(pi.sent, []);
  assert.deepEqual(pi.statusCalls, []);
});

test("a job with no brief wakes the session without an empty quote", async () => {
  const pi = createFakePi();
  const deps = rowDeps({ [RESEARCH_KIND]: [row(JOB, "terminal", "", 1)] });
  await start(deps, pi);
  await pi.handlers.tool_result?.(
    {
      toolName: "research_submit",
      isError: false,
      content: [{ type: "text", text: JOB }],
    } as never,
    createCtx(pi) as never,
  );
  await settle();

  const text = pi.sent[0]?.content ?? "";
  assert.ok(text.includes(JOB));
  assert.ok(!text.includes("''"));
});
