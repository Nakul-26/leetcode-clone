import { describe, it, expect, beforeEach, vi } from "vitest";
import request from "supertest";

vi.mock("../services/evaluation.service.js", () => ({
  BULK_QUEUE_NAME: "submission_queue",
  INTERACTIVE_QUEUE_NAME: "submission_queue_fast",
  publishSubmissionMessage: vi.fn().mockResolvedValue(undefined)
}));

import app from "../app.js";
import { publishSubmissionMessage } from "../services/evaluation.service.js";
import * as authService from "../services/auth.service.js";
import User from "../../models/User.mjs";
import College from "../../models/College.mjs";
import ApiClient from "../../models/ApiClient.mjs";
import Submission from "../../models/Submission.mjs";
import { dispatchPendingSubmissionOutbox } from "../services/adhocExecution.service.js";

const b64 = (s) => Buffer.from(s).toString("base64");

describe("GO Judge shim: queue-backed path for keyed clients", () => {
  let key, otherKey;

  const issue = async (token, name) =>
    (await request(app).post("/api/admin/api-clients").set("Authorization", `Bearer ${token}`)
      .send({ name, scopes: ["codeassess"] })).body.key;

  beforeEach(async () => {
    await User.deleteMany({}); await College.deleteMany({});
    await ApiClient.deleteMany({}); await Submission.deleteMany({});
    publishSubmissionMessage.mockClear();

    const college = await College.create({ name: "C", slug: "c" });
    const admin = await authService.register({
      name: "A", email: "a@test.com", password: "password123", role: "admin", collegeId: college._id
    });
    key = await issue(admin.token, "one");
    otherKey = await issue(admin.token, "two");
  });

  const post = (k, qs = "?base64_encoded=true&wait=true", extra = {}) =>
    request(app).post(`/api/codeAssess/submissions${qs}`).set("x-rapidapi-key", k)
      .send({ language_id: 71, source_code: b64("print(input())"), stdin: b64("hi"), ...extra });

  it("enqueues an async ad-hoc stdin submission on the bulk queue", async () => {
    const res = await post(key, "?base64_encoded=true");
    expect(res.status).toBe(201);

    expect(publishSubmissionMessage).toHaveBeenCalledTimes(1);
    const [msg, opts] = publishSubmissionMessage.mock.calls[0];
    expect(opts.queue).toBe("submission_queue");
    expect(msg).toMatchObject({ kind: "adhoc", problemType: "stdin", language: "python", submissionId: res.body.token });
    expect(msg.problemId).toBeUndefined();
    expect(msg.tests).toEqual([{ inputs: ["hi"], expected: null, isHidden: true }]);
    expect(msg.apiClientId).toBeTruthy();

    const row = await Submission.findById(res.body.token);
    expect(row.kind).toBe("adhoc");
    expect(row.problemId).toBeUndefined();
    expect(row.expiresAt).toBeInstanceOf(Date);
  });

  it("keeps wait=true ad-hoc submissions on the interactive queue", async () => {
    publishSubmissionMessage.mockImplementationOnce(async (msg) => {
      await Submission.updateOne({ _id: msg.submissionId }, { $set: {
        status: "Success",
        testResult: { status: "Accepted", details: [{ stdout: "hi\n", stderr: "", timeMs: 40, exitCode: 0 }] }
      } });
    });
    const res = await post(key);
    expect(res.status).toBe(200);
    expect(publishSubmissionMessage.mock.calls[0][1].queue).toBe("submission_queue_fast");
  });

  it("wait=true returns the judged result once the judge writes it", async () => {
    publishSubmissionMessage.mockImplementationOnce(async (msg) => {
      setTimeout(() => Submission.updateOne({ _id: msg.submissionId }, { $set: {
        status: "Success",
        testResult: { status: "Accepted", details: [{ stdout: "hi\n", stderr: "", timeMs: 40, exitCode: 0 }] }
      } }).exec(), 150);
    });
    const res = await post(key);
    expect(res.status).toBe(200);
    expect(res.body.status).toEqual({ id: 3, description: "Accepted" });
    expect(Buffer.from(res.body.stdout, "base64").toString()).toBe("hi\n");
    expect(res.body.time).toBeCloseTo(0.04);
  });

  it("maps a crash to 11 and a judge failure to 13", async () => {
    const run = async (update) => {
      publishSubmissionMessage.mockImplementationOnce(async (msg) => {
        await Submission.updateOne({ _id: msg.submissionId }, { $set: update });
      });
      return (await post(key)).body;
    };
    const crash = await run({ status: "Error", testResult: { status: "Runtime Error", details: [{ stderr: "boom", exitCode: 1, timeMs: 5 }] } });
    expect(crash.status.id).toBe(11);
    expect(crash.exit_code).toBe(1);

    const broken = await run({ status: "Error", output: "no containers" });
    expect(broken.status.id).toBe(13);
  });

  it("GET returns the real status, and another client's token is a 404", async () => {
    const created = await post(key, "?base64_encoded=true");
    const mine = await request(app).get(`/api/codeAssess/submissions/${created.body.token}`).set("x-rapidapi-key", key);
    expect(mine.status).toBe(200);
    expect(mine.body.status.id).toBe(1); // still queued, in GO Judge's own terms

    const theirs = await request(app).get(`/api/codeAssess/submissions/${created.body.token}`).set("x-rapidapi-key", otherKey);
    expect(theirs.status).toBe(404);
  });

  it("a queue outage keeps the accepted row in the outbox and the dispatcher publishes it later", async () => {
    publishSubmissionMessage.mockRejectedValueOnce(Object.assign(new Error("down"), { status: 503 }));
    const res = await post(key, "?base64_encoded=true");
    expect(res.status).toBe(201);
    const row = await Submission.findById(res.body.token).lean();
    expect(row.status).toBe("Pending");
    expect(row.dispatchPayload.submissionId).toBe(res.body.token);
    expect(row.dispatchConfirmedAt).toBeUndefined();

    // Past the retry backoff, the dispatcher sends the same message once the broker is back.
    const later = new Date(Date.now() + 5 * 60_000);
    expect(await dispatchPendingSubmissionOutbox({ now: later })).toEqual({ published: 1, deferred: 0 });
    expect(publishSubmissionMessage).toHaveBeenCalledTimes(2);
    expect(publishSubmissionMessage.mock.calls[1][0].submissionId).toBe(res.body.token);
    const sent = await Submission.findById(res.body.token).lean();
    expect(sent.dispatchPayload).toBeUndefined();
    expect(sent.dispatchConfirmedAt).toBeInstanceOf(Date);
    expect(await dispatchPendingSubmissionOutbox({ now: later })).toEqual({ published: 0, deferred: 0 });
  });

  it("legacy shared-secret callers still take the synchronous path", async () => {
    const res = await request(app).post("/api/codeAssess/submissions?base64_encoded=true&wait=true")
      .set("x-rapidapi-key", "codeassess_shim_secret")
      .send({ language_id: 71, source_code: b64("print(1)") });
    expect(res.status).toBe(200);
    expect(res.body.token).toMatch(/^sync-/);
    expect(publishSubmissionMessage).not.toHaveBeenCalled();
  });

  it("clamps caller-supplied limits to the same ceilings the legacy path enforces", async () => {
    await post(key, "?base64_encoded=true", { wall_time_limit: 3600, memory_limit: 999999999 });
    const [msg] = publishSubmissionMessage.mock.calls[0];
    expect(msg.timeLimitMs).toBe(60000);
    expect(msg.memoryLimitMb).toBe(2048);
  });

  it("refuses oversized source up front, because the judge would dead-letter it silently", async () => {
    const big = "x".repeat(200 * 1024 + 1);
    const res = await request(app).post("/api/codeAssess/submissions?base64_encoded=true").set("x-rapidapi-key", key)
      .send({ language_id: 71, source_code: b64(big), stdin: b64("") });
    expect(res.status).toBe(413);
    expect(res.body.code).toBe("source_too_large");
    expect(publishSubmissionMessage).not.toHaveBeenCalled();
    expect(await Submission.countDocuments({})).toBe(0);
  });
});
