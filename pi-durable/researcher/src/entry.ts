/**
 * entry.ts — production entrypoint spawned by pi via mcp.json.
 *
 * Not imported by tests (V8 coverage only measures loaded files), so the real
 * filesystem and network wiring lives here.
 *
 * The config file and the model it names are loaded before anything else: a
 * missing config key, a missing model fact, or a missing provider API key stops
 * the process here, with a message naming the key and the file, instead of
 * surfacing later as a model error. The shell environment is consulted only for
 * `PI_CODING_AGENT_DIR` (locating pi's settings and models files) and for the
 * `$NAME` reference in a provider's `apiKey`.
 */

import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { Harness } from "@earendil-works/pi-durable";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { configPath, defaultConfigFs, loadConfig, type ResearcherConfig } from "./config.ts";
import { openHarness } from "./harness.ts";
import { buildProductionHarness, defaultFs, productionDeps, run, type MainDeps } from "./main.ts";
import { agentDirPath, resolveModel, type ResolvedModel } from "./model-source.ts";

interface Startup {
  config: ResearcherConfig;
  model: ResolvedModel;
}

const loadOrExit = (homeDir: string): Startup => {
  const projectRoot = fileURLToPath(new URL("..", import.meta.url));
  try {
    const config = loadConfig(configPath(projectRoot));
    const model = resolveModel(
      config.model,
      agentDirPath(homeDir, process.env),
      defaultConfigFs,
      process.env,
    );
    return { config, model };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`researcher: ${reason}`);
    console.error("researcher: fix the file named above (see .env.example for the key list).");
    process.exit(1);
  }
};

const homeDir = homedir();
const { config, model } = loadOrExit(homeDir);
const base = productionDeps(homeDir, defaultFs, fetch, config, model);
const deps: MainDeps = {
  ...base,
  buildHarness: (web, dbPath) =>
    buildProductionHarness(web, dbPath, {
      config,
      model,
      openStorage: (path) => openNodeSqliteStorage(path),
      opener: (storage, options, context) => Harness.open(storage, options as never, context),
      openHarnessFn: (d) => openHarness(d),
    }),
};

run(deps).catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
