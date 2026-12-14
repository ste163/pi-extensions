/**
 * Config resolution: the required `pi-to-go` namespace in pi's settings, the
 * derived `~/.pi-to-go` state paths, and no defaults for port, bind or advertise.
 *
 * The settings read is injected, so nothing here touches disk: a spec supplies the
 * bytes it wants and asserts the refusal or the resolved values.
 */

import { strict as assert } from "node:assert";
import { test } from "node:test";

import {
  ConfigError,
  ENVIRONMENT_KEYS,
  MIN_NODE_MAJOR,
  NODE_COMMAND,
  STATUS_KEY,
  TUNING,
  TYPE_STRIP_FLAG,
  TYPE_STRIP_FLAG_NODE_MAJOR,
  bridgeActive,
  buildHubArgv,
  hubEntryPath,
  isLoopback,
  isNodeExecPath,
  loadConfig,
  needsTypeStripFlag,
  selectHubInterpreter,
  type HubInterpreter,
  type PiToGoConfig,
  type RunMode,
} from "./config.ts";

const AGENT_DIR = "/home/sam/.pi/agent";
const HOME = "/home/sam";
const SETTINGS_PATH = `${AGENT_DIR}/settings.json`;

/** The three required values, spelled the way pi's settings spell them. */
const SETTINGS = {
  "pi-to-go": { port: 4599, bind: "192.0.2.10", advertise: "192.0.2.10" },
};

/** A reader that answers with the given text, for the settings path only. */
const reader =
  (text: string) =>
  (path: string): string => {
    if (path !== SETTINGS_PATH) throw new Error(`ENOENT: no such file, open '${path}'`);
    return text;
  };

/** Resolve one settings text against the fixed agent and home directories. */
const load = (text: string): PiToGoConfig => loadConfig(reader(text), AGENT_DIR, HOME);

test("STATUS_KEY is the footer slot name", () => {
  assert.equal(STATUS_KEY, "pi-to-go");
});

test("the required keys are port, bind and advertise", () => {
  assert.deepEqual([...ENVIRONMENT_KEYS], ["port", "bind", "advertise"]);
});

test("a complete namespace resolves to its three values, the state paths and tuning", () => {
  const config: PiToGoConfig = load(JSON.stringify(SETTINGS));
  assert.equal(config.port, 4599);
  assert.equal(config.bindHost, "192.0.2.10");
  assert.equal(config.advertiseHost, "192.0.2.10");
  assert.equal(config.socketPath, `${HOME}/.pi-to-go/hub.sock`);
  assert.equal(config.logPath, `${HOME}/.pi-to-go/hub.log`);
  for (const [key, value] of Object.entries(TUNING)) {
    assert.equal(config[key as keyof PiToGoConfig], value, key);
  }
});

test("a missing settings file is a refusal naming the path", () => {
  assert.throws(
    () =>
      loadConfig(
        () => {
          throw new Error("ENOENT: no such file or directory");
        },
        AGENT_DIR,
        HOME,
      ),
    (error: unknown) =>
      error instanceof ConfigError && error.message.includes(`no settings at ${SETTINGS_PATH}`),
  );
});

test("an empty settings file is a refusal, not an empty config", () => {
  assert.throws(() => load(""), /is not valid JSON/);
});

test("an unparsable settings file is a refusal naming the path", () => {
  assert.throws(() => load("{"), /is not valid JSON/);
  assert.throws(
    () => load("{"),
    (error: unknown) => error instanceof Error && error.message.includes(SETTINGS_PATH),
  );
});

test("a non-object settings file is a refusal", () => {
  assert.throws(() => load("[]"), /is not a JSON object/);
});

test("a missing namespace is a refusal naming the namespace", () => {
  assert.throws(() => load("{}"), /has no "pi-to-go" object/);
});

test("a namespace that is not an object is a refusal", () => {
  assert.throws(() => load('{"pi-to-go":[]}'), /has no "pi-to-go" object/);
});

test("every missing key is named with its namespace", () => {
  const namespace = SETTINGS["pi-to-go"];
  for (const key of ENVIRONMENT_KEYS) {
    const partial: Record<string, unknown> = { ...namespace };
    delete partial[key];
    assert.throws(
      () => load(JSON.stringify({ "pi-to-go": partial })),
      (error: unknown) =>
        error instanceof Error && error.message.includes(`is missing "pi-to-go.${key}"`),
      key,
    );
  }
});

test("an unknown key is refused, so a typo cannot be silently ignored", () => {
  const extra = { ...SETTINGS, "pi-to-go": { ...SETTINGS["pi-to-go"], prot: 4599 } };
  assert.throws(() => load(JSON.stringify(extra)), /unknown key "pi-to-go\.prot"/);
});

test("port must be an integer in range", () => {
  for (const port of [0, -1, 65536, 1.5, "4599", null]) {
    const settings = { ...SETTINGS, "pi-to-go": { ...SETTINGS["pi-to-go"], port } };
    assert.throws(() => load(JSON.stringify(settings)), /port /);
  }
});

test("bind and advertise must be non-empty strings", () => {
  const pairs: [string, unknown][] = [
    ["bind", ""],
    ["bind", 7],
    ["advertise", "   "],
    ["advertise", null],
  ];
  for (const [key, value] of pairs) {
    const settings = { ...SETTINGS, "pi-to-go": { ...SETTINGS["pi-to-go"], [key]: value } };
    assert.throws(
      () => load(JSON.stringify(settings)),
      (error: unknown) => error instanceof Error && error.message.includes(`has ${key} `),
      key,
    );
  }
});

test("bind and advertise are taken verbatim: no interface scan and no hostname rule", () => {
  const settings = {
    ...SETTINGS,
    "pi-to-go": { ...SETTINGS["pi-to-go"], bind: "203.0.113.9", advertise: "Box-1.Example" },
  };
  const config = load(JSON.stringify(settings));
  assert.equal(config.bindHost, "203.0.113.9");
  assert.equal(config.advertiseHost, "Box-1.Example");
});

test("socket and log follow the home directory, never the agent directory", () => {
  const text = JSON.stringify(SETTINGS);
  const other = loadConfig(() => text, "/elsewhere/agent", HOME);
  const config = load(text);
  assert.equal(other.socketPath, config.socketPath);
  assert.equal(other.logPath, config.logPath);
  assert.equal(config.socketPath, `${HOME}/.pi-to-go/hub.sock`);
});

test("isLoopback accepts 127.0.0.1 and ::1 only", () => {
  const loopbacks = ["127.0.0.1", "::1"];
  for (const address of loopbacks) {
    assert.equal(isLoopback(address), true, address);
  }
  const others = ["192.0.2.5", "10.0.0.9", "fe80::1", "127.0.0.2", "::ffff:127.0.0.1"];
  for (const address of others) {
    assert.equal(isLoopback(address), false, address);
  }
});

test("interpreter selection keeps process.execPath when it is node", () => {
  const interp = selectHubInterpreter("/usr/local/bin/node", 24);
  assert.equal(interp.command, "/usr/local/bin/node");
  assert.equal(interp.major, 24);
  assert.equal(isNodeExecPath("/usr/local/bin/node"), true);
  assert.equal(isNodeExecPath("node"), true);
});

test("interpreter selection falls back to node from PATH for a compiled pi", () => {
  const interp = selectHubInterpreter("/opt/pi/bin/pi", 24);
  assert.equal(interp.command, NODE_COMMAND);
  assert.equal(isNodeExecPath("/opt/pi/bin/pi"), false);
  assert.equal(isNodeExecPath("/opt/pi/bin/bun"), false);
});

test("the type-stripping flag appears only on majors that need it", () => {
  assert.equal(needsTypeStripFlag(22), true);
  assert.equal(needsTypeStripFlag(23), true);
  assert.equal(needsTypeStripFlag(TYPE_STRIP_FLAG_NODE_MAJOR), false);
  assert.equal(needsTypeStripFlag(25), false);
});

test("buildHubArgv puts the flag between interpreter and entry path", () => {
  const node24: HubInterpreter = { command: "/usr/local/bin/node", major: 24 };
  const node22: HubInterpreter = { command: "/usr/local/bin/node", major: 22 };
  const pathNode: HubInterpreter = { command: NODE_COMMAND, major: 22 };
  assert.deepEqual(buildHubArgv(node24, "/ext/api-hub/index.ts"), [
    "/usr/local/bin/node",
    "/ext/api-hub/index.ts",
  ]);
  assert.deepEqual(buildHubArgv(node22, "/ext/api-hub/index.ts"), [
    "/usr/local/bin/node",
    TYPE_STRIP_FLAG,
    "/ext/api-hub/index.ts",
  ]);
  assert.deepEqual(buildHubArgv(pathNode, "/ext/api-hub/index.ts"), [
    "node",
    TYPE_STRIP_FLAG,
    "/ext/api-hub/index.ts",
  ]);
});

test("buildHubArgv asserts the major version before any spawn", () => {
  assert.equal(MIN_NODE_MAJOR, 22);
  assert.throws(
    () => buildHubArgv({ command: NODE_COMMAND, major: 21 }, "/ext/api-hub/index.ts"),
    /node >= 22/,
  );
  assert.throws(
    () => buildHubArgv({ command: NODE_COMMAND, major: 18 }, "/ext/api-hub/index.ts"),
    /major 18/,
  );
});

test("hubEntryPath resolves the api-hub entry from this module's own URL", () => {
  const entry = hubEntryPath();
  assert.ok(entry.startsWith("/"), entry);
  assert.ok(entry.endsWith("pi-to-go/api-hub/index.ts"), entry);
});

test("the bridge is active in tui and rpc runs only", () => {
  const active: RunMode[] = ["tui", "rpc"];
  const inactive: RunMode[] = ["json", "print"];
  for (const mode of active) {
    assert.equal(bridgeActive(mode), true, mode);
  }
  for (const mode of inactive) {
    assert.equal(bridgeActive(mode), false, mode);
  }
});
