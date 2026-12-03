import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fake } = vi.hoisted(() => ({ fake: { channel: null } }));

vi.mock("../config/rabbit.js", () => ({
  initRabbit: vi.fn(async () => fake.channel)
}));

import { publishSubmissionMessage } from "./evaluation.service.js";

function makeChannel({ confirmError = null, assertError = null } = {}) {
  let declarationError = assertError;
  return {
    assertExchange: vi.fn(async () => undefined),
    assertQueue: vi.fn(async (queue) => {
      if (queue === "submission_queue" && declarationError) {
        const err = declarationError;
        declarationError = null;
        throw err;
      }
      return {};
    }),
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

  it("declares each queue once per channel and confirms every publish", async () => {
    fake.channel = makeChannel();

    const first = await publishSubmissionMessage({ submissionId: "test-id" });
    const second = await publishSubmissionMessage({ submissionId: "test-id-2" });

    expect(fake.channel.assertExchange).toHaveBeenCalledOnce();
    expect(fake.channel.assertQueue.mock.calls.filter(([queue]) => queue === "submission_dead_letters")).toHaveLength(1);
    expect(fake.channel.assertQueue.mock.calls.filter(([queue]) => queue === "submission_queue")).toHaveLength(1);
    expect(fake.channel.sendToQueue).toHaveBeenCalledTimes(2);
    expect(fake.channel.sendToQueue.mock.calls[0][0]).toBe("submission_queue");
    expect(JSON.parse(fake.channel.sendToQueue.mock.calls[0][1].toString())).toMatchObject({
      submissionId: "test-id",
      queuedAtUnixMs: expect.any(Number)
    });
    expect(first).toEqual(expect.objectContaining({
      rabbitInitMs: expect.any(Number),
      topologyMs: expect.any(Number),
      queueAssertMs: expect.any(Number),
      publisherConfirmMs: expect.any(Number)
    }));
    expect(second.queueAssertMs).toEqual(expect.any(Number));
  });

  it("coalesces concurrent first-time declarations on a channel", async () => {
    fake.channel = makeChannel();
    fake.channel.assertQueue.mockImplementationOnce(() =>
      new Promise((resolve) => setTimeout(() => resolve({}), 10))
    );

    await Promise.all([
      publishSubmissionMessage({ submissionId: "concurrent-1" }),
      publishSubmissionMessage({ submissionId: "concurrent-2" })
    ]);

    expect(fake.channel.assertExchange).toHaveBeenCalledOnce();
    expect(fake.channel.assertQueue.mock.calls.filter(([queue]) => queue === "submission_dead_letters")).toHaveLength(1);
    expect(fake.channel.assertQueue.mock.calls.filter(([queue]) => queue === "submission_queue")).toHaveLength(1);
    expect(fake.channel.sendToQueue).toHaveBeenCalledTimes(2);
  });

  it("maps the broker's reject-publish negative confirm to overload", async () => {
    fake.channel = makeChannel({ confirmError: new Error("message nacked") });

    await expect(publishSubmissionMessage({ submissionId: "at-capacity" })).rejects.toMatchObject({
      status: 503,
      retryAfter: 60,
      message: "Service Overloaded: Too many pending submissions"
    });
    expect(fake.channel.sendToQueue).toHaveBeenCalledOnce();
  });

  it("retries a failed queue declaration on the next publish", async () => {
    fake.channel = makeChannel({ assertError: new Error("temporary declaration failure") });
    await expect(publishSubmissionMessage({ submissionId: "first" })).rejects.toMatchObject({ status: 503 });
    await expect(publishSubmissionMessage({ submissionId: "second" })).resolves.toEqual(expect.objectContaining({
      publisherConfirmMs: expect.any(Number)
    }));
    expect(fake.channel.assertQueue.mock.calls.filter(([queue]) => queue === "submission_queue")).toHaveLength(2);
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
