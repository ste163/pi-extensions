import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { resolveProvider } from "./agent-models.ts";

const AGENT_DIR = "/cfg";
const SETTINGS_PATH = join(AGENT_DIR, "settings.json");
const MODELS_PATH = join(AGENT_DIR, "models.json");

const SETTINGS = { defaultProvider: "box", defaultModel: "worker-1" };

const MODELS = {
  providers: {
    box: {
      baseUrl: "http://box.test:8080/v1",
      models: [
        { id: "worker-1", contextWindow: 65536, reasoning: true },
        { id: "worker-2", contextWindow: 131072 },
      ],
    },
    other: {
      baseUrl: "http://other.test:8080/v1",
      models: [{ id: "worker-2", contextWindow: 32768, reasoning: true }],
    },
  },
};

const readFiles =
  (entries: Record<string, string>) =>
  (path: string): string => {
    const text = entries[path];
    if (text === undefined) throw new Error(`ENOENT: no such file or directory, open '${path}'`);
    return text;
  };

const readConfig = (settings: unknown, models: unknown) =>
  readFiles({
    [SETTINGS_PATH]: JSON.stringify(settings),
    [MODELS_PATH]: JSON.stringify(models),
  });

const resolve = (
  files: (path: string) => string,
  overrides: { env?: Record<string, string>; file?: Record<string, string> } = {},
) =>
  resolveProvider({
    processEnv: { PI_CODING_AGENT_DIR: AGENT_DIR, ...overrides.env },
    fileValues: new Map(Object.entries(overrides.file ?? {})),
    readFile: files,
  });

// ---------------------------------------------------------------------------
// Failures

test("a missing settings file fails loudly naming the file", () => {
  const files = readFiles({ [MODELS_PATH]: JSON.stringify(MODELS) });
  assert.throws(
    () => resolve(files),
    (error: unknown) =>
      error instanceof Error && error.message.includes(`${SETTINGS_PATH}: cannot read`),
  );
});

test("a missing models file fails loudly naming the file", () => {
  const files = readFiles({ [SETTINGS_PATH]: JSON.stringify(SETTINGS) });
  assert.throws(
    () => resolve(files),
    (error: unknown) =>
      error instanceof Error && error.message.includes(`${MODELS_PATH}: cannot read`),
  );
});

test("a settings file that is not JSON fails loudly naming the file", () => {
  const files = readFiles({ [SETTINGS_PATH]: "{", [MODELS_PATH]: JSON.stringify(MODELS) });
  assert.throws(
    () => resolve(files),
    (error: unknown) =>
      error instanceof Error && error.message.includes(`${SETTINGS_PATH}: is not valid JSON`),
  );
});

test("missing defaultProvider or defaultModel fails loudly naming the field", () => {
  assert.throws(
    () => resolve(readConfig({ defaultModel: "worker-1" }, MODELS)),
    /missing defaultProvider/,
  );
  assert.throws(
    () => resolve(readConfig({ defaultProvider: "box" }, MODELS)),
    /missing defaultModel/,
  );
});

test("a provider missing from models.json fails loudly naming the file", () => {
  assert.throws(
    () => resolve(readConfig(SETTINGS, MODELS), { env: { PI_TO_GO_E2E_PROVIDER_LABEL: "ghost" } }),
    /missing baseUrl for provider "ghost"/,
  );
});

test("a model missing from the provider fails loudly naming the file", () => {
  assert.throws(
    () => resolve(readConfig(SETTINGS, MODELS), { env: { PI_TO_GO_E2E_PROVIDER_MODEL: "ghost" } }),
    /provider "box" has no model "ghost"/,
  );
});

test("a model without contextWindow fails loudly naming the file", () => {
  const models = {
    providers: { box: { baseUrl: "http://box.test:8080/v1", models: [{ id: "worker-1" }] } },
  };
  assert.throws(() => resolve(readConfig(SETTINGS, models)), /has no contextWindow/);
});

// ---------------------------------------------------------------------------
// Resolution

test("the default provider, model, and facts come from pi's files", () => {
  assert.deepEqual(resolve(readConfig(SETTINGS, MODELS)), {
    label: "box",
    model: "worker-1",
    baseUrl: "http://box.test:8080/v1",
    contextWindow: 65536,
    reasoning: true,
  });
});

test("process env overrides win and facts still come from models.json", () => {
  assert.deepEqual(
    resolve(readConfig(SETTINGS, MODELS), {
      env: {
        PI_TO_GO_E2E_PROVIDER_LABEL: "other",
        PI_TO_GO_E2E_PROVIDER_MODEL: "worker-2",
        PI_TO_GO_E2E_PROVIDER_BASE_URL: "http://bench.test:9000/v1",
      },
    }),
    {
      label: "other",
      model: "worker-2",
      baseUrl: "http://bench.test:9000/v1",
      contextWindow: 32768,
      reasoning: true,
    },
  );
});

test("runtime/env file values override the defaults too", () => {
  const resolved = resolve(readConfig(SETTINGS, MODELS), {
    file: { PI_TO_GO_E2E_PROVIDER_MODEL: "worker-2" },
  });
  assert.equal(resolved.label, "box");
  assert.equal(resolved.model, "worker-2");
  assert.equal(resolved.contextWindow, 131072);
  assert.equal(resolved.reasoning, false);
});
