import test from "node:test";
import assert from "node:assert/strict";
import { parseNginxByteCount, parseNginxDurationMs } from "./proxy-timing.mjs";

test("parses nginx seconds into milliseconds, including retry chains", () => {
  assert.equal(parseNginxDurationMs("0.012"), 12);
  assert.equal(parseNginxDurationMs("0.012, 0.025"), 12);
  assert.equal(parseNginxDurationMs("0.012 : 0.025"), 12);
});

test("treats absent nginx timing values as unavailable", () => {
  assert.equal(parseNginxDurationMs(null), null);
  assert.equal(parseNginxDurationMs("-"), null);
  assert.equal(parseNginxDurationMs("not-a-number"), null);
});

test("parses request/response byte counts without inventing values", () => {
  assert.equal(parseNginxByteCount("0"), 0);
  assert.equal(parseNginxByteCount("2048"), 2048);
  assert.equal(parseNginxByteCount("-"), null);
  assert.equal(parseNginxByteCount("unknown"), null);
});
