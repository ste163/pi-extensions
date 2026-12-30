import { strict as assert } from "node:assert";
import { test } from "node:test";
import { join } from "node:path";
import { ConfigError, type ConfigFs } from "./config.ts";
import { agentDirPath, resolveModel } from "./model-source.ts";

const AGENT_DIR = "/home/x/.pi/agent";
const SETTINGS_PATH = join(AGENT_DIR, "settings.json");
const MODELS_PATH = join(AGENT_DIR, "models.json");

const ENV: Record<string, string | undefined> = { BOX_KEY: "box-secret" };

const SETTINGS = {
  defaultProvider: "box",
  defaultModel: "worker-1",
};

const MODELS = {
  providers: {
    box: {
      baseUrl: "http://box.test:8080/v1",
      apiKey: "$BOX_KEY",
      models: [
        {
          id: "worker-1",
          contextWindow: 65536,
          maxTokens: 4096,
          reasoning: true,
        },
        { id: "worker-2", contextWindow: 131072 },
      ],
    },
  },
};

const fakeFs = (files: Record<string, string>): ConfigFs => ({
  readFileSync: (path: string) => {
    const text = files[path];
    if (text === undefined) throw new Error(`ENOENT: no such file or directory, open '${path}'`);
    return text;
  },
});

const fsWith = (settings: unknown, models: unknown): ConfigFs =>
  fakeFs({
    [SETTINGS_PATH]: JSON.stringify(settings),
    [MODELS_PATH]: JSON.stringify(models),
  });

const resolve = (
  request: string,
  settings: unknown = SETTINGS,
  models: unknown = MODELS,
  env: Record<string, string | undefined> = ENV,
) => resolveModel(request, AGENT_DIR, fsWith(settings, models), env);

// ---------------------------------------------------------------------------
// Failures

test("a missing settings file fails loudly naming the file", () => {
  assert.throws(
    () =>
      resolveModel(
        "default",
        AGENT_DIR,
        fakeFs({ [MODELS_PATH]: JSON.stringify(MODELS) }),
        ENV,
      ),
    (error: unknown) =>
      error instanceof ConfigError &&
      error.path === SETTINGS_PATH &&
      /cannot read/.test(error.message),
  );
});

test("a missing models file fails loudly naming the file", () => {
  assert.throws(
    () =>
      resolveModel(
        "default",
        AGENT_DIR,
        fakeFs({ [SETTINGS_PATH]: JSON.stringify(SETTINGS) }),
        ENV,
      ),
    (error: unknown) =>
      error instanceof ConfigError &&
      error.path === MODELS_PATH &&
      /cannot read/.test(error.message),
  );
});

test("a settings file that is not JSON fails loudly naming the file", () => {
  assert.throws(
    () =>
      resolveModel(
        "default",
        AGENT_DIR,
        fakeFs({ [SETTINGS_PATH]: "{", [MODELS_PATH]: JSON.stringify(MODELS) }),
        ENV,
      ),
    (error: unknown) =>
      error instanceof ConfigError &&
      error.path === SETTINGS_PATH &&
      /is not valid JSON/.test(error.message),
  );
});

test("default requires pi's defaultProvider and defaultModel", () => {
  assert.throws(
    () => resolve("default", { defaultModel: "worker-1" }),
    (error: unknown) => error instanceof ConfigError && error.key === "defaultProvider",
  );
  assert.throws(
    () => resolve("default", { defaultProvider: "box" }),
    (error: unknown) => error instanceof ConfigError && error.key === "defaultModel",
  );
});

test("MODEL must be default or provider/model", () => {
  for (const bad of ["worker-1", "/worker-1", "box/", "box/   "]) {
    assert.throws(
      () => resolve(bad),
      (error: unknown) => error instanceof ConfigError && error.key === "MODEL",
      bad,
    );
  }
});

test("an unknown provider fails loudly naming the models file", () => {
  assert.throws(
    () => resolve("ghost/model"),
    (error: unknown) =>
      error instanceof ConfigError &&
      error.path === MODELS_PATH &&
      /has no provider "ghost"/.test(error.message),
  );
});

test("an unknown model fails loudly naming the models file", () => {
  assert.throws(
    () => resolve("box/ghost"),
    (error: unknown) =>
      error instanceof ConfigError &&
      error.path === MODELS_PATH &&
      /has no model "ghost"/.test(error.message),
  );
});

test("a provider without baseUrl fails loudly naming the models file", () => {
  const models = {
    providers: { box: { apiKey: "$BOX_KEY", models: [{ id: "worker-1", contextWindow: 4096 }] } },
  };
  assert.throws(
    () => resolve("box/worker-1", SETTINGS, models),
    (error: unknown) =>
      error instanceof ConfigError &&
      error.path === MODELS_PATH &&
      /has no baseUrl/.test(error.message),
  );
});

test("a model without contextWindow fails loudly naming the models file", () => {
  const models = {
    providers: {
      box: { baseUrl: "http://box.test:8080/v1", apiKey: "$BOX_KEY", models: [{ id: "worker-1" }] },
    },
  };
  assert.throws(
    () => resolve("box/worker-1", SETTINGS, models),
    (error: unknown) =>
      error instanceof ConfigError &&
      error.path === MODELS_PATH &&
      /contextWindow must be a positive integer/.test(error.message),
  );
});

test("a provider without apiKey fails early naming the provider", () => {
  const models = {
    providers: {
      box: {
        baseUrl: "http://box.test:8080/v1",
        models: [{ id: "worker-1", contextWindow: 4096 }],
      },
    },
  };
  assert.throws(
    () => resolve("box/worker-1", SETTINGS, models),
    (error: unknown) =>
      error instanceof ConfigError &&
      error.path === MODELS_PATH &&
      /provider "box" has no apiKey/.test(error.message),
  );
});

test("a $NAME apiKey whose env var is unset fails early naming the variable", () => {
  assert.throws(
    () => resolve("box/worker-1", SETTINGS, MODELS, {}),
    (error: unknown) =>
      error instanceof ConfigError &&
      /provider "box" apiKey needs \$BOX_KEY, which is not set in the environment/.test(
        error.message,
      ),
  );
});

test("a command-form apiKey is rejected", () => {
  const models = {
    providers: {
      box: {
        baseUrl: "http://box.test:8080/v1",
        apiKey: "!op read key",
        models: [{ id: "worker-1", contextWindow: 4096 }],
      },
    },
  };
  assert.throws(
    () => resolve("box/worker-1", SETTINGS, models),
    (error: unknown) =>
      error instanceof ConfigError && /apiKey command form is not supported/.test(error.message),
  );
});

test("a malformed $ apiKey is rejected", () => {
  const models = {
    providers: {
      box: {
        baseUrl: "http://box.test:8080/v1",
        apiKey: "$1BAD",
        models: [{ id: "worker-1", contextWindow: 4096 }],
      },
    },
  };
  assert.throws(
    () => resolve("box/worker-1", SETTINGS, models),
    (error: unknown) => error instanceof ConfigError && /is not \$NAME/.test(error.message),
  );
});

// ---------------------------------------------------------------------------
// Resolution

test("default inherits the model and facts from pi's files", () => {
  assert.deepEqual(resolve("default"), {
    provider: "box",
    modelId: "worker-1",
    baseUrl: "http://box.test:8080/v1",
    contextWindow: 65536,
    maxTokens: 4096,
    reasoning: true,
    apiKey: "box-secret",
  });
});

test("an explicit provider/model skips the settings defaults", () => {
  const resolved = resolve("box/worker-2", {});
  assert.equal(resolved.modelId, "worker-2");
  assert.equal(resolved.contextWindow, 131072);
  assert.equal(resolved.maxTokens, 16384);
  assert.equal(resolved.reasoning, false);
  assert.equal(resolved.apiKey, "box-secret");
});

test("a literal apiKey is handed back as written", () => {
  const models = {
    providers: {
      box: {
        baseUrl: "http://box.test:8080/v1",
        apiKey: "literal-key",
        models: [{ id: "worker-1", contextWindow: 4096 }],
      },
    },
  };
  assert.equal(resolve("box/worker-1", SETTINGS, models).apiKey, "literal-key");
});

test("a model baseUrl overrides the provider baseUrl", () => {
  const models = {
    providers: {
      box: {
        baseUrl: "http://box.test:8080/v1",
        apiKey: "$BOX_KEY",
        models: [{ id: "worker-1", baseUrl: "http://other:1/v1", contextWindow: 4096 }],
      },
    },
  };
  assert.equal(resolve("box/worker-1", SETTINGS, models).baseUrl, "http://other:1/v1");
});

test("agentDirPath honors PI_CODING_AGENT_DIR and defaults under home", () => {
  assert.equal(agentDirPath("/home/x", { PI_CODING_AGENT_DIR: "/cfg" }), "/cfg");
  assert.equal(agentDirPath("/home/x", {}), join("/home/x", ".pi", "agent"));
});
