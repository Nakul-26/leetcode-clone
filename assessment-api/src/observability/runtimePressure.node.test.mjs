import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { attachMongoPoolWaitMetrics } from "./runtimePressure.js";

test("MongoDB pool checkout telemetry reports bounded wait summaries", () => {
  const client = new EventEmitter();
  const pool = attachMongoPoolWaitMetrics(client, "test");
  client.emit("connectionCheckOutStarted");
  client.emit("connectionCheckedOut", { durationMS: 2.1, address: "private-host" });
  client.emit("connectionCheckOutStarted");
  client.emit("connectionCheckOutFailed", { durationMS: 32, reason: "timeout" });

  assert.deepEqual(pool.window.snapshot(), {
    started: 2,
    checked_out: 1,
    failed: 1,
    wait_ms: { samples: 2, p50_upper_bound: 5, p95_upper_bound: 50, max: 32 },
  });
});

test("MongoDB pool telemetry resets after each reporting interval", () => {
  const client = new EventEmitter();
  const pool = attachMongoPoolWaitMetrics(client, "test");
  client.emit("connectionCheckedOut", { durationMS: 8 });
  assert.equal(pool.window.snapshot().wait_ms.samples, 1);
  assert.deepEqual(pool.window.snapshot(), {
    started: 0,
    checked_out: 0,
    failed: 0,
    wait_ms: { samples: 0, p50_upper_bound: null, p95_upper_bound: null, max: null },
  });
});
