# Next Week: Submission Platform Performance Plan

## Goal

Improve end-to-end submission throughput and result latency across the queue, API gateway, assessment API backend, and frontend. Use the testing stack for load experiments; do not change Dokploy or production settings during the investigation. Keep student execution isolated in fresh sandbox processes with the current network, filesystem, capability, resource-limit, and cleanup controls.

## Ground rules

- Start with a reproducible baseline on the testing stack and preserve raw client and host telemetry.
- Change one variable at a time; use matched request mix, concurrency, duration, and source uniqueness for comparisons.
- Record offered, accepted, completed, failed, and ambiguous submissions; throughput alone is not a success metric.
- Report p50/p95 submission-to-result latency, gateway status counts, queue depth/age, publish confirms, retries, CPU/memory, and poll volume.
- Run sustained load only during a confirmed exam-free window. Use unique test labels, bounded runtime, CPU/memory/log caps, and verify cleanup.
- Stop or roll back a candidate if it increases 5xx/transport failures, loses accepted work, violates bounded admission, or degrades language fairness.

## Work sequence

### 1. Establish the reference path

- Trace one API code submission and one assessment submission from browser through frontend proxy, assessment API, persistence, broker, judge, result persistence, and result retrieval.
- Add a timing map using existing request IDs and submission IDs; identify which spans already exist and which are missing.
- Run a short smoke check, then one matched test-stack baseline with a representative language mix and the portal's actual batch/long-poll pattern.
- Deliverable: sequence diagram, baseline report, and a list of measured—not inferred—dominant waits.

### 2. Queue system

- Inspect RabbitMQ queue types, ready/unacked counts, consumer capacity, prefetch, publish confirms, retry/dead-letter behavior, redelivery, and queue-age visibility.
- Verify bounded admission/backpressure under an arrival burst and confirm accepted submissions remain recoverable through API and judge restarts.
- Test one queue tuning change at a time (consumer/prefetch or batching only when telemetry points to broker overhead); compare fairness and oldest-message age as well as throughput.
- Deliverable: queue health dashboard/report, failure-mode notes, and a measured configuration recommendation. Preserve per-submission artifacts, cancellation, and fallback behavior.

### 3. API gateway and request path

- Measure frontend nginx and API latency separately: connection reuse, request body/response sizes, proxy timeouts, open connections, 429/502/504 counts, and API event-loop pressure.
- Check gateway behavior during bursts and held long-poll requests; verify keep-alive and timeout settings against the actual maximum request and execution durations.
- Compare long polling with the current polling cadence using equal submission traffic; track request count and result visibility latency.
- Deliverable: bottleneck attribution and a small isolated candidate change only if gateway overhead or connection handling is measured as material.

The frontend nginx `/api/` location now emits proxy request, upstream response/connect/header
timing, request length, and response byte-count headers. The batch load runner retains and
summarizes these for POST and poll requests, and counts HTTP statuses. These measurements require
redeploying the testing API and frontend; no timeout or connection behavior was changed.

### 4. Assessment API backend

- Profile Mongo query count/latency, Redis operations, event-loop delay, serialization, and per-request CPU on submission, batch retrieval, and result write paths.
- Review idempotency and ambiguous POST recovery, quota/admission behavior, cancellation, and result persistence under duplicate/retry scenarios.
- Run focused tests for the hottest measured code path before any load comparison.
- Deliverable: ranked backend changes with expected impact, compatibility notes, and regression evidence.

## Current implementation checkpoint (2026-12-01)

The keyed CodeAssess batch POST now adds `Server-Timing` spans without changing response JSON:

- Admission, per-group Mongo row creation, Rabbit connection setup, first-time topology
  declaration, queue assertion/depth check, publisher confirmation, and total enqueue.
- The batch result GET already reports query, event-wait, and response-shaping spans. The load
  runner now summarizes POST and GET application spans as p50/p95 and retains raw headers,
  including response headers from failed HTTP requests. These spans exclude proxy and client time.
  Per-group POST times are summed; batch groups are currently enqueued serially, so those sums
  represent the sequential work performed for that request.

The focused CodeAssess batch integration suite passed 18/18 in an isolated worktree. The code is
on testing `main`; wait for the test stack to update before running the mixed-language batch
baseline and using the spans to
decide whether Mongo row creation, Rabbit topology/depth RPCs, or publisher confirms merit
optimization. Keep the queue-depth check and backpressure behavior until a matched isolated
comparison shows a safe alternative.

The deploy2/deploy4 test judges were read-only checked healthy on 2026-12-01. The prior 3-student
smoke passed all 6 cases, but its Java completion tail was about 21s and its tiny sample is not a
capacity result. A 12-hour exam-free window was confirmed for this work session; use only the
testing stack and retain live resource sampling for the next sustained test.

The admin dashboard now receives optional private RabbitMQ management telemetry for ready and
unacknowledged messages, queue type, consumer count, and consumer capacity. The read is restricted
to private broker hosts, has a 1.2-second timeout, and does not return credentials. Existing AMQP
depth checks remain the fallback; publishing, admission, queue limits, and retry behavior are
unchanged. Focused tests passed for management metrics and bounded admission/backpressure (12/12),
dashboard rendering (2/2), and nginx timing parsing (3/3). API JavaScript syntax checks passed and
the frontend production build completed. The build still reports the existing 4.05 MB InterviewRoom
bundle. No deployment or live-stack load was done in this implementation pass.

Next, redeploy the testing API and frontend to activate these metrics. Verify queue metrics in the
admin dashboard, then run matched mixed-language traffic with bounded runtime, resource caps, and
live samplers. Do not tune queue topology, prefetch, or worker counts until measurements identify
broker or consumer saturation.

### 5. Frontend result experience

- Measure time from submit click to accepted response and from completed result persistence to visible result; count network requests and rerenders during batch status updates.
- Verify the UI handles pending, partial, completed, transient retrieval failures, and retry/backoff without duplicate submissions.
- Reduce avoidable polling/render work only when the browser trace or network counters show it contributes materially.
- Deliverable: a short frontend change proposal with measured request/interaction improvement and a manual verification checklist.

### 6. Final matched comparison

- Re-run the baseline and each viable candidate with the same load shape and telemetry. Include Python, C++, and Java traffic, and compare both isolated and mixed-language outcomes.
- Summarize throughput, p50/p95, failure counts, queue behavior, CPU/memory, and cleanup. Keep raw outputs with the report.
- Recommend rollout or rollback based on the evidence; deployment remains a separate operator action.

## Work started: end-to-end trace and first change

### Request path traced

```mermaid
sequenceDiagram
  participant B as Browser
  participant N as Frontend nginx
  participant A as Assessment API
  participant M as MongoDB
  participant Q as RabbitMQ
  participant J as Go judge
  participant R as Redis completion events
  B->>N: POST /api/v1/submissions
  N->>A: same-origin proxy
  A->>A: auth, attempt/problem validation, quotas
  A->>M: create Pending submission
  A->>Q: durable publish + publisher confirm
  A-->>B: 202 + submission id
  Q->>J: deliver submission
  J->>J: acquire sandbox; compile/run in fresh student process
  J->>M: persist terminal result
  J->>R: publish completion id
  B->>N: GET /api/v1/submissions/:id?wait_ms=10000
  N->>A: wait request; nginx read timeout is 90s
  A->>R: watch result id; 5s Mongo fallback while pending
  R-->>A: wake on result event
  A->>M: read authorized result
  A-->>B: same submission response shape
```

The external CodeAssess batch path decodes and coalesces each request, writes an ad-hoc submission row per group, confirms the RabbitMQ publish, and returns one token per test case. The exam portal currently uses this keyed batch path. The `/api/v1/submissions` browser route is a separate in-repo client path; keep its telemetry distinct from CodeAssess results. CodeAssess batch result retrieval already supports `wait_ms`.

### Findings from existing measurements

- The 2026-11-29 matched run delivered only about 917 fully verified students/min at 5,000 offered/min, with p50/p95 end-to-end result times of 64.9/124.7s.
- Recomputed from raw judge `/stats`, mean publish-to-judge-delivery age was 54.9s on deploy2 and 55.3s on deploy4. The 2026-11-29 judge histogram could not resolve queue p50/p95 because its final bucket began above 5s; the bucket bounds now extend to 300s for the next run.
- API batch POST `Server-Timing` enqueue was 2.72/4.77s p50/p95, including DB row creation and RabbitMQ assertion/publisher confirm. It does not yet split Mongo creation from broker publish/confirm.
- The queue reached 2,349 ready messages while both shared hosts were CPU pressured. Available memory and tunnel request-error deltas did not point to RAM or tunnel caps. Raising queue capacity alone would extend waits, not add judge service capacity.
- The exam workspace previously polled each active code submission every 2s using `setInterval`; slow responses could overlap. The workspace now uses one abortable event-backed long poll at a time, with safe GET retry/backoff. The authenticated submission GET accepts `wait_ms=0..10000`, preserves the response shape and ownership checks, wakes from the existing Redis event, falls back to a Mongo check every 5s, and cancels the watcher when the client disconnects.

### Verification and remaining measurement

- Submission API integration tests: 14 passed, including event wake-up and wait parameter validation.
- Frontend production bundle completed successfully. The existing all-frontend Vitest run did not finish within the bounded attempt and was stopped; it emitted no test result. The build reports an existing 4.05 MB InterviewRoom chunk, which is unrelated to the submission status loop and should be evaluated in the frontend workstream.
- At this 2026-12-01 checkpoint, no sustained testing-stack traffic had been started. The follow-up measurements are recorded below.
- Queue work next: collect per-language queue-age percentiles with the expanded histogram and evaluate fairness/head-of-line effects before changing queue topology, prefetch, or worker counts. Add separate Mongo-create and RabbitMQ-confirm timing before tuning API enqueue.

### Redeploy verification and batch measurements (2026-12-02)

- Testing services were healthy after redeploying commit `8b092ad`. The matched stdin mixed profile passed 3,786/3,786 requests at x40 and 3,064/3,064 at x80, with no gateway or transport errors. Throughput and p95 were within 3% of the earlier same-day run; x80 still delivered less throughput and higher latency than x40. Raw results and point samples are in `loadtest/results/queue-gateway-8b092ad/`.
- The actual keyed batch endpoint was tested with 200 students/min under both 1-second polling and 10-second event-backed long polling. Long polling cut result p95 from 2.66s to 1.58s and reduced GET count from 216 to 200, with all 4,000 test cases passing.
- Long-poll arrivals then ramped to 1,000 and 2,500 students/min, each for a 60-second arrival window with 10 cases/student. All 35,000 cases passed and no HTTP errors occurred. At 2,500/min, all students drained in 119s with result p50/p95 of 33.5/56.0s; the Rabbit bulk queue peaked at 887 ready messages (limit 5,000) and drained. Available memory remained above 6.6 GiB on deploy2 and 9.9 GiB on deploy4. CPU `some avg10` reached about 80% and 64%, so the ramp was not increased further on the shared hosts. Compiler fallbacks and outstanding jobs returned to zero.
- At 2,500/min, publish-confirm p95 was 46.7ms and measured `enqueue` p95 167ms, while the frontend proxy's upstream-header p95 was 6.09s. The request path before the measured controller/enqueue stages remains unexplained. The older 5,000/min raw run had Cloudflare-served 502/504 responses on both POST and GET; 504 request time clustered near 60.5s and 502 near 24.7s. This identifies who returned the gateway response, not whether the trigger was API processing, the tunnel, or shared-host CPU.
- Proxy timing data did not include usable upstream-response duration, and the `$bytes_sent` response header parsed as zero despite non-empty JSON. Treat those two values as unavailable until corrected; client request time, upstream-header time, and API spans remain useful.
- New API `Server-Timing` spans now measure JSON body receive/parse and controller preparation, separating them from API-key auth, admission, row creation, and broker publish. The standalone middleware test and ESLint pass. The focused Mongo-backed API integration suite did not reach its tests locally because MongoMemoryServer attempted to download a 734 MB binary and exceeded the 10s setup hook. GitHub Actions run `47022758827` passed the backend suite and lint, including the new controller header assertions. These spans require one more testing API redeploy before they can explain the 2,500/min timing gap.
- The deployed queue metrics were checked through RabbitMQ's testing broker CLI and judge stats; the authenticated admin dashboard itself has not yet been visually verified. No topology, prefetch, worker, or Dokploy settings changed. Production was untouched.

### Post-redeploy 5,000/min batch check (2026-12-03)

- After the API redeploy, a 3-student/6-case smoke passed and confirmed the body-parse and controller-preparation timing headers. The bounded 5,000 students/min, 60-second arrival run then returned 2,857/5,000 batches within its original completion window (28,570 cases passed, zero wrong verdicts). Run duration was 198s; completed throughput over that full ramp-and-drain interval was 865 students/min, with result p50/p95 66.4/127.3s. This is a burst test, not sustainable 5,000/min capacity.
- Initial client failures were 279 POST 502, 640 POST 504, 4 POST transport errors; polling had 327 HTTP 502, 824 HTTP 504, and 69 transport errors. The 5xx responses identified Cloudflare as responder. There were 2,070 total HTTP 502/504 responses and 73 transport failures. The 1,220 students whose POST returned 201 but whose polling failed were recovered afterward: all 12,200 tokens were terminal Accepted, with 610 recovery GETs, all HTTP 200. The remaining 923 failed POSTs have no token and remain ambiguous; do not retry them automatically.
- For successful POSTs (n=4,077), API timing p95 was 0.4ms body parse, 0.1ms controller preparation, 20ms auth, 25ms row creation, 40ms publisher confirm, and 209ms total enqueue. For successful GETs (n=14,285), auth p95 was 33ms, query p95 144ms, and event wait p95 10.04s. Client/proxy request p95 was 61.0s POST and 20.6s GET. Thus Mongo creation and publish confirms do not account for the long successful request tails. Host CPU pressure reached roughly 78-79% `some avg10` on deploy2 and 54-62% on deploy4, with no CPU `full` pressure; memory stayed available. Queue depth drained to zero and hosts returned to low pressure after the run.
- These results confirm gateway failure under this 5,000/min burst but do not prove the exact initiating hop. Cloudflare's error response and host CPU contention are observed; tunnel failure, API event-loop starvation, API container scheduling delay, or another shared-host workload are not yet independently separated. API request-total timing was therefore added to the batch POST/GET `Server-Timing` response for the next run, spanning API middleware through just before JSON response send. Compare this with nginx upstream-header and client timings. Existing local Vitest startup is blocked by Windows `spawn EPERM`; changed files pass ESLint, and CI must run the integration assertion.
- Raw batch: `loadtest/results/queue-gateway-8b092ad/2026-12-03T03-35-58-871Z-batch.json`; recovered accepted tokens: `loadtest/results/queue-gateway-8b092ad/2026-12-03T03-42-44-901Z-recovery.json`.

### Ingress and limiter diagnosis for that burst

- The load runner sends all virtual students from one client process and therefore one public egress IP (unless the client network applies outbound proxying). This was not enough to trigger an application IP limiter: `/api/codeAssess` is explicitly exempt from the shared per-IP Express limiter, API-key admission is per key, and the client and frontend logs recorded zero HTTP 429 responses.
- Read-only deploy2 logs correlate individual failed tokens with frontend Nginx responses. A sampled client 504 token appears in Nginx with status 504; its error log says `upstream timed out ... while connecting to upstream`. A sampled client 502 token appears with status 502; Nginx logged `recv() failed (104: Connection reset by peer) while reading response header from upstream`. Across the window, Nginx recorded 1,405 upstream-connect timeouts and 606 upstream connection resets; it recorded zero connection-refused and DNS errors. Nginx access logs contained 617 status 502, 1,486 status 504, and zero status 429. The Nginx default `proxy_connect_timeout` is 60 seconds, consistent with the observed roughly 60-second 504s.
- The requests in these correlated failures passed Cloudflare and the college-host tunnel far enough to reach the frontend container. `cloudflared` was active and had no warning-level journal entries in the interval. `Server: cloudflare` and `CF-Ray` identify the public edge path; they do not mean Cloudflare blocked these requests. These logs point to the internal frontend-Nginx-to-assessment-API hop: Nginx could not connect to the API for the 504s, and the API-side TCP connection reset for the sampled 502s. College-network blocking is not supported by this evidence. The underlying reason the API listener/reset behavior degrades under peak load still needs attribution (API container scheduling/CPU, accept backlog/connection churn, or process pressure).
- A likely contributor is now visible in the code path: the frontend proxies each API request over HTTP/1.1 but has no upstream keepalive pool, so Nginx's default `Connection: close` applies; the API calls `server.listen` without a backlog argument, leaving Node's Linux default pending-connection backlog of 511. We did not collect listen-overflow counters during the burst, so backlog saturation itself is not yet proven. The frontend candidate uses dynamic Docker DNS (`resolve` in an Nginx shared upstream zone), an idle keepalive pool of 32 per worker, and clears the upstream `Connection` header. It preserves the current API alias and WebSocket route. A temporary network-isolated Nginx 1.27.5 container with CPU/memory/PID caps validated the config via `nginx -t` and was auto-removed; the testing result is recorded below.

### Keepalive candidate at 2,500/min (2026-12-03)

- After redeploying the API timing and Nginx keepalive changes, the three-language smoke passed 6/6 cases and exposed the new `request_total` span. The matched 2,500 students/min, 60-second mixed batch passed all 25,000 cases with no HTTP, transport, or verdict failures. Compared with the 2026-12-02 run at the same offered rate and duration, p50 improved from 33.5s to 27.5s, p95 from 56.0s to 50.5s, total drain from 119.4s to 114.8s, and measured completed throughput from 1,256 to 1,306 students/min. This is a positive candidate result; it does not establish 5,000/min capacity. Nginx recorded zero upstream-connect timeouts, upstream resets, or 429s during this run. Its successful proxy connect-time p95 was 0ms. RabbitMQ queues were empty afterward, and the API had no restart or OOM. The late post-run snapshot showed CPU `some avg10` 0.39%, `full` 0%, and 7.99 GB available memory; the in-run sampler did not produce valid samples, so these are recovery values, not peak pressure.
- The request timing exposed the next dominant wait: POST `request_total` p50/p95 was 8.0/16.3s, almost entirely in the RabbitMQ `assertQueue` span at 7.8/16.3s. Publisher-confirm p95 was 116ms; row-create p95 265ms; body-parse p95 0.7ms. The previous matched run's `assertQueue` p95 was 106ms. GET query p95 was 422ms and the expected long-poll wait p95 was 10.0s. `assertQueue` both declares the same durable queue and returns a non-atomic ready-count snapshot, and every publish performed that request/response RPC on the shared confirm channel. Concurrent AMQP RPCs serialize there, so identical assertions accumulated a large wait.
- A follow-up API change now coalesces the in-flight DLX/DLQ setup and declares each work queue once per confirm channel. It removes the per-publish ready-count check and relies on the already-deployed RabbitMQ `max-length=5000, overflow=reject-publish` policy plus publisher NACK mapping for authoritative backpressure. This keeps the queue hard-bounded and retains confirmed publish, per-submission artifacts, and existing error/refund behavior. Targeted `evaluation.service` tests pass 5/5, ESLint and JavaScript syntax checks pass. It is not yet deployed or load-tested.

Next: CI this API change and redeploy testing. Repeat the bounded 2,500/min mixed batch, capture valid live CPU/memory and listen-overflow samples, verify queue-full NACK still returns overload with no lost accepted work, and compare `queueAssertMs`, enqueue p95, overall p95, and throughput. If the run remains clean and reduces the Rabbit RPC wait, proceed to one bounded 5,000/min comparison. Do not increase the API listen backlog until telemetry shows actual listen-queue overflow; a larger backlog can defer errors without increasing service capacity.

## Exit criteria

- Every accepted submission is accounted for as completed or explicitly pending; no silent loss.
- Gateway errors and transport failures are reported separately from judge verdicts.
- Candidate improves a defined latency or throughput measure without unacceptable failure, fairness, or security regression.
- Queue bounds, sandbox isolation, per-submission artifacts, cancellation, fallback, and cleanup remain intact.
