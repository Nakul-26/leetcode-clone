import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fake } = vi.hoisted(() => ({ fake: { channel: null } }));

vi.mock("../config/rabbit.js", () => ({
  initRabbit: vi.fn(async () => fake.channel)
}));

import { publishSubmissionMessage } from "./evaluation.service.js";

function makeChannel({ ready = 0, confirmError = null } = {}) {
  return {
    assertExchange: vi.fn(async () => undefined),
    assertQueue: vi.fn(async () => ({ messageCount: ready })),
    bindQueue: vi.fn(async () => undefined),
    sendToQueue: vi.fn((_queue, _body, _options, callback) => callback(confirmError))
  };
}

describe("publishSubmissionMessage backpressure", () => {
  beforeEach(() => {
    fake.channel = makeChannel();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("allows a queue below its ready-message limit and waits for publisher confirmation", async () => {
    fake.channel = makeChannel({ ready: 4999 });

    const timings = await publishSubmissionMessage({ submissionId: "test-id" });

    expect(fake.channel.sendToQueue).toHaveBeenCalledOnce();
    expect(fake.channel.sendToQueue.mock.calls[0][0]).toBe("submission_queue");
    expect(JSON.parse(fake.channel.sendToQueue.mock.calls[0][1].toString())).toMatchObject({
      submissionId: "test-id",
      queuedAtUnixMs: expect.any(Number)
    });
    expect(timings).toEqual(expect.objectContaining({
      rabbitInitMs: expect.any(Number),
      topologyMs: expect.any(Number),
      queueAssertMs: expect.any(Number),
      publisherConfirmMs: expect.any(Number)
    }));
  });

  it("rejects at the ready-message limit before publishing", async () => {
    fake.channel = makeChannel({ ready: 5000 });

    await expect(publishSubmissionMessage({ submissionId: "full" })).rejects.toMatchObject({
      status: 503,
      retryAfter: 60,
      message: "Service Overloaded: Too many pending submissions"
    });
    expect(fake.channel.sendToQueue).not.toHaveBeenCalled();
  });

  it("maps a broker negative confirm to overload backpressure", async () => {
    fake.channel = makeChannel({ confirmError: new Error("message nacked") });

    await expect(publishSubmissionMessage({ submissionId: "nacked" })).rejects.toMatchObject({
      status: 503,
      retryAfter: 60,
      message: "Service Overloaded: Too many pending submissions"
    });
    expect(fake.channel.sendToQueue).toHaveBeenCalledOnce();
  });

  it("maps broker initialization failure to a retryable unavailable response", async () => {
    const { initRabbit } = await import("../config/rabbit.js");
    initRabbit.mockRejectedValueOnce(new Error("broker offline"));

    await expect(publishSubmissionMessage({ submissionId: "offline" })).rejects.toMatchObject({
      status: 503,
      body: { retryAfter: 30 }
    });
    expect(fake.channel.sendToQueue).not.toHaveBeenCalled();
  });
});
