import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ConfigError,
  loadConfig,
  readConfig,
  SETTINGS_KEY,
  settingsFilePath,
  type ConfigFs,
  type ModelSourcePaths,
} from "./config.ts";

/** A complete, valid namespace. Values are not the ones this machine uses. */
const NAMESPACE = {
  model: "other/model",
  outputCap: 1234,
  timeoutMs: 300000,
  probeHost: "other-box.local",
  probePort: 1234,
  probeTimeoutMs: 250,
};

const REQUIRED_KEYS = ["model", "outputCap", "timeoutMs", "probeTimeoutMs"];

/** The namespace without the optional probe fields. */
const WITHOUT_PROBE = {
  model: "other/model",
  outputCap: 1234,
  timeoutMs: 300000,
  probeTimeoutMs: 250,
};

const PATHS: ModelSourcePaths = { settings: "/cfg/settings.json", models: "/cfg/models.json" };

/** models.json carrying the facts for the fixtures' providers. */
const MODELS = {
  providers: {
    other: { baseUrl: "http://other-box.local:4321/v1" },
    "default-provider": { baseUrl: "https://default-box.invalid/v1" },
  },
};

const DEFAULTS = { defaultProvider: "default-provider", defaultModel: "worker-1" };

/** An effective settings object carrying the subagent namespace. */
const settingsWith = (value: unknown, extra: Record<string, unknown> = {}) => ({
  [SETTINGS_KEY]: value,
  ...extra,
});

const read = (namespace: unknown, extra: Record<string, unknown> = {}) =>
  readConfig(settingsWith(namespace, extra), MODELS, PATHS);

const isConfigError = (key: string) => (error: unknown) =>
  error instanceof ConfigError && error.key === key;

// ---------------------------------------------------------------------------
// Failures and boundaries

test("no settings object is an error, not a set of defaults", () => {
  for (const bad of [undefined, null, "text", 42]) {
    assert.throws(
      () => readConfig(bad, MODELS, PATHS),
      (error: unknown) => error instanceof ConfigError && error.key === SETTINGS_KEY,
      `${JSON.stringify(bad)} must be rejected`,
    );
  }
});

test("an absent namespace is an error, not a set of defaults", () => {
  assert.throws(
    () => readConfig({ defaultModel: "x" }, MODELS, PATHS),
    (error: unknown) => error instanceof ConfigError && error.key === SETTINGS_KEY,
  );
});

test("every required key is required", () => {
  for (const key of REQUIRED_KEYS) {
    const partial: Record<string, unknown> = { ...NAMESPACE };
    delete partial[key];
    assert.throws(() => read(partial), isConfigError(key), `${key} must be required`);
  }
});

test("the namespace must be an object", () => {
  for (const bad of ["text", 42, true, [] as unknown]) {
    assert.throws(
      () => read(bad),
      (error: unknown) => error instanceof ConfigError && error.key === SETTINGS_KEY,
      `${JSON.stringify(bad)} must be rejected`,
    );
  }
});

test("an unknown setting fails loudly instead of being ignored", () => {
  assert.throws(() => read({ ...NAMESPACE, probePost: 8080 }), isConfigError("probePost"));
});

test("the model must be a non-empty string", () => {
  assert.throws(() => read({ ...NAMESPACE, model: "" }), isConfigError("model"));
  assert.throws(() => read({ ...NAMESPACE, model: "   " }), isConfigError("model"));
  assert.throws(() => read({ ...NAMESPACE, model: 7 }), isConfigError("model"));
  assert.equal(read({ ...NAMESPACE, model: " other/model " }).model, "other/model");
});

test("the model must be default or provider/model", () => {
  for (const bad of ["other", "/model", "other/", "other/   "]) {
    assert.throws(() => read({ ...NAMESPACE, model: bad }), isConfigError("model"), bad);
  }
});

test("model: default requires pi's defaultProvider and defaultModel", () => {
  assert.throws(
    () => read({ ...NAMESPACE, model: "default" }, { defaultModel: "worker-1" }),
    isConfigError("defaultProvider"),
  );
  assert.throws(
    () => read({ ...NAMESPACE, model: "default" }, { defaultProvider: "default-provider" }),
    isConfigError("defaultModel"),
  );
});

test("a provider missing from models.json fails loudly naming the file", () => {
  assert.throws(
    () => read({ ...NAMESPACE, model: "ghost/model" }),
    (error: unknown) =>
      error instanceof ConfigError &&
      error.path === PATHS.models &&
      /has no baseUrl for provider "ghost"/.test(error.message),
  );
});

test("a provider baseUrl that is not http(s) fails loudly naming the file", () => {
  const models = { providers: { other: { baseUrl: "not a url" } } };
  assert.throws(
    () => readConfig(settingsWith(NAMESPACE), models, PATHS),
    (error: unknown) =>
      error instanceof ConfigError &&
      error.path === PATHS.models &&
      /is not an http or https URL/.test(error.message),
  );
});

test("integer settings reject floats, strings, and out-of-range values", () => {
  const cases: [string, unknown][] = [
    ["outputCap", 0],
    ["outputCap", -5],
    ["outputCap", 1.5],
    ["outputCap", "1234"],
    ["probePort", 0],
    ["probePort", 65536],
    ["probeTimeoutMs", 0],
  ];
  for (const [key, value] of cases) {
    assert.throws(
      () => read({ ...NAMESPACE, [key]: value }),
      isConfigError(key),
      `${key}=${String(value)} must be rejected`,
    );
  }
  assert.equal(read({ ...NAMESPACE, probePort: 65535 }).probePort, 65535);
});

test("a zero deadline stays legal because it disables the timeout", () => {
  assert.equal(read({ ...NAMESPACE, timeoutMs: 0 }).timeoutMs, 0);
  assert.throws(() => read({ ...NAMESPACE, timeoutMs: -1 }), isConfigError("timeoutMs"));
});

test("an empty probe host stays legal because it disables the probe", () => {
  assert.equal(read({ ...NAMESPACE, probeHost: "" }).probeHost, "");
  assert.throws(() => read({ ...NAMESPACE, probeHost: 8080 }), isConfigError("probeHost"));
});

test("ConfigError names the key it was given, and carries no path for settings", () => {
  const withKey = new ConfigError("boom", "probePort");
  assert.equal(withKey.name, "ConfigError");
  assert.equal(withKey.key, "probePort");
  assert.equal(withKey.path, undefined);
  assert.equal(new ConfigError("boom").key, undefined);
});

// ---------------------------------------------------------------------------
// Resolution

test("a fully specified namespace is read field by field", () => {
  assert.deepEqual(read(NAMESPACE), NAMESPACE);
});

test("model: default inherits pi's default model and derives the probe target", () => {
  const config = read({ ...WITHOUT_PROBE, model: "default" }, DEFAULTS);
  assert.equal(config.model, "default-provider/worker-1");
  assert.equal(config.probeHost, "default-box.invalid");
  assert.equal(config.probePort, 443);
});

test("an explicit provider/model derives the probe target from its baseUrl", () => {
  const config = read(WITHOUT_PROBE);
  assert.equal(config.model, "other/model");
  assert.equal(config.probeHost, "other-box.local");
  assert.equal(config.probePort, 4321);
});

test("explicit probe values win over the derived target", () => {
  const config = read({ ...NAMESPACE, probeHost: "probe.test", probePort: 9000 });
  assert.equal(config.probeHost, "probe.test");
  assert.equal(config.probePort, 9000);
});

// ---------------------------------------------------------------------------
// Loading

const fakeFs = (files: Record<string, string>): ConfigFs => ({
  readFileSync: (path: string) => {
    const text = files[path];
    if (text === undefined) throw new Error(`ENOENT: no such file or directory, open '${path}'`);
    return text;
  },
});

test("settingsFilePath honors PI_CODING_AGENT_DIR and defaults to the agent dir", () => {
  assert.equal(settingsFilePath({ PI_CODING_AGENT_DIR: "/cfg" }), "/cfg/settings.json");
  assert.ok(settingsFilePath({}).endsWith("/.pi/agent/settings.json"));
});

test("loadConfig reads the namespace and models out of the agent dir", () => {
  const path = "/cfg/settings.json";
  const files = {
    [path]: JSON.stringify({ theme: "x", [SETTINGS_KEY]: NAMESPACE }),
    "/cfg/models.json": JSON.stringify(MODELS),
  };
  assert.deepEqual(loadConfig(path, fakeFs(files)), NAMESPACE);
});

test("loadConfig names the file when it cannot be read", () => {
  assert.throws(() => loadConfig("/nope/settings.json", fakeFs({})), /cannot read \/nope/);
  assert.throws(
    () =>
      loadConfig(
        "/cfg/settings.json",
        fakeFs({ "/cfg/settings.json": JSON.stringify({ [SETTINGS_KEY]: NAMESPACE }) }),
      ),
    /cannot read \/cfg\/models\.json/,
  );
});

test("loadConfig refuses a settings or models file that is not a JSON object", () => {
  assert.throws(
    () =>
      loadConfig(
        "/cfg/settings.json",
        fakeFs({ "/cfg/settings.json": "{", "/cfg/models.json": "{}" }),
      ),
    /is not valid JSON/,
  );
  assert.throws(
    () =>
      loadConfig(
        "/cfg/settings.json",
        fakeFs({
          "/cfg/settings.json": JSON.stringify({ [SETTINGS_KEY]: NAMESPACE }),
          "/cfg/models.json": "[]",
        }),
      ),
    /must contain a JSON object/,
  );
});
