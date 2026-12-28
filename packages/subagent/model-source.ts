/**
 * Resolves the model a consumer names to its `provider/model` ref and the facts
 * pi keeps for it in models.json. dotfiles is the single source of truth: the
 * subagent namespace says "default" to inherit pi's defaultProvider/defaultModel,
 * and no model address is copied into extension settings.
 */

import { homedir } from "node:os";
import { join } from "node:path";

/** A bad setting, named so the reader knows which key to fix. */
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

/** Injected file reads, so specs never touch disk. */
export interface ConfigFs {
  readFileSync(path: string, encoding: "utf8"): string;
}

export interface ModelSourcePaths {
  settings: string;
  models: string;
}

export interface ResolvedModel {
  ref: string;
  baseUrl: string;
  host: string;
  port: number;
}

const agentDirPath = (env: Record<string, string | undefined>): string =>
  env["PI_CODING_AGENT_DIR"] ?? join(homedir(), ".pi", "agent");

/** Where pi keeps the two files that name the machine's default model. */
export const modelSourcePaths = (
  env: Record<string, string | undefined> = process.env,
): ModelSourcePaths => {
  const dir = agentDirPath(env);
  return { settings: join(dir, "settings.json"), models: join(dir, "models.json") };
};

const recordOf = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? // SAFETY: the guard above proves a plain object, so string-keyed reads are safe.
      (value as Record<string, unknown>)
    : null;

const readDefaultField = (settings: unknown, key: string, path: string): string => {
  const source = recordOf(settings);
  const raw = source === null ? null : source[key];
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new ConfigError(`${path} is missing ${key}`, key, path);
  }
  return raw.trim();
};

const splitRef = (request: string, path: string): { provider: string; modelId: string } => {
  const slash = request.indexOf("/");
  const provider = slash <= 0 ? "" : request.slice(0, slash).trim();
  const modelId = slash <= 0 ? "" : request.slice(slash + 1).trim();
  if (provider === "" || modelId === "") {
    throw new ConfigError(
      `${path}: subagent.model must be "default" or "provider/model", got "${request}"`,
      "model",
      path,
    );
  }
  return { provider, modelId };
};

const providerBaseUrl = (models: unknown, provider: string, path: string): string => {
  const root = recordOf(models);
  const providers = root === null ? null : recordOf(root["providers"]);
  const entry = providers === null ? null : recordOf(providers[provider]);
  const baseUrl = entry === null ? null : entry["baseUrl"];
  if (typeof baseUrl !== "string" || baseUrl.trim() === "") {
    throw new ConfigError(`${path} has no baseUrl for provider "${provider}"`, "model", path);
  }
  return baseUrl.trim();
};

/** Resolve `default` or `provider/model` against pi's settings and models files. */
export const resolveModel = (
  request: string,
  settings: unknown,
  models: unknown,
  paths: ModelSourcePaths,
): ResolvedModel => {
  const split =
    request === "default"
      ? {
          provider: readDefaultField(settings, "defaultProvider", paths.settings),
          modelId: readDefaultField(settings, "defaultModel", paths.settings),
        }
      : splitRef(request, paths.settings);
  const baseUrl = providerBaseUrl(models, split.provider, paths.models);
  const url = URL.parse(baseUrl);
  if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) {
    throw new ConfigError(
      `${paths.models}: provider "${split.provider}" baseUrl "${baseUrl}" is not an http or https URL`,
      "model",
      paths.models,
    );
  }
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  return { ref: `${split.provider}/${split.modelId}`, baseUrl, host: url.hostname, port };
};
