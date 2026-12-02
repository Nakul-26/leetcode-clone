import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The depth reader must use the object that can open channels, and must never touch the shared
// publishing channel: checkQueue on a missing queue closes whatever channel it ran on. A fake
// broker lets this be tested for real; the shared test broker cannot be inspected, which is how
// an earlier version passed its test while returning null for every queue in production.
const { fake } = vi.hoisted(() => ({
  fake: { depths: {}, opened: [], connection: null, target: "amqp://user:pass@rabbitmq:5672/" }
}));

vi.mock("../config/rabbit.js", () => ({
  getConnection: () => fake.connection,
  getChannel: () => ({ sendToQueue: vi.fn() }),
  getRabbitConnectionTarget: () => fake.target,
  initRabbit: vi.fn()
}));

import { getBrokerQueueHealth, getQueueDepths } from "./queueStats.service.js";

function fakeConnection() {
  return {
    async createChannel() {
      const ch = {
        closed: false,
        on() {},
        async checkQueue(name) {
          if (!(name in fake.depths)) {
            ch.closed = true; // what a real broker does to the channel for a missing queue
            throw new Error(`NOT_FOUND - no queue '${name}'`);
          }
          return { queue: name, messageCount: fake.depths[name] };
        },
        async close() {
          if (ch.closed) throw new Error("Channel closed");
          ch.closed = true;
        }
      };
      fake.opened.push(ch);
      return ch;
    }
  };
}

describe("getQueueDepths", () => {
  beforeEach(() => {
    fake.depths = {};
    fake.opened = [];
    fake.connection = fakeConnection();
    fake.target = "amqp://user:pass@rabbitmq:5672/";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads the depth of every queue that exists", async () => {
    fake.depths = {
      submission_queue: 12,
      submission_queue_fast: 3,
      submission_queue_retry: 0,
      submission_queue_fast_retry: 0,
      submission_dead_letters: 2
    };
    expect(await getQueueDepths()).toEqual({
      bulk: 12, interactive: 3, bulkRetry: 0, interactiveRetry: 0, deadLetters: 2
    });
  });

  it("reports a queue that does not exist yet as unknown (null), not as empty (0)", async () => {
    fake.depths = { submission_queue: 5 }; // the judge has not declared the others
    const d = await getQueueDepths();
    expect(d.bulk).toBe(5);
    expect(d.interactive).toBeNull();
    expect(d.deadLetters).toBeNull();
  });

  it("uses a separate channel per queue, so one missing queue cannot break the reads after it", async () => {
    fake.depths = { submission_queue_retry: 7 }; // earlier queues are missing, a later one is not
    const d = await getQueueDepths();
    expect(d.bulkRetry).toBe(7);
    expect(fake.opened.length).toBe(5);
  });

  it("returns all-null rather than throwing when there is no broker connection", async () => {
    fake.connection = null;
    const d = await getQueueDepths();
    expect(Object.values(d).every((v) => v === null)).toBe(true);
  });

  it("returns detailed queue metrics from the private management API without exposing credentials", async () => {
    const rows = [
      ["submission_queue", "classic", 4, 2, 6, 2, 0.75],
      ["submission_queue_fast", "classic", 3, 1, 4, 20, 1],
      ["submission_queue_retry", "classic", 2, 0, 2, 2, 1],
      ["submission_queue_fast_retry", "classic", 1, 0, 1, 2, 1],
      ["submission_dead_letters", "classic", 0, 0, 0, 0, 0]
    ].map(([name, type, messages_ready, messages_unacknowledged, messages, consumers, consumer_capacity]) => ({
      name, type, messages_ready, messages_unacknowledged, messages, consumers, consumer_capacity
    }));
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => rows });
    vi.stubGlobal("fetch", fetch);

    const result = await getBrokerQueueHealth();

    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][0]).toBe("http://rabbitmq:15672/api/queues/%2F");
    expect(fetch.mock.calls[0][1].headers.Authorization).toBe("Basic " + Buffer.from("user:pass").toString("base64"));
    expect(fetch.mock.calls[0][1]).toMatchObject({ redirect: "error" });
    expect(result).toMatchObject({
      available: true,
      source: "rabbitmq-management-api",
      readyLimit: 5000,
      queues: {
        bulk: { ready: 4, unacknowledged: 2, total: 6, consumers: 2, consumerCapacity: 0.75 },
        interactive: { ready: 3, unacknowledged: 1, total: 4, consumers: 20 },
        deadLetters: { ready: 0, unacknowledged: 0, total: 0, consumers: 0 }
      },
      readyTotal: 10
    });
    expect(JSON.stringify(result)).not.toContain("user");
    expect(JSON.stringify(result)).not.toContain("pass");
  });

  it("does not send broker credentials to public or unapproved single-label hosts", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    fake.target = "amqp://user:secret@rabbitmq.example.org:5672/";
    expect(await getBrokerQueueHealth()).toBeNull();
    fake.target = "amqp://user:secret@broker:5672/";
    expect(await getBrokerQueueHealth()).toBeNull();
    fake.target = "amqps://user:secret@rabbitmq:5671/";
    expect(await getBrokerQueueHealth()).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns null when management metrics are unavailable so callers can use AMQP fallback", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("management API offline")));
    expect(await getBrokerQueueHealth()).toBeNull();

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 401 }));
    expect(await getBrokerQueueHealth()).toBeNull();
  });

  it("returns null for an invalid management API payload", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ queues: [] }) }));
    expect(await getBrokerQueueHealth()).toBeNull();
  });
});
