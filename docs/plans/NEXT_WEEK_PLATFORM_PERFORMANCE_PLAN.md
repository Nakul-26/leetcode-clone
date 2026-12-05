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
- The requests in these correlated failures passed Cloudflare and the college-host tunnel far enough to reach frontend Nginx. `Server: cloudflare` and `CF-Ray` identify the public edge path; they do not mean Cloudflare blocked these requests. The internal frontend-Nginx-to-assessment-API hop returned the errors. The 2026-12-03 repeat below ties most 504s to API TCP-connect timeouts and finds API-container listen overflow counters. College-network blocking is not supported by this evidence.
- Node's listener used the Linux default pending-connection backlog of 511. The API container's `somaxconn` is 4,096. The API network namespace reported cumulative `ListenOverflows=37,613` and `ListenDrops=37,613` after the 5,000/min run. I did not save API-namespace counters before that run, so this is strong backlog evidence but not an exact per-run counter delta. The frontend candidate uses dynamic Docker DNS (`resolve` in an Nginx shared upstream zone), an idle keepalive pool of 32 per worker, and clears the upstream `Connection` header. It preserves the API alias and WebSocket route; it passed a bounded Nginx syntax check and was load-tested below.

### Keepalive candidate at 2,500/min (2026-12-03)

- After redeploying the API timing and Nginx keepalive changes, the smoke passed 6/6 cases. The matched 2,500 students/min, 60-second mixed batch passed all 25,000 cases with no failures. Compared with the 2026-12-02 run at the same offered rate and duration, p50 improved from 33.5s to 27.5s, p95 from 56.0s to 50.5s, drain from 119.4s to 114.8s, and completed throughput from 1,256 to 1,306/min. This did not establish 5,000/min capacity. Raw result: `loadtest/results/queue-gateway-8b092ad/2026-12-03T08-44-20-175Z-batch.json`.
- The request timing exposed the RabbitMQ bottleneck: POST `request_total` p50/p95 was 8.0/16.3s, almost entirely in `assertQueue` at 7.8/16.3s. A follow-up API change coalesces in-flight DLX/DLQ setup and declares each work queue once per confirm channel. It removes the per-publish ready-count RPC and relies on RabbitMQ's existing `max-length=5000, overflow=reject-publish` policy plus publisher NACK mapping for authoritative backpressure. Publisher confirms, per-submission artifacts, and existing error/refund behavior remain. It was pushed in `24c52ab` and deployed before the tests below.
- Two matched 2,500/min repeats passed all 25,000 cases each. Both reported `queueAssertMs` p50/p95 0ms and publisher-confirm p95 about 0.51s. Completed throughput was 1,323/min and 1,294/min, with p50 28.5s and 28.4s and p95 54.7s and 55.1s. Against the preceding 1,306/min, 27.5s p50, 50.5s p95 run, this is no reliable end-to-end throughput gain; the targeted Rabbit RPC wait is removed. Raw runs: `loadtest/results/queue-assert-optimization-20261203/2026-12-03T09-31-26-696Z-batch.json` and `2026-12-03T09-35-58-037Z-batch.json`.

- The 5,000 students/min, 60-second mixed burst completed in 192.6s. In the client window, 2,688/5,000 students returned results (26,880 cases passed; zero wrong verdicts); 2,312 client flows ended in gateway/transport errors. The post-run database aggregate found exactly 4,118 load-test ad-hoc rows, all `Success`: 4,118 POSTs were accepted and completed, while 882 failed POSTs created no rows. Of those accepted POSTs, 1,430 students had a failed poll; a safe GET-only recovery queried their 14,300 tokens and all returned Accepted. Thus accepted work was not lost, but the 882 failed POSTs remain actual submission failures. The client recorded 703 POST 504s, 179 POST 502s, 1,109 poll 504s, 316 poll 502s, and 5 poll transport failures; no POST was retried.
- For that exact window, deploy2 Nginx logged 1,812 status 504s and 495 status 502s, with zero 429s. Its error log had 1,752 upstream timeouts while connecting to the API, 60 upstream response-header timeouts, and 497 upstream connection resets. Successful POSTs had API `request_total` p95 1.41s but Nginx upstream-header p95 54.35s; `queueAssertMs` stayed 0 and publisher-confirm p95 was 513ms. Rabbit queues drained to zero; API health returned 200; API logs showed no Mongo/Rabbit/connection errors; both judges had zero compiler fallbacks and zero outstanding compiler requests. API-container memory peaked at about 179 MiB of 1 GiB; deploy2 available memory bottomed near 6.0 GiB, deploy4 near 10.2 GiB. CPU `some avg10` peaked at 80.9% on deploy2 and 64.2% on deploy4, with no CPU `full` pressure. Host listen-overflow counters remained zero. Raw batch, recovery, host samples, judge snapshots, and gateway logs are under `loadtest/results/queue-assert-optimization-20261203/`.
- Nginx's upstream-connect failures and the API namespace's listen-overflow counters identify the immediate failure point: the API listener's pending accept queue filled during the burst. The source now sets Node's listen backlog to 4,096, matching the API container's existing `somaxconn`; this adds no environment variable and does not alter sandbox or queue behavior. Syntax/lint checks and a Node listener smoke pass. This backlog change is not yet deployed or load-tested.

### Listener-backlog redeploy repeat (2026-12-05)

- The testing API restarted on the new image at 03:49:57Z with `somaxconn=4096`; the API listener backlog change was active. The API is one Node process (`node src/server.js`), not a PM2 cluster. The deployed frontend Nginx upstream has keepalive enabled (`keepalive 32`, HTTP/1.1, empty `Connection` header).
- Repeated the same bounded mixed burst: 5,000 unique students scheduled evenly across 60 seconds (83.3 POST attempts/s during the ramp), 10 cases each, max 5,000 in flight, 1-second client interval setting with event-backed `wait_ms=10000` long polls, 180-second per-student deadline, Python/C++/Java evenly divided. This generated 12,995 poll requests in addition to 5,000 POST attempts: 17,995 total HTTP attempts over 227.2 seconds, about 79/s averaged across ramp and drain. Polls were repeated immediately after each 10-second long-poll response while pending.
- The client got results for 2,358/5,000 students in its window (23,580 cases passed; zero wrong verdicts). End-to-end p50/p95 was 91.0/145.8s and completed throughput over ramp plus drain was 623 students/min. Client failures split into 1,171 POST 504s, 52 POST transport errors, 1,346 poll 504s, 72 poll transport errors, and 1 poll deadline timeout. Of 3,777 POSTs with a received 201 response, 1,419 later had a poll flow fail.
- A read-only Mongo aggregate over the run interval found 4,948 ad-hoc rows, all `Success`: 1,171 POSTs that returned 504 had in fact been accepted and completed, but the client never received tokens for them; 52 transport-failed POSTs created no rows. No POST was retried. A GET-only recovery queried the 14,190 tokens from failed-poll flows: 710 requests, all HTTP 200, all tokens terminal Accepted, zero unresolved. Thus 52 batches (520 cases) were not accepted; 1,171 additional completed batches were hidden from callers by lost POST responses; and 1,419 accepted batches had transiently hidden results until GET recovery.
- This repeat did **not** record API-container listen overflows/drops (0/0 after the run; the pre-run counters in the freshly restarted namespace were also 0/0). Deploy2 frontend Nginx recorded 2,517 upstream timeouts while waiting for response headers and zero upstream-connect timeouts in the exact run window; API logs recorded 2,516 client-closed batch requests, matching those timeouts. The listener backlog is no longer the observed failure point. The immediate failure is that the API does not return response headers before Nginx's 90-second read timeout. The edge identifies its response as Cloudflare because traffic passes through it; Nginx logs show the internal Nginx-to-API request timed out while waiting for the API response.
- Successful POST API `request_total` p50/p95 was 0.47/5.40s, versus Nginx upstream-header p50/p95 2.01/53.50s. For 297 of the 3,777 successful POSTs, Nginx upstream-header time exceeded 30s while the API's own `request_total` was under 10s. Within successful API timings, key authentication and submission creation each reached 2.63s p95; publisher-confirm reached 646ms p95. Successful poll `submission_query` reached 5.93s p95, and the expected event wait was 10.04s p95. These timings show significant API-path delay, but they do not identify whether it is event-loop scheduling, Mongo connection-pool waiting, Redis/auth I/O, or another shared-host workload. Event-loop lag was not instrumented, so do not attribute the remaining delay to Node CPU alone.
- Host facts: each machine exposed 12 logical CPUs and about 14-15 GiB RAM. Deploy2 is AMD Ryzen 5 8500G (6 cores/12 threads); deploy4 is Intel Core i7-8700 (6 cores/12 threads). During this run, sampled CPU PSI `some avg10` peaked at 80.8% on deploy2 and 65.5% on deploy4; `full avg10` stayed 0. Available memory bottomed at about 6.0 GiB and 9.9 GiB respectively. Sampled Docker CPU maxima on deploy2 were API 77.4%, Mongo 54.0%, RabbitMQ 57.2%, local Go judge 12.8%; deploy4's testing Go judge peaked at 16.5%. These are 5-second samples and omit short peaks; they show host scheduling pressure, not a single fully saturated service. The sampler did not include the dynamically named language sandbox containers, so it does not attribute all execution CPU. RabbitMQ queues drained to 0 ready/0 unacked after the run. No event-loop-lag measurement was available.
- Raw artifacts: `loadtest/results/2026-12-05T04-00-29-002Z-batch.json`, `loadtest/results/api-backlog-4096-20261205/2026-12-05T04-00-29-002Z-recovery.json`, and `loadtest/results/api-backlog-4096-20261205/deploy{2,4}-samples.jsonl`.

Next: instrument Node event-loop delay/utilization and Mongo wait/operation timing on the testing API, plus include all sandbox containers in CPU sampling. Then repeat the bounded load test. Separately, add a client request/idempotency key to batch POSTs so a timed-out response can be safely retried or looked up without duplicate submissions; keep GET retry/backoff and never blindly repeat a non-idempotent POST. Do not increase the listener backlog or judge limits again based only on this result. A passing reliability test requires each POST to return tokens or an explicit pre-acceptance rejection, every accepted token to become terminal, zero gateway/transport failures, and clean queue recovery.

### Deploy4-only diagnostic (2026-12-05)

- During the approved testing-only isolation run, gracefully stopped only the deploy2 testing judge; kept the testing API, MongoDB, Redis, RabbitMQ, Nginx and both production judges untouched. Offered 5,000 unique mixed Python/C++/Java students over 60 seconds, 10 stdin cases each, max 5,000 in flight, `wait_ms=10000`, and 600-second student deadlines.
- 4,980 POSTs returned 201 and Mongo showed exactly 4,980 matching ad-hoc rows, all `Success`; the other 20 POST transport failures created no row. The 4,980 accepted batches all passed their 49,800 cases. The client saw 4,796 results in 480.5s (599/min), p50/p95 198.2/393.9s. 184 poll transport failures affected 1,840 tokens; a GET-only recovery returned all as terminal Accepted (92/92 HTTP 200), unresolved 0. No HTTP 502/504 occurred.
- API stayed responsive with deploy2 CPU PSI `some avg10` max 6.7%, POST API `request_total` p95 34.5ms, Nginx proxy-request p95 78ms, and Nginx upstream-header p95 47ms. The sampled bulk queue peaked at 4,175 ready plus at most 24 unacked, then drained to 0 ready/0 unacked after deploy2's testing judge was restored. Deploy4 PSI `some avg10` peaked at 63.85% (`full` 0), with at least 10.02GiB memory available; its test Java sandbox peaked at 94.78% of its one-core quota. Deploy4 judge counters rose by 4,980 jobs and 1,661 Java service compiles, with zero fallbacks.
- This supports (but does not prove sole causation for) the hypothesis that local judge work on deploy2 contributed to earlier API/gateway contention: the API remained fast without its local testing judge, while queue wait/p95 increased with one execution host. This diagnostic is not a throughput comparison. Both testing judges were healthy after the run; queue empty; temporary sampler processes/files removed. No Dokploy setting or production service was changed.
- Full report and raw artifacts: `loadtest/results/deploy4-only-20261205T1015IST/deploy4-only-report.md` and the files in that directory; client results: `loadtest/results/2026-12-05T04-45-57-090Z-batch.json`.

That deploy4-only diagnostic led to the aggregate testing CPU budget and API pressure instrumentation recorded below. The next comparison keeps both hosts in service and varies judge worker concurrency under fixed host CPU quotas.

### Aggregate testing CPU budget and API pressure telemetry (implemented; worker comparison in progress)

- Added opt-in `JUDGE_SANDBOX_CGROUP_PARENT` support to the testing Go judge, sandboxes, and resident Java compiler. The judge and Docker guard receive the same parent, and the guard rejects any different parent. Empty remains the default, so existing deployments are unchanged; individual CPU, memory, process, network, root-filesystem, and capability limits remain in force.
- Added bounded 30-second API log samples for Node event-loop delay/utilization and Mongo native-client/Mongoose connection checkout waits and failures. This avoids a public metrics endpoint and adds no Dokploy setting.
- Both testing hosts use Linux cgroup v2 with the systemd Docker driver. The persistent `judge-testing.slice` is active at 600% on deploy2 and 800% on deploy4. The testing judges, Java compiler containers, and sampled language sandboxes all report that parent. Production judges remain outside it.
- Targeted Go tests passed for pool configuration, Java compiler configuration, and Docker guard. The two Mongo telemetry unit tests use Node's built-in test runner, so they run without the API suite's MongoDB/Redis/Rabbit setup. The normal Vitest suite still hits this Windows host's symlink/download environment constraints; those were not caused by this change.

#### Capped mixed baseline at current worker count (2026-12-05)

- With `JUDGE_WORKER_CONCURRENCY=24` on both judges, offered 2,500 unique mixed-language batches over 60 seconds, 10 stdin cases each, max 2,500 in flight, event-backed `wait_ms=10000`, and a 600-second student deadline. The test ran for 187.2 seconds end to end. All 2,500 batches returned successfully; all 25,000 cases passed, with zero gateway/transport failures, verdict failures, or HTTP errors. Completed throughput across the full run was 801 students/min. Result p50/p95 was 64.9/121.8 seconds.
- POST `request_total` p50/p95 was 9/28.6ms, publisher-confirm p95 15.4ms, and Mongo checkout wait p95 was at most 1ms with zero failures. A sampled API interval showed event-loop delay p95 21.3ms, max 32.4ms, and utilization 25.3%. This points to judge/CPU capacity and queueing, not API/Mongo admission, as the main latency source in this run.
- A queue sample during the run showed 503 ready and 48 unacknowledged bulk messages. At completion the bulk and fast queues were empty; the two judges accounted for 1,269 + 1,231 = 2,500 judged submissions. Both had zero Java compiler fallbacks, outstanding compiles, and waiting admissions.
- During the captured host-sampling intervals, deploy2 CPU PSI `some avg10` peaked at 86.52%, available memory stayed at or above 6.37 GiB, and the testing slice used an average 5.45 CPU cores against its six-core quota. Deploy4 peaked at 85.87% CPU PSI, retained at least 9.90 GiB, and used an average 7.16 cores against its eight-core quota. Both slices recorded CPU throttling. The samplers began after the load ramp started, so these are sampled-window maxima/minima, not whole-run extrema.
- Raw client results and host samples: `loadtest/results/aggregate-cgroup-20261205/2026-12-05T07-22-13-416Z-batch.json`, `deploy2-host.txt`, and `deploy4-host.txt`.

#### Worker concurrency comparison: 6/8 vs 24/24 (2026-12-05)

- With the host CPU quotas unchanged at 600%/800%, setting `JUDGE_WORKER_CONCURRENCY=6` on deploy2 and `=8` on deploy4 improved the matched 2,500/min mixed batch run: 2,500/2,500 batches and all 25,000 cases passed with zero HTTP, transport, or verdict failures. Duration fell from 187.2s to 144.0s, completed throughput rose from 801 to 1,042 batches/min (+30.1%), and result p50/p95 fell from 64.9/121.8s to 43.3/79.5s.
- During the 6/8 run, the bulk queue peaked at 1,408 ready and 14 unacknowledged, then drained to zero. Sampled CPU PSI `some avg10` peaked at 29.71% on deploy2 and 27.05% on deploy4; `full` stayed at zero. Minimum available memory was 7.13/10.17 GiB. The testing slice averaged 5.55/7.54 CPU cores of the 6/8 quota. Both judges ended healthy with zero Java compiler fallbacks, outstanding compiles, and waiting admissions.
- API POST `request_total` p95 was 14.7ms, publisher-confirm p95 7.9ms, and poll `submission_query` p95 9ms. By language, Python/C++/Java result p50/p95 was 42.5/79.0s, 43.2/79.4s, and 44.1/80.3s. Read-only database aggregation found 834/833/833 accepted rows, all successful. Recorded per-case sandbox CPU summed to 188.9s Python, 57.6s C++, and 1,103.9s Java; this includes runner overhead.
- Judge `/stats` before/after snapshots provide per-language queue, acquire, prepare, compile, execute, result-store, and reset/release histograms. Their percentiles are fixed-bucket ranges. The previous 24/24 run did not save judge snapshots, so stage percentile changes against 24/24 cannot be reconstructed. Full 6/8 stage breakdown, raw results, snapshots, and host samples: `loadtest/results/worker-concurrency-20261205/worker-6-8/`.
- This is a strong improvement over 24/24, but not proof of optimal worker count; the matched 8/12 comparison below did not improve it.

#### Worker concurrency comparison: 8/12 vs 6/8 (2026-12-05)

- With the same host CPU quotas (deploy2 600%, deploy4 800%), offered rate (2,500 batches/min over 60 seconds), mixed Python/C++/Java workload, ten cases per batch, long polling, and 2,500 max in flight, the 8/12 run completed all 2,500 batches and 25,000 cases with zero HTTP, transport, or verdict failures. It drained in 177.8s at 844 batches/min; result p50/p95 was 59.7/112.1s.
- Against the matched 6/8 run (144.0s, 1,042/min, p50/p95 43.3/79.5s), 8/12 was 19.0% lower in completed throughput, 38.0% worse at p50, and 41.0% worse at p95. Per-language p50/p95 for 8/12: Python 58.9/111.2s, C++ 59.7/112.1s, Java 60.8/113.0s. All three languages completed their expected 834/833/833 batches.
- The 8/12 run returned 2,500 POST 201s and 15,894 poll 200s. POST request p95 was 17.1ms and publisher-confirm p95 9.4ms; poll query p95 was 11ms. Both judges ended with zero Java compiler fallbacks, outstanding compiles, and waiting admissions. Their stage deltas recorded 833 C++ compiles at an average 1.12s and 833 Java compiles at an average 149ms across the hosts; Java compiler queues remained short (under 1ms average). The main increased time was in execution and queue age, rather than API admission or Java compiler admission.
- The bulk queue peaked at 1,638 ready and 20 unacknowledged and drained to zero. In-window sampled CPU PSI `some avg10` peaked at 43.05% on deploy2 and 54.9% on deploy4; PSI `full` remained zero. Minimum available memory was 6.86/10.22 GiB. Testing-slice CPU use averaged 5.96/7.97 cores against the unchanged six/eight-core quotas, with quota throttling on both. The increase to 8/12 therefore raised contention while keeping the slices saturated; it did not produce more useful work.
- Recommendation: restore `JUDGE_WORKER_CONCURRENCY=6` on deploy2 and `=8` on deploy4, then redeploy the testing judges. Do not proceed to 12/16; the 8/12 arm regressed on the target metrics. Keep the existing aggregate CPU quotas. The next work should target execution cost/CPU fairness and the separate API reliability issue before another 5,000/min burst.
- Raw client results, before/after judge snapshots, host samples, and the full stage breakdown are in `loadtest/results/worker-concurrency-20261205/worker-8-12/`; the 6/8 matched comparison is in the sibling `worker-6-8/` directory. The 8/12 run caused no verdict or transport failures, and its RabbitMQ queues were empty after drain.

#### 5,000/min mixed burst under caps (2026-12-05)

- A first attempt failed at the load client: it received only 8 POST responses, while Nginx logged 9 HTTP 201s. A read-only database query found 9 successful ad-hoc rows; all 90 corresponding case tokens were recovered by GET. No Nginx 502/504s appeared. The request error cause was not recorded, so the run was repeated once with transport error codes enabled.
- Diagnostic repeat: 5,000 unique mixed-language batches offered evenly over 60 seconds, 10 cases each, max 5,000 in flight, long poll `wait_ms=10000`, and a 600-second student deadline. It took 365.6 seconds. The client received 4,984 HTTP 201s and 67,626 HTTP 200 poll responses; 4,919 batches returned results during the run (49,190 cases). Another 65 accepted batches had poll transport failures; GET-only recovery returned all 650 tokens as Accepted. Database and Nginx both confirmed 4,984 accepted rows, all `Success`. Thus all 49,840 accepted cases completed correctly; 16 POST attempts were not accepted. There were no wrong verdicts or HTTP 502/504 responses.
- The 81 transport failures split into 65 poll failures and 16 POST failures: 54 `ECONNRESET` and 27 `UND_ERR_CONNECT_TIMEOUT`. Four poll resets correlate with Nginx errors reading the API response: `recv() failed (104: Connection reset by peer)`. The other resets/timeouts had no corresponding Nginx response. Cloudflare Tunnel `request_errors` stayed at 1,285 from before to after the run, and `proxy_connect_streams_errors` stayed at zero. The 16 failed POSTs had no Nginx access entry and no Mongo row; they were not accepted. The GET failures were safe to recover; do not retry those failed POSTs automatically.
- The API was saturated during the arrival ramp: 30-second event-loop utilization reached 100%, event-loop delay p95 peaked at 146ms, and Mongo checkout wait p95 reached the 1,000ms histogram bucket (zero checkout failures). API POST `request_total` p95 was 1.93s, including `key_auth` p95 894ms and submission creation p95 906ms. The bulk queue peaked at a sampled 3,760 ready plus 48 unacknowledged and drained to zero. Both judges had zero compiler fallbacks and outstanding work. Host CPU PSI `some avg10` reached about 85% on both hosts; sampled available memory stayed above 5.7 GiB on deploy2 and 9.9 GiB on deploy4.
- Client-observed result p50/p95 was 151.3/302.8s and completed throughput across the 365.6-second run was 807 batches/min. The p95 excludes the 65 batches recovered after the run. This confirms the CPU caps prevented neither API saturation nor all transport failures. The 5,000/min path now has two measured limits: judge throughput/queue time and API event-loop/Mongo checkout pressure from the poll volume. Tunnel origin-error counters did not rise.
- Raw client results, GET recovery, Nginx/API logs, and sampled infrastructure data are in `loadtest/results/aggregate-cgroup-20261205/5000-diag/`; the first client-only attempt is in `loadtest/results/aggregate-cgroup-20261205/5000/`.

#### Combined execution capacity and matched 5,000/min retest at 6/8 (2026-12-05)

- After confirming the redeployed worker settings at 6/8, a sequential mixed-language rate sweep used unique programs, ten cases per batch, 60-second arrival windows, and drained the queue between rates. At 1,000 offered/min, 1,000 batches completed with p50/p95 0.85/1.90s and no failures. At 1,200/min, all 1,200 completed with p50/p95 4.13/7.32s. At 1,500/min, all 1,500 completed with p50/p95 12.09/23.51s. The queue peaks were 7, 123, and 413 ready messages, respectively, and returned to zero after each run.
- Completed throughput flattened at 1,064/min for 1,200 offered and 1,061/min for 1,500 offered. This measures roughly 1,060 mixed batches/min of execution capacity for ten stdin cases per batch on the current pair of testing hosts. At 1,000/min, latency remained low; above that, backlog and latency rose. This is execution capacity for the tested workload, not API acceptance capacity or a guarantee for different programs and language mixes.
- The following 5,000/min, 60-second burst at the same 6/8 settings completed in 294.3s. The client received 4,977 POST 201s and 54,630 poll 200s. It got results for 4,932 batches; p50/p95 for those results was 119.0/222.1s, and measured throughput was 1,005/min. There were 68 transport failures and no HTTP 502/504 or wrong verdicts: 45 failed GET polls (38 `ECONNRESET`, 7 `UND_ERR_CONNECT_TIMEOUT`) and 23 failed POSTs (19 `ECONNRESET`, 4 `UND_ERR_CONNECT_TIMEOUT`).
- GET-only recovery of the 45 interrupted polls returned `Accepted` for all 450 tokens. A read-only Mongo query found exactly 4,977 submissions from this run and all were `Success`, covering 49,770 successful test cases. The other 23 POST attempts were not accepted and had no returned tokens. No POST was retried. Thus all accepted work completed correctly, but acceptance was not 100% reliable.
- RabbitMQ's bulk queue peaked at 3,826 ready messages and drained to zero; retry and dead-letter queues stayed empty. The judges ended healthy with zero compiler fallbacks, outstanding compiles, or waiting admissions. Five-second host samples showed testing-cgroup CPU averages of 5.72/7.86 cores against 6/8 quotas, CPU PSI `some avg10` peaks of 34.5%/28.48%, and minimum available memory of 6.03/10.10 GiB (deploy2/deploy4); CPU PSI `full` stayed zero.
- Successful POST request p95 was 859ms, publisher-confirm p95 164ms, and poll database-query p95 740ms. The 10-second event wait dominated normal poll request times. The 23 POST transport failures are the remaining acceptance problem; the 45 poll failures were recoverable because the submissions were already accepted.
- Nginx log correlation narrowed the 68 client transport failures to before deploy2 frontend Nginx: its access log contained exactly 4,977 `POST 201` and 54,630 `GET 200`, matching every client HTTP response, with no other status codes or access entries for the 23 POST and 45 poll failures. Two upstream-reset log entries occurred at 10:13:38Z, after the failed client requests had ended, so they do not correlate. Cloudflare Tunnel counters showed no origin-proxy/connect error increase (request errors 1,285→1,285; proxy-connect errors 0→0) across the broader interval. The remaining boundary is caller-to-Cloudflare edge or Cloudflare edge before the tunnel origin; no HTTP response/Ray ID or client socket telemetry exists to distinguish them. See `loadtest/results/worker-capacity-20261205/ingress-correlation.json`.
- Raw results, host samples, snapshots, read-only database aggregation, and GET-only recovery are in `loadtest/results/worker-capacity-20261205/`. Both remote sampler processes and their unique temporary directories were removed; both testing judges returned healthy and all RabbitMQ queues drained. Production remains untouched.

#### Java-only execution capacity at 6/8 (2026-12-05)

- A Java-only sweep at 500, 700, and 900 unique program submissions/min (10 stdin cases per program, 60-second arrival window) passed all 2,100 programs and 21,000 cases with no HTTP, transport, or verdict failures. Completed throughput was 490, 600, and 584 programs/min; p50/p95 latency was 1.44/1.72s, 5.54/9.95s, and 16.88/31.04s. The queue drained after every step.
- The combined 6/8 judges therefore handled about 600 Java program submissions/min for this exact workload, or around 6,000 cases/min. Throughput flattened above 700 offered/min while queue depth and latency increased.
- Java execution averaged 1.08–1.28s per ten-case program, versus 57–89ms compilation and 0.1–0.2ms compiler queue time. The compiler service processed all 2,100 compiles with zero fallbacks or outstanding requests. Execution, not compiler admission or queueing, is the limiting stage here.
- During the 900/min step, testing-slice CPU averaged 5.48/7.79 cores against the 6/8 quotas; CPU PSI `some avg10` peaked at 33.09%/36.61%, `full` stayed zero, and available memory stayed above 7.52/10.26 GiB. Judges ended healthy, queues drained, and temporary sampler files were removed.
- Raw client JSON, judge snapshots, host telemetry, and the report are in `loadtest/results/java-capacity-20261205/`.

#### Historical-style Java x80 comparison (2026-12-05)

- Repeated the 2026-11-28 Java benchmark shape: the single-submission `wait=true` endpoint, one stdin value per request, unique source per request, 80 closed-loop clients, and a 45-second window. Current throughput was 3,289/min (2,535/2,535 passed), versus 4,197/min historically: 21.6% lower. Current p50/p95 were 1,353/2,276ms, versus 978/1,785ms in the old run.
- This resolves the earlier confusion: the ~600/min Java-only batch result counts unique programs with ten test cases each; it is not comparable to the old one-input request count. The same-shaped rerun gives the direct comparison above.
- Current testing cgroups averaged 5.80/7.46 of 6/8 CPU cores during the sampled intervals; CPU PSI `some avg10` peaked at 55.01%/47.05%, `full` stayed zero, and available memory stayed above 7.66/10.39 GiB. The historical raw data does not record worker concurrency or cgroup quotas, so the measured 21.6% throughput gap cannot be attributed to a single setting.
- Current raw result, host samples, judge snapshots, and detailed report are in `loadtest/results/java-x80-comparison-20261205/`; both judges remained healthy and queues were empty after the run.

Next, prioritize idempotent POST acceptance and safe recovery for ambiguous POST transport failures, then repeat the 5,000/min reliability run. The measured execution rate is about 1,060 batches/min for this workload; queueing can absorb a burst, but not remove the 23 unaccepted POSTs. Production settings remain untouched.

## Exit criteria

- Every accepted submission is accounted for as completed or explicitly pending; no silent loss.
- Gateway errors and transport failures are reported separately from judge verdicts.
- Candidate improves a defined latency or throughput measure without unacceptable failure, fairness, or security regression.
- Queue bounds, sandbox isolation, per-submission artifacts, cancellation, fallback, and cleanup remain intact.
