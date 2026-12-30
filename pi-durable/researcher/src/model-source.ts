/**
 * Resolves the researcher's model request to the facts pi keeps for that model.
 * dotfiles is the single source of truth: `MODEL=default` inherits pi's
 * defaultProvider/defaultModel from settings.json, and every fact (baseUrl,
 * context window, output cap, reasoning) comes from models.json. Nothing is
 * copied into .env, so a model swap never needs a researcher edit.
 */

import { join } from "node:path";
import { ConfigError, type ConfigFs } from "./config.ts";

export interface ResolvedModel {
  provider: string;
  modelId: string;
  baseUrl: string;
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
  apiKey: string;
}

/** pi's models.json default when a model omits maxTokens. */
const DEFAULT_MAX_TOKENS = 16384;

/** Agent directory holding pi's settings and models files. */
export const agentDirPath = (
  homeDir: string,
  env: Record<string, string | undefined> = process.env,
): string => env["PI_CODING_AGENT_DIR"] ?? join(homeDir, ".pi", "agent");

const recordOf = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? // SAFETY: the guard above proves a plain object, so string-keyed reads are safe.
      (value as Record<string, unknown>)
    : null;

const readJson = (path: string, fs: ConfigFs): Record<string, unknown> | null => {
  let text: string;
  try {
    text = fs.readFileSync(path, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`${path}: cannot read (${reason})`, { path });
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return recordOf(parsed);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`${path}: is not valid JSON (${reason})`, { path });
  }
};

const readField = (source: Record<string, unknown> | null, key: string, path: string): string => {
  const raw = source === null ? null : source[key];
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new ConfigError(`${path}: missing ${key}`, { key, path });
  }
  return raw.trim();
};

const splitRef = (request: string): { provider: string; modelId: string } => {
  const slash = request.indexOf("/");
  const provider = slash <= 0 ? "" : request.slice(0, slash).trim();
  const modelId = slash <= 0 ? "" : request.slice(slash + 1).trim();
  if (provider === "" || modelId === "") {
    throw new ConfigError(`MODEL must be "default" or "provider/model", got "${request}"`, {
      key: "MODEL",
    });
  }
  return { provider, modelId };
};

const positiveInteger = (raw: unknown, key: string, path: string): number => {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) {
    throw new ConfigError(`${path}: ${key} must be a positive integer`, { key, path });
  }
  return raw;
};

const baseUrlOf = (
  modelEntry: Record<string, unknown>,
  providerEntry: Record<string, unknown>,
  provider: string,
  path: string,
): string => {
  const raw =
    typeof modelEntry["baseUrl"] === "string" ? modelEntry["baseUrl"] : providerEntry["baseUrl"];
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new ConfigError(`${path}: provider "${provider}" has no baseUrl`, { key: "MODEL", path });
  }
  return raw.trim();
};

/** Resolve pi's `apiKey` field: literal, or `$NAME` read from the environment. */
const resolveApiKey = (
  providerEntry: Record<string, unknown>,
  provider: string,
  path: string,
  env: Record<string, string | undefined>,
): string => {
  const raw = providerEntry["apiKey"];
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new ConfigError(`${path}: provider "${provider}" has no apiKey`, {
      key: "MODEL",
      path,
    });
  }
  const value = raw.trim();
  if (value.startsWith("!")) {
    throw new ConfigError(
      `${path}: provider "${provider}" apiKey command form is not supported; use a literal or $NAME`,
      { key: "MODEL", path },
    );
  }
  if (!value.startsWith("$")) return value;
  const name = value.slice(1);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new ConfigError(`${path}: provider "${provider}" apiKey "${value}" is not $NAME`, {
      key: "MODEL",
      path,
    });
  }
  const resolved = env[name];
  if (typeof resolved !== "string" || resolved === "") {
    throw new ConfigError(
      `${path}: provider "${provider}" apiKey needs $${name}, which is not set in the environment`,
      { key: "MODEL", path },
    );
  }
  return resolved;
};

/** Resolve `default` or `provider/model` to the model facts in pi's files. */
export const resolveModel = (
  request: string,
  agentDir: string,
  fs: ConfigFs,
  env: Record<string, string | undefined>,
): ResolvedModel => {
  const settingsPath = join(agentDir, "settings.json");
  const modelsPath = join(agentDir, "models.json");
  const settings = readJson(settingsPath, fs);
  const models = readJson(modelsPath, fs);
  const split =
    request === "default"
      ? {
          provider: readField(settings, "defaultProvider", settingsPath),
          modelId: readField(settings, "defaultModel", settingsPath),
        }
      : splitRef(request);
  const providers = recordOf(models === null ? null : models["providers"]);
  const providerEntry = recordOf(providers === null ? null : providers[split.provider]);
  if (providerEntry === null) {
    throw new ConfigError(`${modelsPath}: has no provider "${split.provider}"`, {
      key: "MODEL",
      path: modelsPath,
    });
  }
  const listed = providerEntry["models"];
  const entries = Array.isArray(listed) ? listed : [];
  const modelEntry = recordOf(entries.find((entry) => recordOf(entry)?.["id"] === split.modelId));
  if (modelEntry === null) {
    throw new ConfigError(
      `${modelsPath}: provider "${split.provider}" has no model "${split.modelId}"`,
      { key: "MODEL", path: modelsPath },
    );
  }
  const baseUrl = baseUrlOf(modelEntry, providerEntry, split.provider, modelsPath);
  const contextWindow = positiveInteger(modelEntry["contextWindow"], "contextWindow", modelsPath);
  const maxTokens =
    "maxTokens" in modelEntry
      ? positiveInteger(modelEntry["maxTokens"], "maxTokens", modelsPath)
      : DEFAULT_MAX_TOKENS;
  return {
    provider: split.provider,
    modelId: split.modelId,
    baseUrl,
    contextWindow,
    maxTokens,
    reasoning: modelEntry["reasoning"] === true,
    apiKey: resolveApiKey(providerEntry, split.provider, modelsPath, env),
  };
};
