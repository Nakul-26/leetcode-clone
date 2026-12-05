#!/usr/bin/env node
// Exam-shaped load test for the keyed CodeAssess batch + poll flow.
// Each virtual student submits one unique program with N stdin cases in one batch,
// then polls the returned tokens until all cases finish. Every case checks its output.
//
//   npm run loadtest:batch -- --students=100 --cases=10 --ramp-seconds=30 --max-in-flight=100
//   npm run loadtest:batch -- --students=1000 --cases=10 --ramp-seconds=300 --max-in-flight=300
//
// Run only against the testing stack during an exam-free window. Student programs are
// tiny and unique per virtual student; the judge still executes them in its normal sandboxes.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { parseNginxByteCount, parseNginxDurationMs } from "./proxy-timing.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const RESULTS = process.env.LOADTEST_RESULTS_DIR || path.join(DIR, "results");

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}
loadEnvFile(path.join(DIR, ".env"));

const PROGRAMS = {
  python: { id: 71, src: (tag) => `n = int(input())\nprint(n * 2)\n# ${tag}\n` },
  cpp: { id: 54, src: (tag) => `#include <bits/stdc++.h>\nint main(){ long long n; while(std::cin >> n) std::cout << n * 2 << "\\n"; }\n// ${tag}\n` },
  java: { id: 62, src: (tag) => `import java.util.*;\npublic class Main { public static void main(String[] a) { Scanner s = new Scanner(System.in); while (s.hasNextLong()) System.out.println(s.nextLong() * 2); } }\n// ${tag}\n` }
};

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(`Usage: npm run loadtest:batch -- [options]

Runs the keyed CodeAssess batch + poll flow against the testing stack.
Options:
  --students=N          Virtual students (1..5000; default 100)
  --cases=N              Cases per student (1..20; default 10)
  --ramp-seconds=N       Arrival window (1..3600; default 30)
  --max-in-flight=N      Concurrent students (1..5000; default 100)
  --poll-ms=N            Poll interval, ms (250..10000; default 1000)
  --wait-ms=N            Long-poll GET wait, ms (0..10000; default 0/off)
  --timeout-ms=N         Per-student deadline, ms (5000..600000; default 180000)
  --time-limit-sec=N     Per-case CPU limit (default 2)
  --memory-limit-kb=N    Per-case memory limit (default 262144)
  --langs=LIST           Comma-separated python,cpp,java (default all three)
  --label=TEXT           Label stored with results (default batch-poll)`);
  process.exit(0);
}
const option = (name, fallback) => {
  const item = argv.find((arg) => arg.startsWith(`--${name}=`));
  return item ? item.slice(name.length + 3) : fallback;
};
const intOption = (name, fallback) => {
  const value = Number(option(name, fallback));
  if (!Number.isInteger(value)) throw new Error(`--${name} must be an integer`);
  return value;
};

const config = {
  students: intOption("students", 100),
  cases: intOption("cases", 10),
  rampSeconds: intOption("ramp-seconds", 30),
  maxInFlight: intOption("max-in-flight", 100),
  pollMs: intOption("poll-ms", 1000),
  waitMs: intOption("wait-ms", 0),
  timeoutMs: intOption("timeout-ms", 180000),
  timeLimitSec: Number(option("time-limit-sec", "2")),
  memoryLimitKb: intOption("memory-limit-kb", 262144),
  langs: option("langs", "python,cpp,java").split(",").filter(Boolean),
  label: option("label", "batch-poll")
};

if (config.students < 1 || config.students > 5000) throw new Error("--students must be between 1 and 5000");
if (config.cases < 1 || config.cases > 20) throw new Error("--cases must be between 1 and 20 (CodeAssess batch limit)");
if (config.rampSeconds < 1 || config.rampSeconds > 3600) throw new Error("--ramp-seconds must be between 1 and 3600");
if (config.maxInFlight < 1 || config.maxInFlight > 5000) throw new Error("--max-in-flight must be between 1 and 5000");
if (config.pollMs < 250 || config.pollMs > 10000) throw new Error("--poll-ms must be between 250 and 10000");
if (config.waitMs < 0 || config.waitMs > 10000) throw new Error("--wait-ms must be between 0 and 10000");
if (config.timeoutMs < 5000 || config.timeoutMs > 600000) throw new Error("--timeout-ms must be between 5000 and 600000");
if (!Number.isFinite(config.timeLimitSec) || config.timeLimitSec <= 0 || config.timeLimitSec > 60) throw new Error("--time-limit-sec must be >0 and <=60");
if (!Number.isInteger(config.memoryLimitKb) || config.memoryLimitKb < 1 || config.memoryLimitKb > 2097152) throw new Error("--memory-limit-kb must be between 1 and 2097152");
if (!config.langs.length || config.langs.some((lang) => !PROGRAMS[lang])) throw new Error("--langs may contain python,cpp,java");

const BASE = (process.env.LOADTEST_BASE || "https://assess.fortifyhub.net/api/codeAssess").replace(/\/$/, "");
const KEY = process.env.LOADTEST_KEY;
if (!KEY) throw new Error("LOADTEST_KEY is not set (see loadtest/README.md)");
const HEADERS = { "Content-Type": "application/json", "x-rapidapi-key": KEY };
const b64 = (value) => Buffer.from(value).toString("base64");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pct = (values, q) => values.length ? values[Math.min(values.length - 1, Math.floor(q * values.length))] : null;
async function fetchJson(url, init, deadline) {
  const remainingMs = Math.max(1, deadline - Date.now());
  const requestStartedAt = Date.now();
  let response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(remainingMs) });
  } catch (error) {
    error.requestMeta = { requestMs: Date.now() - requestStartedAt, method: init.method || "GET", path: new URL(url).pathname };
    throw error;
  }
  const meta = {
    requestMs: Date.now() - requestStartedAt,
    method: init.method || "GET",
    path: new URL(url).pathname,
    status: response.status,
    server: response.headers.get("server"),
    cfRay: response.headers.get("cf-ray"),
    via: response.headers.get("via"),
    requestId: response.headers.get("x-request-id"),
    retryAfter: response.headers.get("retry-after"),
    serverTiming: response.headers.get("server-timing"),
    proxyTiming: {
      requestMs: parseNginxDurationMs(response.headers.get("x-assessment-proxy-request-time")),
      upstreamResponseMs: parseNginxDurationMs(response.headers.get("x-assessment-upstream-response-time")),
      upstreamConnectMs: parseNginxDurationMs(response.headers.get("x-assessment-upstream-connect-time")),
      upstreamHeaderMs: parseNginxDurationMs(response.headers.get("x-assessment-upstream-header-time")),
      requestLengthBytes: parseNginxByteCount(response.headers.get("x-assessment-request-length")),
      bytesSent: parseNginxByteCount(response.headers.get("x-assessment-bytes-sent"))
    }
  };
  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`HTTP ${response.status}: ${text.slice(0, 300)}`);
    error.httpStatus = response.status;
    error.requestMeta = meta;
    throw error;
  }
  let body;
  try { body = text ? JSON.parse(text) : {}; }
  catch {
    const error = new Error(`HTTP ${response.status}: non-JSON response ${text.slice(0, 200)}`);
    error.requestMeta = meta;
    throw error;
  }
  return { body, meta };
}

async function fetchJsonWithRetry(url, init, deadline, maxAttempts = 6) {
  let retries = 0;
  for (;;) {
    try {
      return { ...(await fetchJson(url, init, deadline)), retries };
    } catch (error) {
      const status = error.httpStatus;
      const retryable = !status || [408, 425, 429, 500, 502, 503, 504].includes(status);
      const method = (init.method || "GET").toUpperCase();
      const keyedPost = method !== "POST" || Boolean(init.headers?.["Idempotency-Key"]);
      if (!retryable || !keyedPost || retries >= maxAttempts - 1 || Date.now() >= deadline) {
        error.retryCount = retries;
        throw error;
      }
      const retryAfter = Number(error.requestMeta?.retryAfter);
      const backoff = Math.min(5000, 250 * (2 ** retries));
      const delay = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(10_000, retryAfter * 1000)
        : Math.floor(backoff * (0.5 + Math.random()));
      if (Date.now() + delay >= deadline) {
        error.retryCount = retries;
        throw error;
      }
      retries++;
      await sleep(delay);
    }
  }
}

async function acquire(sem) {
  if (sem.active < sem.limit) { sem.active++; return; }
  await new Promise((resolve) => sem.waiters.push(resolve));
}
function release(sem) {
  const next = sem.waiters.shift();
  if (next) next();
  else sem.active--;
}

function sourceFor(lang, tag) { return PROGRAMS[lang].src(tag); }

function summarizeRequestError(error) {
  const cause = error?.cause;
  return {
    error: String(error?.message || error).slice(0, 400),
    name: error?.name || null,
    code: error?.code || cause?.code || null,
    ...(cause ? {
      cause: {
        name: cause.name || null,
        code: cause.code || null,
        message: String(cause.message || cause).slice(0, 300)
      }
    } : {})
  };
}

async function runStudent(index, scheduledAt, sem) {
  await sleep(Math.max(0, scheduledAt - Date.now()));
  await acquire(sem);
  const actualStart = Date.now();
  const deadline = actualStart + config.timeoutMs;
  const lang = config.langs[index % config.langs.length];
  const program = PROGRAMS[lang];
  const tag = `batch-${Date.now().toString(36)}-${index}-${Math.random().toString(36).slice(2, 8)}`;
  const values = Array.from({ length: config.cases }, () => Math.floor(Math.random() * 1_000_000));
  const submissions = values.map((n) => ({
    language_id: program.id,
    source_code: b64(sourceFor(lang, tag)),
    stdin: b64(`${n}\n`),
    cpu_time_limit: config.timeLimitSec,
    memory_limit: config.memoryLimitKb
  }));
  let postMs = null;
  let pollRequests = 0;
  const pollRequestMs = [];
  const pollServerTiming = [];
  const pollMeta = [];
  let stage = "post";
  let tokens = [];
  let postMeta = null;
  let postRetries = 0;
  let pollRetries = 0;
  const idempotencyKey = randomUUID();

  try {
    const postStart = Date.now();
    const postResult = await fetchJsonWithRetry(`${BASE}/submissions/batch?base64_encoded=true`, {
      method: "POST", headers: { ...HEADERS, "Idempotency-Key": idempotencyKey }, body: JSON.stringify({ submissions })
    }, deadline);
    postRetries = postResult.retries;
    postMeta = postResult.meta;
    postMs = postResult.meta.requestMs;
    const created = postResult.body;
    if (!Array.isArray(created) || created.length !== config.cases) {
      throw new Error(`batch POST returned ${Array.isArray(created) ? created.length : "no"} entries; expected ${config.cases}`);
    }
    const errors = created.filter((entry) => !entry?.token);
    if (errors.length) throw new Error(`batch rejected ${errors.length}/${config.cases} cases: ${JSON.stringify(errors[0]).slice(0, 200)}`);
    tokens = created.map((entry) => entry.token);
    let results = new Array(tokens.length).fill(null);
    let pending = true;
    stage = "poll";
    while (pending) {
      if (Date.now() >= deadline) throw new Error(`timed out after ${config.timeoutMs} ms while polling`);
      if (config.waitMs === 0) {
        await sleep(Math.min(config.pollMs * (0.9 + Math.random() * 0.2), Math.max(1, deadline - Date.now())));
      }
      const waitQuery = config.waitMs > 0 ? `&wait_ms=${config.waitMs}` : "";
      pollRequests++;
      const pollResult = await fetchJsonWithRetry(`${BASE}/submissions/batch?tokens=${tokens.join(",")}${waitQuery}`, {
        method: "GET", headers: HEADERS
      }, deadline);
      pollRetries += pollResult.retries;
      pollMeta.push(pollResult.meta);
      pollRequestMs.push(pollResult.meta.requestMs);
      pollServerTiming.push(pollResult.meta.serverTiming);
      const polled = pollResult.body;
      if (!Array.isArray(polled.submissions) || polled.submissions.length !== tokens.length) {
        throw new Error("batch poll response length did not match submitted tokens");
      }
      results = pollResult.body.submissions;
      pending = results.some((result) => !result || result.status?.id === 1 || result.status?.id === 2);
    }

    stage = "verify";
    const bad = [];
    results.forEach((result, caseIndex) => {
      const output = result.stdout ? Buffer.from(result.stdout, "base64").toString("utf8").trim() : "";
      if (result.status?.id !== 3 || output !== String(values[caseIndex] * 2)) {
        bad.push({ case: caseIndex, status: result.status?.id, output, error: result.stderr || result.compile_output || "wrong output" });
      }
    });
    const finishedAt = Date.now();
    return {
      index, lang, scheduledAt, startedAt: actualStart, finishedAt,
      startDelayMs: actualStart - scheduledAt, postMs, completionMs: finishedAt - actualStart,
      endToEndMs: finishedAt - scheduledAt, cases: config.cases,
      postMeta, pollMeta, pollRequestMs, pollServerTiming, ok: bad.length === 0, failureKind: bad.length ? "verdict" : undefined,
      failedCases: bad.length, unverifiedCases: 0, pollRequests,
      postRetries, pollRetries,
      ...(bad.length ? { errors: bad.slice(0, 3) } : {})
    };
  } catch (error) {
    if (stage === "post") postRetries = error.retryCount || 0;
    if (stage === "poll") pollRetries += error.retryCount || 0;
    if (stage === "post" && error.requestMeta) {
      postMeta = error.requestMeta;
      postMs = error.requestMeta.requestMs;
    }
    if (stage === "poll" && error.requestMeta) {
      pollRequestMs.push(error.requestMeta.requestMs);
      pollServerTiming.push(error.requestMeta.serverTiming);
    }
    const finishedAt = Date.now();
    const failureKind = error.httpStatus === 504 ? "gateway_timeout"
      : error.httpStatus ? "http_error"
        : error.name === "TimeoutError" ? "client_timeout" : "transport_error";
    return {
      index, lang, scheduledAt, startedAt: actualStart, finishedAt,
      startDelayMs: actualStart - scheduledAt, postMs, completionMs: finishedAt - actualStart,
      endToEndMs: finishedAt - scheduledAt, cases: config.cases,
      ok: false, failureKind, stage, failedCases: 0, unverifiedCases: config.cases, pollRequests,
      postRetries, pollRetries, idempotencyKey,
      postMeta, pollMeta, pollRequestMs, pollServerTiming, failedRequest: error.requestMeta,
      ...(tokens.length ? { tokens } : {}),
      errors: [summarizeRequestError(error)]
    };
  } finally {
    release(sem);
  }
}

const startedAt = new Date().toISOString();
const runStart = Date.now();
console.log(`batch-poll: ${config.students} students, ${config.cases} cases/student, langs=${config.langs.join(",")}`);
console.log(`arrival ramp=${config.rampSeconds}s, max in-flight=${config.maxInFlight}, poll=${config.waitMs ? `long wait ${config.waitMs}ms` : `${config.pollMs}ms interval`}, timeout=${config.timeoutMs}ms`);
console.log(`target=${BASE}; source is unique per student; each batch compiles once per API coalesced chunk`);

const sem = { active: 0, limit: config.maxInFlight, waiters: [] };
const scheduled = Array.from({ length: config.students }, (_, i) => runStudent(
  i,
  runStart + Math.floor((i * config.rampSeconds * 1000) / config.students),
  sem
));
const results = await Promise.all(scheduled);
const finishedAt = Date.now();
const durationSec = (finishedAt - runStart) / 1000;
const success = results.filter((result) => result.ok);
const latency = (field) => results.map((result) => result[field]).filter(Number.isFinite).sort((a, b) => a - b);
const pollRequestLatencies = results.flatMap((result) => result.pollRequestMs || []).sort((a, b) => a - b);
const p95 = (values) => values.length ? values[Math.min(values.length - 1, Math.floor(0.95 * values.length))] : null;
function summarizeServerTiming(headers) {
  const samples = new Map();
  for (const header of headers) {
    if (!header) continue;
    for (const metric of header.split(",")) {
      const match = metric.trim().match(/^([\w-]+);dur=([\d.]+)$/);
      if (!match) continue;
      const values = samples.get(match[1]) || [];
      values.push(Number(match[2]));
      samples.set(match[1], values);
    }
  }
  return Object.fromEntries([...samples].map(([name, values]) => {
    values.sort((a, b) => a - b);
    return [name, { samples: values.length, p50: pct(values, 0.5), p95: pct(values, 0.95) }];
  }));
}
const postServerTimingMs = summarizeServerTiming(results.map((result) => result.postMeta?.serverTiming));
const pollServerTimingMs = summarizeServerTiming(results.flatMap((result) => result.pollServerTiming || []));
const proxyTimingSamples = { post: [], poll: [] };
const httpStatusCounts = {};
const countStatus = (meta) => {
  if (!meta?.status) return;
  const status = String(meta.status);
  httpStatusCounts[status] = (httpStatusCounts[status] || 0) + 1;
};
for (const result of results) {
  if (result.postMeta) {
    proxyTimingSamples.post.push(result.postMeta.proxyTiming);
    countStatus(result.postMeta);
  }
  for (const meta of result.pollMeta || []) {
    proxyTimingSamples.poll.push(meta.proxyTiming);
    countStatus(meta);
  }
  if (result.failedRequest?.status) {
    proxyTimingSamples[result.failedRequest.method === "POST" ? "post" : "poll"]
      .push(result.failedRequest.proxyTiming);
    countStatus(result.failedRequest);
  }
}
const proxyTimingMs = Object.fromEntries(Object.entries(proxyTimingSamples).map(([phase, samples]) => {
  const fields = ["requestMs", "upstreamResponseMs", "upstreamConnectMs", "upstreamHeaderMs"];
  const timings = Object.fromEntries(fields.map((field) => {
    const values = samples.map((sample) => sample?.[field]).filter(Number.isFinite).sort((a, b) => a - b);
    return [field, { samples: values.length, p50: pct(values, 0.5), p95: pct(values, 0.95) }];
  }));
  for (const field of ["requestLengthBytes", "bytesSent"]) {
    const values = samples.map((sample) => sample?.[field]).filter(Number.isFinite).sort((a, b) => a - b);
    timings[field] = { samples: values.length, p50: pct(values, 0.5), p95: pct(values, 0.95) };
  }
  return [phase, timings];
}));
const summary = {
  students: config.students,
  successfulStudents: success.length,
  failedStudents: results.length - success.length,
  gatewayTimeoutStudents: results.filter((result) => result.failureKind === "gateway_timeout").length,
  otherTransportFailureStudents: results.filter((result) => result.failureKind && result.failureKind !== "gateway_timeout" && result.failureKind !== "verdict").length,
  verdictFailureStudents: results.filter((result) => result.failureKind === "verdict").length,
  casesPerStudent: config.cases,
  casesPassed: results.reduce((sum, result) => sum + result.cases - result.failedCases - (result.unverifiedCases || 0), 0),
  casesFailed: results.reduce((sum, result) => sum + result.failedCases, 0),
  casesUnverified: results.reduce((sum, result) => sum + (result.unverifiedCases || 0), 0),
  durationSec,
  offeredStudentsPerMin: Math.round(config.students / config.rampSeconds * 60),
  completedStudentsPerMin: Math.round(success.length / durationSec * 60),
  completedCasesPerMin: Math.round(success.length * config.cases / durationSec * 60),
  endToEndP50Ms: pct(latency("endToEndMs"), 0.5),
  endToEndP95Ms: pct(latency("endToEndMs"), 0.95),
  judgeAndPollP50Ms: pct(latency("completionMs"), 0.5),
  judgeAndPollP95Ms: pct(latency("completionMs"), 0.95),
  startDelayP95Ms: pct(latency("startDelayMs"), 0.95),
  pollRequests: results.reduce((sum, result) => sum + result.pollRequests, 0),
  postRetries: results.reduce((sum, result) => sum + (result.postRetries || 0), 0),
  pollRetries: results.reduce((sum, result) => sum + (result.pollRetries || 0), 0),
  pollRequestP50Ms: pollRequestLatencies.length ? pollRequestLatencies[Math.floor(0.5 * pollRequestLatencies.length)] : null,
  pollRequestP95Ms: p95(pollRequestLatencies),
  // These are per-POST application spans, independent of client/proxy time.
  postServerTimingMs,
  // GET spans expose query/event-wait/response-shaping separately from proxy/client latency.
  pollServerTimingMs,
  httpStatusCounts,
  proxyTimingMs,
  languages: config.langs.map((lang) => {
    const subset = results.filter((result) => result.lang === lang);
    return { lang, students: subset.length, passed: subset.filter((result) => result.ok).length, failed: subset.filter((result) => !result.ok).length };
  })
};
const failedExamples = results.filter((result) => !result.ok).slice(0, 10);
console.log(JSON.stringify(summary, null, 2));
if (failedExamples.length) console.log(`failure examples: ${JSON.stringify(failedExamples, null, 2)}`);

fs.mkdirSync(RESULTS, { recursive: true });
const file = path.join(RESULTS, `${startedAt.replace(/[:.]/g, "-")}-batch.json`);
fs.writeFileSync(file, JSON.stringify({ startedAt, base: BASE, label: config.label, config, summary, results }, null, 2));
console.log(`saved ${path.relative(process.cwd(), file)}`);
process.exitCode = summary.failedStudents ? 1 : 0;
