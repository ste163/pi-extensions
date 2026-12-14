/** The hub log cap: one line either fits under the budget or resets the file. */

import { strict as assert } from "node:assert";
import { test } from "node:test";
import { TUNING } from "../config.ts";
import { capLog } from "./deps.ts";

const LINE = "api-hub failed — listen EADDRINUSE";
const LINE_BYTES = Buffer.byteLength(`${LINE}\n`, "utf8");

test("the cap is ten mebibytes", () => {
  assert.equal(TUNING.logMaxBytes, 10_485_760);
});

test("a line that fits is appended", () => {
  assert.deepEqual(capLog(0, LINE, TUNING.logMaxBytes), { truncate: false, text: `${LINE}\n` });
});

test("a line that exactly fills the budget still fits", () => {
  assert.deepEqual(capLog(TUNING.logMaxBytes - LINE_BYTES, LINE, TUNING.logMaxBytes), {
    truncate: false,
    text: `${LINE}\n`,
  });
});

test("one byte over the budget resets the file to this line", () => {
  assert.deepEqual(capLog(TUNING.logMaxBytes - LINE_BYTES + 1, LINE, TUNING.logMaxBytes), {
    truncate: true,
    text: `${LINE}\n`,
  });
});

test("a full file resets even when the line is small", () => {
  assert.deepEqual(capLog(TUNING.logMaxBytes, "x", TUNING.logMaxBytes), {
    truncate: true,
    text: "x\n",
  });
});

test("the budget counts UTF-8 bytes, not characters", () => {
  const text = "é";
  const bytes = Buffer.byteLength(`${text}\n`, "utf8");
  assert.equal(bytes, 3, "one two-byte character plus the newline");
  assert.deepEqual(capLog(TUNING.logMaxBytes - 3, text, TUNING.logMaxBytes), {
    truncate: false,
    text: `${text}\n`,
  });
  assert.deepEqual(capLog(TUNING.logMaxBytes - 2, text, TUNING.logMaxBytes), {
    truncate: true,
    text: `${text}\n`,
  });
});
