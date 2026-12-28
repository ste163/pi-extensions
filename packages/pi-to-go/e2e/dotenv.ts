/**
 * The smallest `.env` reader the e2e driver needs: `KEY=value` lines, `#` comments,
 * blank lines ignored, an optional `export ` prefix, and matching surrounding quotes
 * stripped.
 *
 * A missing file is an empty map, not an error: the caller decides whether the values
 * it needs arrived from the file or from the process environment. Nothing here reads
 * or writes anything else.
 */

import { readFileSync } from "node:fs";

/** Parse `.env` text into a map. Later keys win, as a shell would behave. */
const parseDotEnv = (text: string): Map<string, string> => {
  const values = new Map<string, string>();
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const body = line.startsWith("export ") ? line.slice("export ".length).trim() : line;
    const equals = body.indexOf("=");
    if (equals <= 0) continue;
    const key = body.slice(0, equals).trim();
    const raw = body.slice(equals + 1).trim();
    const quoted =
      (raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"));
    const value = quoted && raw.length >= 2 ? raw.slice(1, -1) : raw;
    if (key !== "") values.set(key, value);
  }
  return values;
};

/** Read and parse a `.env` file; a missing file yields an empty map. */
export const readDotEnv = (path: string): Map<string, string> => {
  try {
    return parseDotEnv(readFileSync(path, "utf8"));
  } catch {
    return new Map();
  }
};

/**
 * Resolve one value: the process environment wins over the file, so a one-off
 * override on the command line still works without editing the file.
 */
export const resolveValue = (
  processEnv: Record<string, string | undefined>,
  fileValues: Map<string, string>,
  name: string,
): string | null => {
  const fromProcess = processEnv[name];
  if (typeof fromProcess === "string" && fromProcess !== "") return fromProcess;
  const fromFile = fileValues.get(name);
  if (typeof fromFile === "string" && fromFile !== "") return fromFile;
  return null;
};
