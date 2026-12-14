/**
 * pi-to-go configuration: the machine-level `pi-to-go` namespace in pi's settings,
 * the product tuning constants, the state paths under `~/.pi-to-go`, the api-hub
 * argv and entry-path resolver, and the mode gate.
 *
 * The environment — port, bind address, advertised name — comes from the
 * `pi-to-go` namespace in `<agentDir>/settings.json`. The agent directory is pi's
 * own: `PI_CODING_AGENT_DIR` when set, otherwise `~/.pi/agent`. A missing or
 * invalid namespace is a refusal, never a fallback: a bridge or hub that silently
 * invented a port would bind somewhere unpredictable and fight the next process
 * that did the same.
 *
 * Socket and log are not configuration. They are product paths under
 * `~/.pi-to-go`, shared by every session on the machine, so one hub serves every
 * project without a file in any repository.
 *
 * Bridge and api-hub both import this file, so it imports no pi module and no bridge
 * module — only `wire.ts` (for the protocol tag) and `node:path`/`node:url`, which
 * read nothing. The settings read arrives as a parameter, so a spec needs no disk.
 */

import { join } from "node:path";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { PROTOCOL } from "./wire.ts";

/** Footer slot this extension writes. */
export const STATUS_KEY = "pi-to-go";

/** Node majors that strip types without a flag. pi 1.8.0 requires >= 22.19.0. */
export const MIN_NODE_MAJOR = 22;

/** Major from which Node strips types with no flag; below it, pass the flag. */
export const TYPE_STRIP_FLAG_NODE_MAJOR = 24;

/** Flag asked of PATH when pi is not running as node (e.g. a compiled Bun binary). */
export const NODE_COMMAND = "node";

/** Flag that enables type stripping on Node majors that need it. */
export const TYPE_STRIP_FLAG = "--experimental-strip-types";

/** Namespace the environment lives under in pi's settings file. */
const SETTINGS_NAMESPACE = "pi-to-go";

/** The settings file under pi's agent directory. */
const SETTINGS_FILE = "settings.json";

/** Runtime state directory under the home directory, shared by every session. */
const STATE_DIR = ".pi-to-go";

/** api-hub unix socket, relative to `STATE_DIR`. */
const SOCKET_FILE = "hub.sock";

/** api-hub log, relative to `STATE_DIR`. */
const LOG_FILE = "hub.log";

/** The three keys the namespace must carry, in the order the refusal messages list them. */
export const ENVIRONMENT_KEYS = ["port", "bind", "advertise"] as const;

/** One required key of the settings namespace. */
export type EnvironmentKey = (typeof ENVIRONMENT_KEYS)[number];

/**
 * The environment: everything a specific machine decides. No value here is derived,
 * defaulted or guessed — each is spelled in the settings namespace.
 */
export interface Environment {
  /** TCP port the api-hub binds and advertises. */
  port: number;
  /** Interface address the hub binds; never `0.0.0.0`. */
  bindHost: string;
  /** Address the hub advertises: what the page prints and what a client dials. */
  advertiseHost: string;
}

/**
 * Product tuning: behaviour constants that are the same on every machine, so they
 * are not part of the environment and are not configurable.
 */
export const TUNING = {
  batchMs: 200,
  keepaliveMs: 15000,
  spawnWaitMs: 3000,
  retryMs: 2000,
  maxSpawnAttempts: 3,
  backoffStartMs: 5000,
  backoffMaxMs: 60000,
  graceMs: 5000,
  requestTimeoutMs: 5000,
  sseQueueFrames: 1000,
  historyTurns: 40,
  viewTailChars: 800,
  logMaxBytes: 10_485_760,
} as const;

/** Fully resolved runtime configuration: the environment, state paths and tuning. */
export interface PiToGoConfig extends Environment {
  /** api-hub unix socket, derived from the home directory. */
  socketPath: string;
  /** api-hub log file, derived from the home directory. */
  logPath: string;
  batchMs: number;
  keepaliveMs: number;
  spawnWaitMs: number;
  retryMs: number;
  maxSpawnAttempts: number;
  backoffStartMs: number;
  backoffMaxMs: number;
  graceMs: number;
  requestTimeoutMs: number;
  sseQueueFrames: number;
  historyTurns: number;
  viewTailChars: number;
  logMaxBytes: number;
  protocol: string;
}

/** A config refusal: the settings are absent, unreadable, unparsable, or wrong in a key. */
export class ConfigError extends Error {
  readonly key: string | undefined;
  readonly path: string | undefined;

  constructor(message: string, key?: string, path?: string) {
    super(message);
    this.name = "ConfigError";
    this.key = key;
    this.path = path;
  }
}

/** Absolute path of pi's settings file for an agent directory. */
function settingsPath(agentDir: string): string {
  return join(agentDir, SETTINGS_FILE);
}

/** Read a whole UTF-8 file; the seam a spec replaces so no spec touches disk. */
type ReadSettingsFile = (path: string) => string;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Validate one parsed settings object into an `Environment`.
 *
 * Every key is required and every unknown key is refused: a typo that silently did
 * nothing would leave a hub on a port nobody expected, which is the failure this
 * strictness exists to prevent.
 */
function validateEnvironment(path: string, parsed: unknown): Environment {
  if (!isRecord(parsed)) {
    throw new ConfigError(`settings at ${path} is not a JSON object`, undefined, path);
  }
  const namespace = parsed[SETTINGS_NAMESPACE];
  if (!isRecord(namespace)) {
    throw new ConfigError(
      `settings at ${path} has no ${JSON.stringify(SETTINGS_NAMESPACE)} object`,
      SETTINGS_NAMESPACE,
      path,
    );
  }
  const qualified = (key: string): string => `${SETTINGS_NAMESPACE}.${key}`;
  for (const key of Object.keys(namespace)) {
    if (!(ENVIRONMENT_KEYS as readonly string[]).includes(key)) {
      throw new ConfigError(
        `settings at ${path} has unknown key ${JSON.stringify(qualified(key))}`,
        qualified(key),
        path,
      );
    }
  }
  for (const key of ENVIRONMENT_KEYS) {
    if (!(key in namespace)) {
      throw new ConfigError(
        `settings at ${path} is missing ${JSON.stringify(qualified(key))}`,
        qualified(key),
        path,
      );
    }
  }
  const rawPort = namespace["port"];
  if (
    typeof rawPort !== "number" ||
    !Number.isInteger(rawPort) ||
    rawPort <= 0 ||
    rawPort > 65535
  ) {
    throw new ConfigError(
      `settings at ${path} has port ${JSON.stringify(rawPort)}: expected 1-65535`,
      qualified("port"),
      path,
    );
  }
  const text = (key: Exclude<EnvironmentKey, "port">): string => {
    const value = namespace[key];
    if (typeof value !== "string" || value.trim() === "") {
      throw new ConfigError(
        `settings at ${path} has ${key} ${JSON.stringify(value)}: expected a non-empty string`,
        qualified(key),
        path,
      );
    }
    return value;
  };
  return { port: rawPort, bindHost: text("bind"), advertiseHost: text("advertise") };
}

/**
 * Resolve the runtime configuration for an agent directory and home directory.
 *
 * The namespace is required. There is no default port, no interface scan and no
 * address sniffed from the machine: those are exactly the values a process must not
 * guess. Socket and log are derived here, because they are product paths: the
 * bridge must know the socket before any hub exists, and the hub owns creating it.
 */
export function loadConfig(
  readSettings: ReadSettingsFile,
  agentDir: string,
  homeDir: string,
): PiToGoConfig {
  const path = settingsPath(agentDir);
  let text: string;
  try {
    text = readSettings(path);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`no settings at ${path}: ${reason}`, undefined, path);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`settings at ${path} is not valid JSON: ${reason}`, undefined, path);
  }
  return {
    ...validateEnvironment(path, parsed),
    socketPath: join(homeDir, STATE_DIR, SOCKET_FILE),
    logPath: join(homeDir, STATE_DIR, LOG_FILE),
    ...TUNING,
    protocol: PROTOCOL,
  };
}

/** pi's run modes, as a local literal union: this file is forbidden from importing pi. */
export type RunMode = "tui" | "rpc" | "json" | "print";

/** The bridge is active in TUI and RPC runs only; a json/print pi never attaches, never spawns and never writes the footer slot. */
export function bridgeActive(mode: RunMode): boolean {
  return mode === "tui" || mode === "rpc";
}

/** Loopback counts as reachable: a name that resolves to this machine is still this machine. */
export function isLoopback(address: string): boolean {
  return address === "127.0.0.1" || address === "::1";
}

/** The interpreter the spawned api-hub runs under. */
export interface HubInterpreter {
  command: string;
  major: number;
}

/** True when `process.execPath` is a node binary rather than a compiled pi. */
export function isNodeExecPath(execPath: string): boolean {
  const name = basename(execPath).toLowerCase();
  return name === "node" || name === "node.exe";
}

/**
 * `process.execPath` when it is node; otherwise plain `node` from PATH, whose
 * major is asserted before spawn, because a PATH node older than the type
 * stripper cannot run the hub at all.
 */
export function selectHubInterpreter(execPath: string, nodeMajor: number): HubInterpreter {
  return { command: isNodeExecPath(execPath) ? execPath : NODE_COMMAND, major: nodeMajor };
}

/** True when this Node major still needs the type-stripping flag. */
export function needsTypeStripFlag(major: number): boolean {
  return major < TYPE_STRIP_FLAG_NODE_MAJOR;
}

/**
 * The argv the detached api-hub is spawned with: interpreter, the
 * type-stripping flag only where the running major needs it, then the entry
 * path. The major is asserted here, before any spawn, so an unusable interpreter
 * fails with a message naming it instead of leaving a child that dies silently.
 */
export function buildHubArgv(interpreter: HubInterpreter, entryPath: string): string[] {
  if (interpreter.major < MIN_NODE_MAJOR) {
    throw new Error(
      `api-hub needs node >= ${String(MIN_NODE_MAJOR)}, got major ${String(interpreter.major)} ` +
        `(interpreter: ${interpreter.command})`,
    );
  }
  const argv = [interpreter.command];
  if (needsTypeStripFlag(interpreter.major)) argv.push(TYPE_STRIP_FLAG);
  argv.push(entryPath);
  return argv;
}

/**
 * Absolute path of the api-hub entry, resolved from this module's own URL:
 * `__dirname` does not exist in type-stripped ESM, and the extension is loaded
 * through a symlink that jiti may wrap differently, so any other resolution
 * points the spawn at a path that is not the hub.
 */
export function hubEntryPath(): string {
  return fileURLToPath(new URL("api-hub/index.ts", import.meta.url));
}
