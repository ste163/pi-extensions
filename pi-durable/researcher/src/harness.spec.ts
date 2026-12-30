import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { Harness, Storage } from "@earendil-works/pi-durable";
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { join } from "node:path";
import type { ResearcherConfig } from "./config.ts";
import type { ResolvedModel } from "./model-source.ts";
import {
  buildRegistry,
  compactionSettings,
  durableDirPath,
  harnessSettings,
  modelDefinition,
  modelProvider,
  openHarness,
  pidFilePath,
  reportsDirPath,
  researchDbPath,
  type HarnessOpener,
} from "./harness.ts";
import type { WebApi } from "./web.ts";

/** Values are deliberately unlike any real machine's, so threading is visible. */
const CONFIG: ResearcherConfig = {
  model: "box/worker-1",
  ollamaBaseUrl: "http://ollama.test:11434",
  reserveTokens: 13107,
  keepRecentTokens: 5000,
  backgroundTokens: 16384,
  maxResults: 7,
  pumpMs: 2500,
};

/** The resolved model facts model-source.ts would hand over. */
const MODEL: ResolvedModel = {
  provider: "box",
  modelId: "worker-1",
  baseUrl: "http://box.test:8080/v1",
  contextWindow: 65536,
  maxTokens: 4096,
  reasoning: true,
  apiKey: "box-secret",
};

const fakeWeb: WebApi = {
  search: async () => [],
  fetchPage: async () => ({ title: "", content: "" }),
};

const fakeStorage = {} as unknown as Storage;

test("modelDefinition carries the resolved model catalog fields", () => {
  const model = modelDefinition(MODEL);
  assert.equal(model.id, "worker-1");
  assert.equal(model.provider, "box");
  assert.equal(model.api, "openai-completions");
  assert.equal(model.baseUrl, "http://box.test:8080/v1");
  assert.equal(model.reasoning, true);
  assert.equal(model.contextWindow, 65536);
  assert.equal(model.maxTokens, 4096);
  assert.deepEqual(model.input, ["text"]);
  assert.equal(model.cost.input, 0);
});

test("modelDefinition honors a custom baseUrl and a non-reasoning model", () => {
  assert.equal(modelDefinition(MODEL, "http://other:1/v1").baseUrl, "http://other:1/v1");
  assert.equal(modelDefinition({ ...MODEL, reasoning: false }).reasoning, false);
});

test("modelProvider exposes the resolved worker model", () => {
  const provider = modelProvider(MODEL);
  assert.equal(provider.id, "box");
  assert.equal(provider.baseUrl, "http://box.test:8080/v1");
  const models = provider.getModels();
  assert.equal(models.length, 1);
  assert.equal(models[0]?.id, "worker-1");
});

test("modelProvider resolves the configured provider API key", async () => {
  // Regression: auth resolved to a hardcoded dummy key and every worker run
  // died with 401 authentication_error.
  const provider = modelProvider(MODEL);
  const resolve = provider.auth?.apiKey?.resolve;
  assert.ok(resolve !== undefined);
  const result = await resolve({
    ctx: { env: async () => undefined, fileExists: async () => false },
    signal: new AbortController().signal,
  });
  assert.equal(result?.auth.apiKey, "box-secret");
  assert.equal(result?.source, "box");
});

test("compactionSettings mirrors pi's reserve with background start from config", () => {
  const settings = compactionSettings(CONFIG, MODEL);
  assert.equal(settings.enabled, true);
  assert.equal(settings.reserveTokens, 13107);
  assert.equal(settings.keepRecentTokens, 5000);
  assert.equal(settings.backgroundTokens, 16384);
  const override = settings.modelOverrides?.["box/worker-1"];
  assert.deepEqual(override, { reserveTokens: 13107, backgroundTokens: 16384 });
});

test("harnessSettings wraps the compaction policy", () => {
  assert.deepEqual(harnessSettings(CONFIG, MODEL).compaction, compactionSettings(CONFIG, MODEL));
});

test("buildRegistry installs the research extension", () => {
  const registry = buildRegistry(fakeWeb);
  assert.ok(registry !== undefined);
});

test("path helpers resolve under the durable dir", () => {
  assert.equal(durableDirPath("/home/x"), join("/home/x", ".pi", "agent", "durable"));
  assert.equal(researchDbPath("/home/x"), join(durableDirPath("/home/x"), "research.sqlite"));
  assert.equal(reportsDirPath("/home/x"), join(durableDirPath("/home/x"), "reports"));
  assert.equal(pidFilePath("/home/x"), join(durableDirPath("/home/x"), "research.pid"));
});

test("openHarness builds models, registry, and settings and delegates to the opener", async () => {
  let opened:
    | {
        storage: Storage;
        options: { models: unknown; registry: unknown; settings: unknown };
        context: Context;
      }
    | undefined;
  const opener: HarnessOpener = async (storage, options, context) => {
    opened = { storage, options, context };
    return { marker: "harness" } as unknown as Harness;
  };
  const harness = await openHarness({
    storage: fakeStorage,
    web: fakeWeb,
    config: CONFIG,
    model: MODEL,
    opener,
  });

  assert.deepEqual(harness, { marker: "harness" } as unknown as Harness);
  assert.ok(opened !== undefined);
  assert.equal(opened.storage, fakeStorage);
  assert.equal(opened.context, BACKGROUND_CONTEXT);
  assert.deepEqual(opened.options.settings, harnessSettings(CONFIG, MODEL));
  assert.ok(opened.options.models !== undefined);
  assert.ok(opened.options.registry !== undefined);
});
