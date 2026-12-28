/**
 * Subagent wiring, read from pi's `subagent` settings namespace.
 *
 * The settings file is read at load, not through `pi.getSettings()`: pi rejects
 * every action method until loading finishes, and a factory that throws fails
 * the load loudly. Every key is required and unknown keys are refused, so
 * there are no defaults to hide a setting nobody chose. The model's address is
 * never copied here: `model: "default"` inherits pi's defaultProvider and
 * defaultModel, and the provider's baseUrl comes from pi's models.json.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  ConfigError,
  modelSourcePaths,
  resolveModel,
  type ConfigFs,
  type ModelSourcePaths,
} from "./model-source.ts";

export { ConfigError, type ConfigFs, type ModelSourcePaths };

export interface SubagentConfig {
  /** `provider/model` string passed to the subagent pi's --model flag. */
  model: string;
  /** Byte cap on the subagent summary returned to the orchestrator. */
  outputCap: number;
  /** Hard per-task deadline; the subagent process is killed past it. 0 disables. */
  timeoutMs: number;
  /** Model host probed for liveness before spawning. Empty disables it. */
  probeHost: string;
  /** Port the model host answers on. */
  probePort: number;
  /** Abort budget for the liveness probe in ms. */
  probeTimeoutMs: number;
}

/** Top-level key this extension reads in settings.json. */
export const SETTINGS_KEY = "subagent";

const KNOWN_KEYS: readonly string[] = [
  "model",
  "outputCap",
  "timeoutMs",
  "probeHost",
  "probePort",
  "probeTimeoutMs",
];

const readString = (source: Record<string, unknown>, key: string): string => {
  const raw = source[key];
  if (raw === undefined) {
    throw new ConfigError(`settings.json is missing ${SETTINGS_KEY}.${key}`, key);
  }
  if (typeof raw !== "string") {
    throw new ConfigError(`${SETTINGS_KEY}.${key} must be a string`, key);
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    throw new ConfigError(`${SETTINGS_KEY}.${key} must not be empty`, key);
  }
  return trimmed;
};

const readOptionalString = (source: Record<string, unknown>, key: string): string | null => {
  const raw = source[key];
  if (raw === undefined) return null;
  if (typeof raw !== "string") {
    throw new ConfigError(`${SETTINGS_KEY}.${key} must be a string`, key);
  }
  return raw.trim();
};

const readInteger = (
  source: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
): number => {
  const raw = source[key];
  if (raw === undefined) {
    throw new ConfigError(`settings.json is missing ${SETTINGS_KEY}.${key}`, key);
  }
  if (typeof raw !== "number" || !Number.isInteger(raw)) {
    throw new ConfigError(`${SETTINGS_KEY}.${key} must be an integer`, key);
  }
  if (raw < min || raw > max) {
    throw new ConfigError(`${SETTINGS_KEY}.${key} must be between ${min} and ${max}`, key);
  }
  return raw;
};

const readOptionalInteger = (
  source: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
): number | null => (source[key] === undefined ? null : readInteger(source, key, min, max));

/** Read and validate the `subagent` namespace. Absent is an error, never a default. */
export const readConfig = (
  settings: unknown,
  models: unknown,
  paths: ModelSourcePaths,
): SubagentConfig => {
  if (settings === null || typeof settings !== "object") {
    throw new ConfigError(`settings.json is missing the ${SETTINGS_KEY} namespace`, SETTINGS_KEY);
  }
  // SAFETY: `pi.getSettings()` returns the parsed settings object, and
  // settings.json allows top-level keys beyond the typed `Settings` schema
  // (which has no `subagent` member). The value read here is validated by
  // readNamespace before any field is used, so an unexpected shape throws
  // rather than reaching the runner.
  const namespace = (settings as Record<string, unknown>)[SETTINGS_KEY];
  return readNamespace(namespace, settings, models, paths);
};

/**
 * Where pi keeps its settings file. `PI_CODING_AGENT_DIR` overrides the config
 * directory (docs/environment-variables.md); the default is `~/.pi/agent`.
 */
export const settingsFilePath = (env: Record<string, string | undefined> = process.env): string =>
  modelSourcePaths(env).settings;

/** Reads a file; injected so specs never touch disk. */
export const defaultConfigFs: ConfigFs = {
  readFileSync: (path: string, encoding: "utf8") => readFileSync(path, encoding),
};

const readJson = (path: string, fs: ConfigFs): Record<string, unknown> => {
  let text: string;
  try {
    text = fs.readFileSync(path, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`subagent: cannot read ${path} (${reason})`, SETTINGS_KEY, path);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`subagent: ${path} is not valid JSON (${reason})`, SETTINGS_KEY, path);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ConfigError(`subagent: ${path} must contain a JSON object`, SETTINGS_KEY, path);
  }
  // SAFETY: the guard above proves a plain object, so string-keyed reads are safe.
  return parsed as Record<string, unknown>;
};

/**
 * Load and validate the namespace from pi's settings file at extension load.
 * The cost, documented on purpose: only the user-level file is read, so
 * project-level overrides do not apply to this namespace.
 */
export const loadConfig = (
  path: string = settingsFilePath(),
  fs: ConfigFs = defaultConfigFs,
): SubagentConfig => {
  const paths: ModelSourcePaths = { settings: path, models: join(dirname(path), "models.json") };
  return readConfig(readJson(paths.settings, fs), readJson(paths.models, fs), paths);
};

const readNamespace = (
  raw: unknown,
  settings: unknown,
  models: unknown,
  paths: ModelSourcePaths,
): SubagentConfig => {
  if (raw === undefined) {
    throw new ConfigError(`settings.json is missing the ${SETTINGS_KEY} namespace`, SETTINGS_KEY);
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConfigError(`settings.json "${SETTINGS_KEY}" must be an object`, SETTINGS_KEY);
  }
  // SAFETY: the guard above proves a plain object, so string-keyed reads are safe.
  const source = raw as Record<string, unknown>;
  for (const key of Object.keys(source)) {
    if (!KNOWN_KEYS.includes(key)) {
      throw new ConfigError(`unknown ${SETTINGS_KEY} setting "${key}"`, key);
    }
  }
  const resolved = resolveModel(readString(source, "model"), settings, models, paths);
  const probeHost = readOptionalString(source, "probeHost");
  const probePort = readOptionalInteger(source, "probePort", 1, 65535);
  return {
    model: resolved.ref,
    outputCap: readInteger(source, "outputCap", 1, Number.MAX_SAFE_INTEGER),
    timeoutMs: readInteger(source, "timeoutMs", 0, Number.MAX_SAFE_INTEGER),
    probeHost: probeHost === null ? resolved.host : probeHost,
    probePort: probePort === null ? resolved.port : probePort,
    probeTimeoutMs: readInteger(source, "probeTimeoutMs", 1, Number.MAX_SAFE_INTEGER),
  };
};
