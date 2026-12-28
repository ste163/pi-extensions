/**
 * Resolves the provider a pi-to-go e2e run drives. dotfiles is the single
 * source of truth: the default provider, model, and model facts come from pi's
 * settings and models files. PI_TO_GO_E2E_PROVIDER_* values override the
 * defaults for a run against another box; a missing file or key is an error
 * naming the file and key, never a guess.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { resolveValue } from "./dotenv.ts";

export interface ProviderResolveOptions {
  processEnv: Record<string, string | undefined>;
  fileValues: Map<string, string>;
  readFile(path: string): string;
  agentDir?: string;
}

export interface ResolvedProvider {
  label: string;
  model: string;
  baseUrl: string;
  contextWindow: number;
  reasoning: boolean;
}

type JsonObject = Record<string, unknown>;

const agentDirPath = (processEnv: Record<string, string | undefined>): string =>
  processEnv["PI_CODING_AGENT_DIR"] || join(homedir(), ".pi", "agent");

const recordOf = (value: unknown): JsonObject | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? // SAFETY: the guard above proves a plain object, so string-keyed reads are safe.
      (value as JsonObject)
    : null;

const readText = (path: string, readFile: (path: string) => string): string => {
  try {
    return readFile(path);
  } catch (error) {
    throw new Error(
      `${path}: cannot read (${error instanceof Error ? error.message : String(error)})`,
      { cause: error },
    );
  }
};

const readJsonObject = (path: string, readFile: (path: string) => string): JsonObject => {
  const text = readText(path, readFile);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `${path}: is not valid JSON (${error instanceof Error ? error.message : String(error)})`,
      { cause: error },
    );
  }
  const object = recordOf(parsed);
  if (object === null) throw new Error(`${path}: must contain a JSON object`);
  return object;
};

const readBaseUrl = (provider: JsonObject | null, label: string, path: string): string => {
  const baseUrl = provider === null ? null : provider["baseUrl"];
  if (typeof baseUrl !== "string" || baseUrl.trim() === "") {
    throw new Error(`${path}: missing baseUrl for provider "${label}"`);
  }
  return baseUrl.trim();
};

const readContextWindow = (
  entry: JsonObject,
  label: string,
  model: string,
  path: string,
): number => {
  const contextWindow = entry["contextWindow"];
  if (typeof contextWindow !== "number" || !Number.isInteger(contextWindow) || contextWindow <= 0) {
    throw new Error(`${path}: model "${label}/${model}" has no contextWindow`);
  }
  return contextWindow;
};

/**
 * Resolve the provider from pi's settings and models files. Process env and
 * runtime/env values override the defaults; model facts always come from
 * models.json so no context window is copied into a run file.
 */
export const resolveProvider = ({
  processEnv,
  fileValues,
  readFile,
  agentDir = agentDirPath(processEnv),
}: ProviderResolveOptions): ResolvedProvider => {
  const settingsPath = join(agentDir, "settings.json");
  const modelsPath = join(agentDir, "models.json");
  const labelOverride = resolveValue(processEnv, fileValues, "PI_TO_GO_E2E_PROVIDER_LABEL");
  const modelOverride = resolveValue(processEnv, fileValues, "PI_TO_GO_E2E_PROVIDER_MODEL");
  const baseUrlOverride = resolveValue(processEnv, fileValues, "PI_TO_GO_E2E_PROVIDER_BASE_URL");
  const settings =
    labelOverride !== null && modelOverride !== null ? {} : readJsonObject(settingsPath, readFile);
  const rawLabel = labelOverride ?? settings["defaultProvider"];
  if (typeof rawLabel !== "string" || rawLabel.trim() === "") {
    throw new Error(`${settingsPath}: missing defaultProvider`);
  }
  const label = rawLabel.trim();
  const rawModel = modelOverride ?? settings["defaultModel"];
  if (typeof rawModel !== "string" || rawModel.trim() === "") {
    throw new Error(`${settingsPath}: missing defaultModel`);
  }
  const model = rawModel.trim();
  const models = readJsonObject(modelsPath, readFile);
  const providers = recordOf(models["providers"]);
  const provider = providers === null ? null : recordOf(providers[label]);
  const baseUrl = baseUrlOverride ?? readBaseUrl(provider, label, modelsPath);
  const listed = provider === null ? null : provider["models"];
  const entries = Array.isArray(listed) ? listed : [];
  const entry = recordOf(entries.find((candidate) => recordOf(candidate)?.["id"] === model));
  if (entry === null) {
    throw new Error(`${modelsPath}: provider "${label}" has no model "${model}"`);
  }
  return {
    label,
    model,
    baseUrl,
    contextWindow: readContextWindow(entry, label, model, modelsPath),
    reasoning: entry["reasoning"] === true,
  };
};
