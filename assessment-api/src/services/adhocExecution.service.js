import mongoose from "mongoose";
import Submission from "../../models/Submission.mjs";
import { publishSubmissionMessage, BULK_QUEUE_NAME, INTERACTIVE_QUEUE_NAME } from "./evaluation.service.js";
import { mapLanguageId, explainRawResult } from "./codeAssessShim.service.js";
import { watchSubmission } from "./submissionEvents.service.js";
import { stableSubmissionId } from "./idempotency.js";

// Queue-backed execution for the GO Judge public API surface (plan Phases 2-3). A keyed
// caller's request becomes an ordinary stdin submission with no expected output, so it gets
// the queue, retries, dead-lettering, pooling, persistence and metering that every other
// submission already has.
//
// A single request is a submission with one test case. A batch is coalesced: items that
// share a language, source and limits become ONE submission with one test case each, so the
// source compiles once and runs N times instead of compiling N times.

// How long a wait=true call blocks before returning the token with a Processing status,
// which is the standard behaviour for a run that outlasts the caller's patience.
const DEFAULT_WAIT_MS = 25_000;
// Ad-hoc rows are transient; the judge's usageevents record is the durable one.
const ADHOC_TTL_MS = 24 * 60 * 60 * 1000;

export const MAX_BATCH_SIZE = 20;
// The judge refuses source over this size for good (it dead-letters the message), so a larger
// submission would sit "In Queue" forever with no error for the caller. Refused up front instead.
// Matches MaxCodeBytes in judge-service-go/pkg/models/submission_message.go.
export const MAX_SOURCE_BYTES = 200 * 1024;
// Ceilings for caller-supplied limits, the same as the judge enforces (and /raw-run always did).
// Clamped here as well so the group-size arithmetic below uses the limit that will really apply.
export const MAX_WALL_TIME_SEC = 60;
export const MAX_MEMORY_KB = 2048 * 1024;
// The judge gives one submission a fixed 120s budget that includes compiling, so a group
// has to be capped by its worst case: this many seconds of per-case limit summed across the
// group. Ten cases that each time out at 10s would otherwise run into the budget and fail the
// cases at the back of the group through no fault of their own.
const MAX_GROUP_WORST_CASE_SEC = 60;
const DEFAULT_CASE_LIMIT_SEC = 10;

function dispatchRetryDelayMs(attempt) {
  const base = Math.min(60_000, 1000 * (2 ** Math.min(attempt, 6)));
  return Math.floor(base * (0.75 + Math.random() * 0.5));
}

// Status ids of the GO Judge public API.
export const API_STATUS = {
  IN_QUEUE: { id: 1, description: "In Queue" },
  PROCESSING: { id: 2, description: "Processing" },
  ACCEPTED: { id: 3, description: "Accepted" },
  TLE: { id: 5, description: "Time Limit Exceeded" },
  COMPILE_ERROR: { id: 6, description: "Compilation Error" },
  RUNTIME_ERROR: { id: 11, description: "Runtime Error (NZEC)" },
  INTERNAL_ERROR: { id: 13, description: "Internal Error" }
};

const JUDGE_STATUS_TO_API = {
  Accepted: API_STATUS.ACCEPTED,
  "Time Limit Exceeded": API_STATUS.TLE,
  "Compilation Error": API_STATUS.COMPILE_ERROR,
  "Runtime Error": API_STATUS.RUNTIME_ERROR,
  // The legacy shim reports an OOM kill as a runtime error and lets the caller
  // reclassify on memory >= limit; keep that so callers see the same thing.
  "Memory Limit Exceeded": API_STATUS.RUNTIME_ERROR
};

// Per-test outcome as the judge records it (TestResult.errorType).
const ERROR_TYPE_TO_API = {
  timeout: API_STATUS.TLE,
  memory_limit: API_STATUS.RUNTIME_ERROR,
  runtime: API_STATUS.RUNTIME_ERROR
};

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------
// A token is the submission id. When items were coalesced into one submission, each item's
// token is `<id>.<index>` so it can be resolved to its own test case. A group of one keeps
// the plain id, which makes a single request and a one-item batch indistinguishable.
export function parseToken(token) {
  const [id, idx] = String(token).split(".");
  const index = idx === undefined ? null : Number(idx);
  if (idx !== undefined && !(Number.isInteger(index) && index >= 0)) return { id: null, index: null };
  return { id, index };
}

// ---------------------------------------------------------------------------
// Enqueue
// ---------------------------------------------------------------------------
async function enqueueGroup({ apiClient, language, sourceCode, stdins, wallTimeLimitSec, memoryLimitKb, queue = INTERACTIVE_QUEUE_NAME, requestId, onGroupTiming, submissionId, idempotencyHash }) {
  const createStartedAt = Date.now();
  const id = String(submissionId || new mongoose.Types.ObjectId());
  const message = {
    schemaVersion: "v2",
    submissionId: id,
    kind: "adhoc",
    problemType: "stdin",
    language,
    code: sourceCode,
    // expected is null on purpose: callers compare results themselves, so the judge runs
    // and reports instead of judging.
    tests: stdins.map((stdin) => ({ inputs: [stdin || ""], expected: null, isHidden: true })),
    collegeId: String(apiClient.collegeId),
    apiClientId: String(apiClient._id)
  };
  if (wallTimeLimitSec) message.timeLimitMs = Math.round(Math.min(wallTimeLimitSec, MAX_WALL_TIME_SEC) * 1000);
  if (memoryLimitKb) message.memoryLimitMb = Math.max(1, Math.round(Math.min(memoryLimitKb, MAX_MEMORY_KB) / 1024));

  const fields = {
    kind: "adhoc", code: sourceCode, language,
    userId: apiClient.serviceUserId, collegeId: apiClient.collegeId,
    apiClientId: apiClient._id, status: "Pending",
    expiresAt: new Date(Date.now() + ADHOC_TTL_MS),
    dispatchPayload: message, dispatchQueue: queue,
    ...(idempotencyHash ? { idempotencyHash } : {})
  };
  let submission;
  if (submissionId) {
    try {
      submission = await Submission.findOneAndUpdate(
        { _id: id }, { $setOnInsert: { ...fields, _id: id } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
    } catch (error) {
      if (error.code !== 11000) throw error;
      submission = await Submission.findById(id);
      if (!submission) throw error;
    }
  } else {
    // The queued message already carries `id`; the row must use the same one or the
    // judge's result lands on a row that does not exist and this one stays Pending.
    submission = await Submission.create({ ...fields, _id: id });
  }
  if (idempotencyHash && submission.idempotencyHash !== idempotencyHash) {
    const error = new Error("Idempotency-Key was already used with a different request body");
    error.status = 409;
    error.body = { msg: error.message };
    throw error;
  }
  const createMs = Date.now() - createStartedAt;

  // The original request was already confirmed by RabbitMQ. Return its existing token.
  if (!submission.dispatchPayload || submission.dispatchConfirmedAt) return submission._id.toString();
  const leaseUntil = new Date(Date.now() + 30_000);
  const leased = await Submission.findOneAndUpdate({
    _id: submission._id,
    dispatchPayload: { $exists: true },
    $and: [
      { $or: [{ dispatchLeaseUntil: { $exists: false } }, { dispatchLeaseUntil: { $lte: new Date() } }] },
      { $or: [{ dispatchNextAttemptAt: { $exists: false } }, { dispatchNextAttemptAt: { $lte: new Date() } }] }
    ]
  }, { $set: { dispatchLeaseUntil: leaseUntil } }, { new: true });
  if (!leased) return submission._id.toString();

  const publishStartedAt = Date.now();
  try {
    const publishTimings = await publishSubmissionMessage(message, { queue });
    await Submission.updateOne({ _id: submission._id, dispatchLeaseUntil: leaseUntil }, {
      $set: { dispatchConfirmedAt: new Date() },
      $unset: { dispatchPayload: 1, dispatchQueue: 1, dispatchLeaseUntil: 1, dispatchNextAttemptAt: 1, dispatchAttempts: 1 }
    });
    onGroupTiming?.({
      submissionCreateMs: createMs,
      publishTotalMs: Date.now() - publishStartedAt,
      ...(publishTimings || {})
    });
  } catch (err) {
    // Mongo is the acceptance point. Keep the outbox payload so a transient broker
    // outage or lost confirmation does not strand an accepted submission.
    await Submission.updateOne({ _id: submission._id, dispatchLeaseUntil: leaseUntil }, {
      $inc: { dispatchAttempts: 1 },
      $set: { dispatchNextAttemptAt: new Date(Date.now() + dispatchRetryDelayMs((submission.dispatchAttempts || 0) + 1)) },
      $unset: { dispatchLeaseUntil: 1 }
    });
    console.error(`Submission ${submission._id} saved; RabbitMQ dispatch deferred: ${err.message}`);
    onGroupTiming?.({ submissionCreateMs: createMs, publishTotalMs: Date.now() - publishStartedAt });
  }
  const publishMs = Date.now() - publishStartedAt;
  if (requestId && (createMs >= 500 || publishMs >= 500)) {
    console.warn(`[CODEASSESS_BATCH_ENQUEUE] req=${requestId} submission=${submission._id} create_ms=${createMs} publish_ms=${publishMs}`);
  }
  return submission._id.toString();
}

export async function enqueueAdHoc({ apiClient, languageId, sourceCode, stdin, wallTimeLimitSec, memoryLimitKb, waitForResult = false }) {
  const language = mapLanguageId(languageId);
  if (!language) return { unsupported: true };
  const id = await enqueueGroup({
    apiClient, language, sourceCode, stdins: [stdin], wallTimeLimitSec, memoryLimitKb,
    queue: waitForResult ? INTERACTIVE_QUEUE_NAME : BULK_QUEUE_NAME
  });
  return { token: id };
}

/**
 * Enqueues a batch, coalescing items with the same language, source and limits into one
 * submission. Returns one entry per input item, in input order: `{ token }` or `{ error }`.
 * Order matters: callers match results to inputs by position.
 */
export async function enqueueBatch({ apiClient, items, requestId, onGroupTiming, idempotencyKey = null, idempotencyHash = null }) {
  const results = new Array(items.length);
  const groups = new Map();

  items.forEach((item, position) => {
    const language = mapLanguageId(item.languageId);
    if (!language) {
      results[position] = { error: `Unsupported language_id: ${item.languageId}` };
      return;
    }
    const key = [language, item.wallTimeLimitSec || "", item.memoryLimitKb || "", item.sourceCode].join("\u0000");
    if (!groups.has(key)) groups.set(key, { language, item, members: [] });
    groups.get(key).members.push({ position, stdin: item.stdin });
  });

  const chunks = [];
  for (const group of groups.values()) {
    const limitSec = Math.min(group.item.wallTimeLimitSec || DEFAULT_CASE_LIMIT_SEC, MAX_WALL_TIME_SEC);
    const perChunk = Math.max(1, Math.floor(MAX_GROUP_WORST_CASE_SEC / limitSec));
    for (let i = 0; i < group.members.length; i += perChunk) {
      chunks.push({ ...group, members: group.members.slice(i, i + perChunk) });
    }
  }

  let firstFailure = null;
  let succeeded = 0;
  for (const [chunkIndex, chunk] of chunks.entries()) {
    try {
      const id = await enqueueGroup({
        apiClient,
        language: chunk.language,
        sourceCode: chunk.item.sourceCode,
        stdins: chunk.members.map((m) => m.stdin),
        wallTimeLimitSec: chunk.item.wallTimeLimitSec,
        memoryLimitKb: chunk.item.memoryLimitKb,
        requestId,
        onGroupTiming,
        submissionId: idempotencyKey ? stableSubmissionId(apiClient._id, idempotencyKey, chunkIndex) : undefined,
        idempotencyHash,
        // Batch has no wait mode; callers poll tokens, so it can use the bulk queue
        // and leave the interactive workers free for callers waiting on one result.
        queue: BULK_QUEUE_NAME
      });
      succeeded++;
      chunk.members.forEach((m, i) => {
        results[m.position] = { token: chunk.members.length === 1 ? id : `${id}.${i}` };
      });
    } catch (err) {
      if (err.status === 409) throw err;
      firstFailure = firstFailure || err;
      chunk.members.forEach((m) => {
        results[m.position] = { error: "Queue unavailable, please retry" };
      });
    }
  }

  // If nothing at all was accepted the caller should see the real failure (a 503 with a
  // retry hint), not a 201 full of errors.
  if (chunks.length > 0 && succeeded === 0 && firstFailure) throw firstFailure;
  return results;
}

let outboxTimer = null;
let outboxRunning = false;

export async function dispatchPendingSubmissionOutbox({ limit = 8, now = new Date(), onlyId = null } = {}) {
  const counts = { published: 0, deferred: 0 };
  for (let i = 0; i < limit; i++) {
    const leaseUntil = new Date(now.getTime() + 30_000);
    const row = await Submission.findOneAndUpdate({
      ...(onlyId ? { _id: onlyId } : {}),
      status: "Pending",
      dispatchPayload: { $exists: true },
      $and: [
        { $or: [{ dispatchLeaseUntil: { $exists: false } }, { dispatchLeaseUntil: { $lte: now } }] },
        { $or: [{ dispatchNextAttemptAt: { $exists: false } }, { dispatchNextAttemptAt: { $lte: now } }] }
      ]
    }, { $set: { dispatchLeaseUntil: leaseUntil } }, { sort: { createdAt: 1 }, new: true }).lean();
    if (!row) break;
    try {
      await publishSubmissionMessage(row.dispatchPayload, { queue: row.dispatchQueue || BULK_QUEUE_NAME });
      await Submission.updateOne(
        { _id: row._id, dispatchLeaseUntil: leaseUntil },
        { $set: { dispatchConfirmedAt: new Date() }, $unset: { dispatchPayload: 1, dispatchQueue: 1, dispatchLeaseUntil: 1, dispatchNextAttemptAt: 1, dispatchAttempts: 1 } }
      );
      counts.published++;
    } catch (error) {
      await Submission.updateOne({ _id: row._id, dispatchLeaseUntil: leaseUntil }, {
        $inc: { dispatchAttempts: 1 },
        $set: { dispatchNextAttemptAt: new Date(now.getTime() + dispatchRetryDelayMs((row.dispatchAttempts || 0) + 1)) },
        $unset: { dispatchLeaseUntil: 1 }
      });
      console.warn(`Submission outbox dispatch deferred for ${row._id}: ${error.message}`);
      counts.deferred++;
      break;
    }
  }
  return counts;
}

export function startSubmissionOutboxDispatcher() {
  if (outboxTimer) return;
  outboxTimer = setInterval(async () => {
    if (outboxRunning) return;
    outboxRunning = true;
    try { await dispatchPendingSubmissionOutbox(); }
    catch (error) { console.error("Submission outbox dispatcher failed:", error.message); }
    finally { outboxRunning = false; }
  }, 2000);
  outboxTimer.unref();
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------
// Woken by the judge's completion message when the listener is running, with a slow Mongo
// poll as the fallback; without the listener it polls every 100 ms as before (JUDGE_FIX_PLAN T6).
export async function waitForCompletion(token, apiClientId, waitMs = DEFAULT_WAIT_MS) {
  const deadline = Date.now() + waitMs;
  const watch = watchSubmission(parseToken(token).id);
  try {
    for (;;) {
      const doc = await findOwned(token, apiClientId);
      const left = deadline - Date.now();
      if (!doc || !["Pending", "Running"].includes(doc.status) || left <= 0) return doc;
      await watch.wait(left);
    }
  } finally {
    watch.cancel();
  }
}

// Batch long polling: one HTTP request waits for a completion event for any owned token,
// then returns the current batch snapshot. The database fallback is deliberately slow here;
// unlike the legacy wait=true path, a lost Redis notification must not turn a held connection
// into a rapid Mongo polling loop.
export async function waitForBatchCompletion(tokens, apiClientId, waitMs, signal) {
  const ids = [...new Set(tokens.map((token) => parseToken(token).id)
    .filter((id) => id && mongoose.Types.ObjectId.isValid(id)))];
  const watches = ids.map((id) => watchSubmission(id, { fallbackPollMs: 5000 }));
  const deadline = Date.now() + waitMs;
  let waitedMs = 0;
  let queryMs = 0;

  const read = async () => {
    const startedAt = Date.now();
    const docs = await findOwnedMany(tokens, apiClientId);
    queryMs += Date.now() - startedAt;
    return docs;
  };

  try {
    let docs = await read();
    while (!signal?.aborted && docs.some((doc) => doc && ["Pending", "Running"].includes(doc.status))) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;

      const waitStartedAt = Date.now();
      const round = new AbortController();
      const abortRound = () => round.abort();
      signal?.addEventListener("abort", abortRound, { once: true });
      // An abort immediately before listener registration will not emit again.
      if (signal?.aborted) round.abort();
      try {
        await Promise.race(watches.map((watch) => watch.wait(remainingMs, round.signal)));
      } finally {
        // Promise.race leaves the losing waits alive unless they are explicitly cancelled.
        // Abort this round so every watcher clears its timer and event listener before the
        // next database snapshot starts another set of waits.
        round.abort();
        signal?.removeEventListener("abort", abortRound);
      }
      waitedMs += Date.now() - waitStartedAt;
      if (signal?.aborted) break;
      docs = await read();
    }
    return { docs, queryMs, waitedMs };
  } finally {
    for (const watch of watches) watch.cancel();
  }
}

// Scoped to the owning client: another client's token is indistinguishable from a
// missing one, so a token can't be used to read someone else's submission.
export async function findOwned(token, apiClientId) {
  const { id } = parseToken(token);
  if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
  return Submission.findOne({ _id: id, kind: "adhoc", apiClientId }).lean();
}

// Resolves many tokens with one query. Result is in input order; an unknown, foreign or
// malformed token is null.
export async function findOwnedMany(tokens, apiClientId) {
  const parsed = tokens.map(parseToken);
  const ids = [...new Set(parsed.map((p) => p.id).filter((id) => id && mongoose.Types.ObjectId.isValid(id)))];
  // Poll responses need the verdict and diagnostics fields only. Do not transfer the
  // complete submission (including student source and unrelated metadata) on every poll.
  const docs = ids.length
    ? await Submission.find({ _id: { $in: ids }, kind: "adhoc", apiClientId })
      .select("_id status output testResult language code")
      .lean()
    : [];
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  return parsed.map((p) => (p.id && byId.has(p.id) ? byId.get(p.id) : null));
}

const b64 = (s) => Buffer.from(s == null ? "" : String(s), "utf8").toString("base64");

/**
 * Shapes a stored submission as the public API's response. `token` is the token the caller
 * holds: for a coalesced item it carries the `.index` that selects its own test case.
 */
export function toApiResponse(doc, token = String(doc._id)) {
  const { index } = parseToken(token);
  const base = { token: String(token), stdout: null, stderr: null, compile_output: null, time: null, memory: null, exit_code: null, exit_signal: null };

  if (doc.status === "Pending") return { ...base, status: API_STATUS.IN_QUEUE };
  if (doc.status === "Running") return { ...base, status: API_STATUS.PROCESSING };

  const result = doc.testResult;
  if (!result) {
    // Terminal but no judge result: retries exhausted or the judge failed.
    return { ...base, stderr: b64(doc.output || "Judge failed to produce a result"), status: API_STATUS.INTERNAL_ERROR };
  }

  const details = result.details || [];
  const t = details[index ?? 0] || {};
  const compileFailed = result.status === "Compilation Error";

  let status;
  if (compileFailed) {
    status = API_STATUS.COMPILE_ERROR;
  } else if (index === null) {
    // A plain single submission: the overall verdict is the verdict.
    status = JUDGE_STATUS_TO_API[result.status] || API_STATUS.INTERNAL_ERROR;
  } else if (!details[index]) {
    status = API_STATUS.INTERNAL_ERROR;
  } else {
    // A coalesced item: the overall verdict covers every case, so use this case's own.
    status = t.passed ? API_STATUS.ACCEPTED : (ERROR_TYPE_TO_API[t.errorType] || API_STATUS.INTERNAL_ERROR);
  }

  const memoryLimitHit = status.id === API_STATUS.RUNTIME_ERROR.id && (t.errorType === "memory_limit" || result.status === "Memory Limit Exceeded");
  const explained = explainRawResult({
    stdout: t.stdout ?? t.output ?? "",
    stderr: compileFailed ? "" : t.stderr || t.traceback || "",
    compile_output: compileFailed ? result.stderr || "" : "",
    status,
    // -1 where the program never ran to an exit, matching what the synchronous path reports.
    exit_code: compileFailed ? -1 : (t.exitCode ?? 0)
  }, { language: doc.language, code: doc.code, memoryLimitHit });

  return {
    ...base,
    stdout: b64(explained.stdout),
    stderr: b64(explained.stderr),
    compile_output: b64(explained.compile_output),
    status: explained.status,
    time: (Number(t.timeMs ?? result.elapsedMs) || 0) / 1000,
    memory: memoryLimitHit ? 262144 : 0,
    exit_code: explained.exit_code,
    diagnostics: explained.diagnostics
  };
}
