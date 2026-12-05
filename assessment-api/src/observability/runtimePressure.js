import { monitorEventLoopDelay, performance } from "node:perf_hooks";

const CHECKOUT_BUCKETS_MS = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 5000];

export class MongoPoolWaitWindow {
  constructor() {
    this.reset();
  }

  reset() {
    this.started = 0;
    this.checkedOut = 0;
    this.failed = 0;
    this.count = 0;
    this.maxMs = 0;
    this.buckets = Array(CHECKOUT_BUCKETS_MS.length + 1).fill(0);
  }

  record(durationMs, failed = false) {
    const duration = Number(durationMs);
    if (!Number.isFinite(duration) || duration < 0) return;
    this.count++;
    this.maxMs = Math.max(this.maxMs, duration);
    const index = CHECKOUT_BUCKETS_MS.findIndex((bound) => duration <= bound);
    this.buckets[index < 0 ? this.buckets.length - 1 : index]++;
    if (failed) this.failed++;
    else this.checkedOut++;
  }

  snapshot() {
    const quantileUpperMs = (q) => {
      if (!this.count) return null;
      const target = Math.ceil(this.count * q);
      let cumulative = 0;
      for (let i = 0; i < this.buckets.length; i++) {
        cumulative += this.buckets[i];
        if (cumulative >= target) return CHECKOUT_BUCKETS_MS[i] ?? ">5000";
      }
      return ">5000";
    };
    const result = {
      started: this.started,
      checked_out: this.checkedOut,
      failed: this.failed,
      wait_ms: {
        samples: this.count,
        p50_upper_bound: quantileUpperMs(0.50),
        p95_upper_bound: quantileUpperMs(0.95),
        max: this.count ? Math.round(this.maxMs * 10) / 10 : null,
      },
    };
    this.reset();
    return result;
  }
}

export function attachMongoPoolWaitMetrics(client, name) {
  const window = new MongoPoolWaitWindow();
  client.on("connectionCheckOutStarted", () => { window.started++; });
  client.on("connectionCheckedOut", (event) => window.record(event.durationMS));
  client.on("connectionCheckOutFailed", (event) => window.record(event.durationMS, true));
  return { name, window };
}

let started = false;

export function startRuntimePressureMetrics(mongoPools, intervalMs = 30_000) {
  if (started) return;
  started = true;

  const eventLoop = monitorEventLoopDelay({ resolution: 20 });
  eventLoop.enable();
  let previousUtilization = performance.eventLoopUtilization();
  const timer = setInterval(() => {
    const utilization = performance.eventLoopUtilization(previousUtilization);
    previousUtilization = performance.eventLoopUtilization();
    const finiteMs = (nanoseconds) => Number.isFinite(nanoseconds)
      ? Math.round((nanoseconds / 1e6) * 10) / 10
      : 0;
    const sample = {
      event: "runtime_pressure",
      interval_ms: intervalMs,
      event_loop: {
        delay_ms: {
          p50: finiteMs(eventLoop.percentile(50)),
          p95: finiteMs(eventLoop.percentile(95)),
          max: finiteMs(eventLoop.max),
        },
        utilization: Math.round(utilization.utilization * 1000) / 1000,
      },
      mongo_pool_checkout: Object.fromEntries(
        mongoPools.map(({ name, window }) => [name, window.snapshot()]),
      ),
    };
    console.log(JSON.stringify(sample));
    eventLoop.reset();
  }, intervalMs);
  timer.unref();
}
