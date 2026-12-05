# Load test

A repeatable smoke and load test of the public judge API (`/api/codeAssess`), the same path
partner platforms use.

## One-time setup

1. Sign in as an admin or superadmin and open **System → API Keys** (`/admin/api-keys`).
2. Create a key named `loadtest` with the **codeAssess** scope and no limits. A superadmin
   picks the college that owns it; use **Add college** to make an internal "Load test"
   college if there is none.
3. Copy the key (it is shown once) into `loadtest/.env`:

   ```
   LOADTEST_KEY=ak_xxxxxxxx_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
   # optional, defaults to the testing stack
   LOADTEST_BASE=https://assess.fortifyhub.net/api/codeAssess
   ```

   `loadtest/.env` is gitignored. Keep the key for later runs; revoke it on the same page
   when it is no longer needed.

## Running

```bash
npm run loadtest -- smoke   # one run per language (12), checks every answer: does the deploy work?
npm run loadtest -- quick   # python + cpp at 1 and 10 concurrent, 20 s each (~2 min)
npm run loadtest -- full    # python, cpp, java at 1/10/20/40 concurrent, 45 s each (~10 min)
npm run loadtest -- mixed   # python, cpp and java in the same step at 40 and 80 concurrent

# any profile can be narrowed or widened
npm run loadtest -- full --langs=python,go --levels=5,50 --seconds=30
```

Each run is saved to `loadtest/results/` (gitignored). The benchmark compares throughput, p50,
and p95 with the previous matching profile, server, duration, source reuse mode, and concurrency.
Mixed runs give each language a fixed share of workers and report aggregate and per-language
results. Add `--raw` to save individual request outcomes and latencies and `--label=NAME` to
identify the configuration in the JSON. The exit code is non-zero if any request failed, so
`smoke` can gate a deploy.

The batch runner retains the POST `Server-Timing` header per student and summarizes each API
span under `summary.postServerTimingMs` as p50/p95. These are application spans, not frontend-nginx,
Cloudflare, or full client request time; compare them with `postMs` and the raw request metadata.
The detailed CodeAssess enqueue spans require the API instrumentation to be deployed. Older API
versions expose only the aggregate enqueue span.

The frontend nginx `/api/` proxy adds duration-only `X-Assessment-*` headers for proxy request
time, upstream response/connect/header time, request length, and bytes sent. The batch runner
retains these per POST and poll response and summarizes p50/p95 under
`summary.proxyTimingMs.post` and `summary.proxyTimingMs.poll`; `summary.httpStatusCounts`
counts successful and failed HTTP responses. These headers require the updated frontend image.
They contain timings and byte counts only, not request bodies or student source.

For a fixed Java compiler comparison, use a temporary testing stack or an exam-free
window on the deployed testing stack. With `JUDGE_COMPILE_SERVICE=java`, compare
`JUDGE_COMPILE_SERVICE_CPUS=2` against `4`. Leave `JUDGE_COMPILE_SERVICE_THREADS` unset
so it follows the CPU count, and pin `JUDGE_COMPILE_SERVICE_MAX_PENDING=4` in both runs
to keep admission constant. Outside the comparison the default is twice the thread count.
Use the same images, pool sizes, and worker settings. Warm each configuration and run
these profiles with a distinct label for each configuration. Set `LOADTEST_RESULTS_DIR`
to keep raw results for a comparison together.

```bash
npm run loadtest -- full --langs=java --levels=1,10,20,40,80 --seconds=45 --raw --label=java-2
npm run loadtest -- mixed --langs=python,cpp,java --levels=40,80 --seconds=45 --raw --label=java-2
```

Save each judge's private `/stats` snapshots around each step for fallback, compiler admission,
queue, work, and sandbox acquisition deltas. Capture CPU, memory, and I/O pressure on the
host during those same intervals. Keep the shared hosts clear of exams throughout the run.

For the exam-shaped batch runner, POST and GET `Server-Timing` headers are retained per student
and summarized under `summary.postServerTimingMs` and `summary.pollServerTimingMs` as p50/p95.
These are application spans, not frontend-nginx, Cloudflare, or full client request time; compare
them with POST/GET client latency and raw request metadata. Detailed CodeAssess enqueue spans
require the corresponding API version to be deployed; older versions expose only aggregate enqueue.

## Reading the numbers

- **/min** is correct results per minute sustained at that concurrency (closed loop: each worker
  waits for its result before sending the next request).
- Throughput stops rising once the judge's CPU is saturated; past that, more concurrency only
  raises latency. On the 6-core testing server that happened around 20 concurrent for Python
  and 10 for C++ (October 2026).
- Programs are trivial (read a number, print twice it), so this measures judge overhead
  (queueing, containers, compile, start-up). Real submissions with many tests are heavier.
- Don't point `full` at a server people are using for an exam.

`run-batch.mjs` sends a fresh `Idempotency-Key` for every virtual student and reuses it across
bounded POST retries. GET polls also retry transient network, 429, and 5xx failures with
exponential backoff and jitter. The JSON summary reports recovered POST and poll retry counts;
if retries are exhausted, the raw result retains the key and any tokens so the failure remains
visible and can be recovered without inventing a new logical batch.
