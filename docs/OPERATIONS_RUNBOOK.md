# Operations Runbook

For whoever keeps the platform running. Assumes you have read [`ARCHITECTURE.md`](./ARCHITECTURE.md).

- [1. Environments and deploying](#1-environments-and-deploying)
- [2. Configuration reference](#2-configuration-reference)
- [3. Monitoring](#3-monitoring)
- [4. Capacity and tuning](#capacity-and-tuning)
- [5. Incident playbooks](#5-incident-playbooks)
- [6. Routine tasks](#6-routine-tasks)
- [7. Known risks](#known-risks)

---

## 1. Environments and deploying

| Environment | What it is |
|---|---|
| **Local** | `docker compose up -d --build` from the repo root. The judge builds from source on start (the `dev` Dockerfile stage), so editing Go code and restarting the container is enough |
| **Production: Exam Sandbox** | The stack real exams run on (`examjudge.fortifyhub.net`), deployed by hand from the `production` branch, plus its second judge on deploy4 |
| **Testing: GO Judge** | The same code from `main` (`assess.fortifyhub.net`), with its own second judge on deploy4. For trying changes and load tests |
| **Second judges (deploy4)** | Each stack has a second judge on deploy4 taking work from its own queues ([Second Judge](./judge/SECOND_JUDGE.md)) |

How the two stacks are kept apart, and how a change moves from testing to production:
[Production and Testing](./PRODUCTION_AND_TESTING.md).

Deployments are managed in Dokploy. The Exam Sandbox services are run by their owner (a friend with access
to this repo): agree production deploys with him. Other projects on the same Dokploy instances (alumni,
resume, print-helper, render-box...) belong to other people. Do not edit or redeploy them.

### The rules that have already cost us

1. **Both stacks are built from the same compose file**, production from the `production` branch and testing
   from `main`. A change to `docker-compose.prod.yml` reaches production when `production` is moved forward.
2. **Never deploy production near an exam window.** A deploy restarts the stack. Check the exam calendar
   first. Load tests on the testing stack also slow production: both use the same CPUs.
3. **Work on a branch; merge deliberately.** The long-lived work branch carries large unreleased changes. Pushing
   it as is would deploy all of them. Cherry-pick or merge only what you mean to ship.
4. **Re-verify C/C++ question outputs before deploying a judge change** that alters compile flags.

### Deploy checklist

- [ ] No exam in the next few hours on either stack
- [ ] `npx vitest run` (API) and `go test . ./pkg/...` (judge) pass
- [ ] `node scripts/judge_contract_check.mjs --target shim --base http://localhost:<port>` reports `0 difference(s)`, both with and without `--key`
- [ ] New environment variables are set in Dokploy **before** the deploy, if they have no safe default
- [ ] Production secrets are present: `JWT_SECRET`, `TESTING_PLATFORM_KEY`, `ARVENTIQ_SECRET`,
      `CODEASSESS_SHIM_KEY` (the API refuses to start in production without them)
- [ ] After deploying: `GET /api/health` shows every service `connected`; run one submission end to end

### Rolling back

Redeploy the previous commit in Dokploy. The changes in this codebase are additive: new queues
(`submission_queue_fast` and its retry queue), new optional fields, new collections' fields. An older judge
or API running against newer data keeps working, so rolling back is safe. Leftover empty queues are harmless.

### The web frontend (`frontend` service)

`docker-compose.prod.yml` includes a `frontend` service: the React app built by `frontend/Dockerfile.prod` and
served by nginx (`frontend/nginx.conf.template`). nginx proxies `/api/` and the `/ws/interview` WebSocket to
`assessment-api:5000`, so the browser makes no cross-site calls. The API still checks the browser `Origin` header on every POST, so the frontend hostname **must** be in `CORS_ALLOWED_ORIGINS` (the compose file defaults it to `https://assess.fortifyhub.net`; a missing entry shows up as a generic 500 on login). `VITE_API_URL`
stays empty for that reason.

To put it on a hostname (for example `assess.fortifyhub.net`):

1. Create the DNS record at your DNS provider, pointing at the server like the other hostnames.
2. In Dokploy, open the compose service, then **Domains**, then add the hostname with **service `frontend`,
   container port `80`**. Do not point it at `assessment-api`.
3. Redeploy. The first build takes a few minutes (it runs `npm ci` and `vite build`).
4. Check: the hostname loads the login page, and `https://<hostname>/api/health` returns `healthy`.

Things to know:

- `frontend/Dockerfile` (no suffix) is the **dev** image with the Vite dev server. Production uses `Dockerfile.prod`.
- `VITE_*` values are baked in at **build** time. Changing one needs a rebuild, not just a restart.
- The `coturn` TURN relay is **not** part of this file. It lives in `docker-compose.turn.yml` so deploys do not
  need the `TURN_*` variables.
- nginx reaches the API through the alias `go-judge-api` (defined on the API service in the compose file), not
  `assessment-api`: on Dokploy the plain service name also exists on the network shared with other projects and can
  resolve to someone else's container. nginx also re-resolves the name every few seconds, so a redeployed API is
  found without restarting the frontend. If `/api` returns 502 while the API itself is healthy, read the frontend
  container log: `connect() failed (111: Connection refused)` points at this hop.
- Client IPs: rate limiting uses `CF-Connecting-IP` only when the API's TCP peer is a private/loopback proxy; it does not use the `X-Forwarded-For` chain.

### Submission result status requests

The authenticated browser route `GET /api/v1/submissions/:id` accepts optional `wait_ms` from 0 to
10,000. Without it, the route returns immediately as before. With a positive value, it returns as
soon as the judge's Redis completion event is observed, or at the deadline; Mongo is checked every
five seconds as a recovery path if the event is missed. The JSON response is unchanged. Clients can
repeat the GET only while the status is `Pending` or `Running`; retry transient GET failures with
backoff. A GET is safe to retry. Do not blindly retry a submission POST after a lost response,
because the API may already have accepted it.

---

## 2. Configuration reference

### assessment-api (`src/config/env.js`)

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 3000 | HTTP port |
| `MONGO_URI`, `MONGO_DB_NAME` | | MongoDB connection and database name |
| `REDIS_URI` | | Redis connection |
| `RABBITMQ_URI` (or `RABBITMQ_USER`/`PASS`/`HOST`/`PORT`/`VHOST`) | | Use the separate fields if the password has URL-reserved characters |
| `JWT_SECRET` | **required in production** | Signs user tokens. Shared with a hybrid client's identity provider |
| `TESTING_PLATFORM_KEY` | **required in production** | Legacy shared secret for `/integration` |
| `ARVENTIQ_SECRET` | **required in production** | Legacy shared secret for `/arventiq` |
| `CODEASSESS_SHIM_KEY` | **required in production** | Legacy shared secret for the synchronous judge API |
| `JUDGE_SERVICE_URL` | `http://judge-service-go:8081` | Where the API reaches the judge's internal HTTP |
| `COLLEGE_SUBMISSION_QUOTA` / `..._WINDOW_SECONDS` | 30 / 60 | Whole-college submission rate. **Too low for a big exam; see below** |
| `STUDENT_SUBMISSION_QUOTA` / `..._WINDOW_SECONDS` | 10 / 60 | Per-student submission rate |
| `API_CLIENT_DEFAULT_RATE_PER_MIN` | 0 (none) | Per-minute limit, in test cases, for keys with none of their own |
| `API_CLIENT_DEFAULT_MONTHLY_QUOTA` | 0 (none) | Monthly limit, in test cases, for keys with none of their own |
| `STRIPE_*`, `BILLING_*_URL` | | Optional card billing scaffolding |
| `CORS_ALLOWED_ORIGINS` | `https://assess.fortifyhub.net` (prod compose) | Allowed browser origins, comma-separated. Setting it **replaces** the default, so list every origin |
| `SMTP_*`, `APP_BASE_URL` | | Email and links in email |

Per-key limits are set on the key itself (`PATCH /api/admin/api-clients/:id`) and override these defaults.

### judge-service-go

| Variable | Default | Meaning and when to change it |
|---|---|---|
| `JUDGE_WORKER_CONCURRENCY` | 24 | Bulk workers consuming `submission_queue`. Keyed CodeAssess batch and async single submissions use this queue; synchronous `wait=true` singles use the fast queue. Each sandbox can burn a full core, so 24 may oversubscribe a host. Measure throughput and tail latency before raising it |
| `JUDGE_INTERACTIVE_WORKERS` | 4 | Extra workers for `submission_queue_fast`, reserved for latency-sensitive `wait=true` single submissions. Batch/poll traffic does not use this worker count |
| `JUDGE_INTERACTIVE_RESERVE` | 1 | Idle containers per language that bulk work will not take, so interactive work always finds one. `0` disables the reservation |
| `DEFAULT_POOL_SIZE` | 2 | Warm containers per language when autoscaling is off |
| `JUDGE_POOL_AUTOSCALE_ENABLED` | off | Grow and shrink each language's pool with demand |
| `JUDGE_POOL_MIN_<ABBR>`, `JUDGE_POOL_MAX_<ABBR>` | per language | Pool bounds. `<ABBR>` is `PY JS TS JAVA C CPP CS GO RS RB PHP KT` |
| `JUDGE_POOL_GLOBAL_CAP` | 60 | Most containers across all languages. **The real ceiling is CPU, not this** |
| `JUDGE_POOL_AUTOSCALE_INTERVAL`, `..._SCALE_UP/DOWN_THRESHOLD_MS`, `..._COOLDOWN` | 15 s, 150/20 ms, 20/180 s | Autoscaler tuning |
| `MAX_EXECUTIONS_PER_CONTAINER` (`JUDGE_MAX_EXECS` in Dokploy) | 500 in the compose files, 100 without them | A container is replaced after about this many runs, to limit drift. Each container retires somewhere between 90% and 100% of it, so they don't all go at once, and its successor is created ahead of time (at 90% of its limit) and takes its place the moment it retires: no wait for a new container |
| `JUDGE_BATCH_THRESHOLD_{PY,JS,JAVA,CPP}` | 20 | Stored **function-mode** problems with at least this many tests run them in one batched execution. Does not affect the stdin or public-API path |
| `JUDGE_CENTRAL_COMPARE_{PY,JS,JAVA,CPP,C}` | | Toggles for moving result comparison into the judge for a language |
| `JUDGE_STDIN_BATCH` | on | Stdin problems run all their tests in one exec. `0` goes back to one exec per test |
| `JUDGE_MERGED_EXECS` | `false` | `true` sends a submission's files in the same exec as its compile or run, and moves the wipe between submissions into the next submission's first exec (4 -> 2 execs per Python run, [Agent Plan](./judge/JUDGE_AGENT_PLAN.md) Phase 1). Turn it on for one judge first and load test |
| `JUDGE_AGENT_LANGS` | empty (off) | Languages whose sandboxes run the resident agent: `python,javascript`, or `all`. A container then gets two long-lived execs when first used and no exec per run (Python ~1.8x faster per submission, [Agent Plan](./judge/JUDGE_AGENT_PLAN.md) Phase 2). Needs `JUDGE_MERGED_EXECS=true` and images rebuilt from the agent commit on; an image without the agent falls back to plain execs. Turn it on for the testing judges first and load test |
| `JUDGE_ADAPTIVE_CONCURRENCY` | `false` | `true` adjusts concurrency to the host's free CPU every 2 s: more interactive workers than `JUDGE_INTERACTIVE_WORKERS`, and each language's pool past its `JUDGE_POOL_MAX_<LANG>`, while work waits and host CPU is under 85%; one step back when it is over 95% for two readings (whoever uses it, e.g. the other stack on deploy2); back to the configured numbers after a minute without waiting work. Never below the configured numbers or above `JUDGE_CONCURRENCY_MAX` (default 1.5x cores) or the global pool cap (`pkg/capacity`). It also makes the pool autoscaler check every 5 s instead of 15 s and grow a language by half its size per step (4 -> 6 -> 9 -> 13 -> 18) instead of by one, creating 4 containers at a time; `JUDGE_POOL_AUTOSCALE_INTERVAL` / `JUDGE_POOL_SCALE_UP_COOLDOWN` still override |
| `JUDGE_COMPILE_CACHE_MB` | `0` (off) | Memory (MB) per judge for compiled stdin programs. A program compiled before with the same compiler (byte-identical source, same image) gets its files instead of being compiled: students Run several times and then Submit the same code. Measured per submission on deploy2: C++ 418 -> 58 ms, Rust 376 -> 94 ms, Java 624 -> 295 ms. Only successful compiles, taken before the program runs, regular files only (`pkg/executor/compile_cache.go`). Resident Java compiler results share this same bounded LRU; their key also includes the actual compiler image and backend identity. Compiler warnings are retained on Java service cache hits. Changed source still recompiles. `/stats` shows `compile_cache` hits and misses. 256 is plenty. The load test adds a unique comment to every program so it still measures real compiles (`--same-code` for the cache-hit case) |
| `JUDGE_COMPILE_SERVICE` | empty (off) | `java`: stdin-mode Java (submissions and Run) compiles in a resident javac instead of starting a new javac in every sandbox. One compiler container per judge, locked down like a sandbox (no network, read-only, not root, no capabilities, pids/memory limits; annotation processing forced off, so submitted code never runs there). The class files go into the sandbox, which runs the program as before; compile errors read exactly as before. The server hands over to a fresh one every `JUDGE_COMPILE_SERVICE_RECYCLE` compiles (500) without losing requests. Measured per Java submission: 536 -> 351 ms, compile CPU ~340 -> ~60 ms. Falls back to the sandbox if unavailable. `/stats` shows `compile_service` |
| `JUDGE_COMPILE_SERVICE_CPUS` | `2` | CPU quota for the Java compiler container. This is separate from adaptive judge-worker concurrency; increasing worker count does not increase this quota |
| `JUDGE_COMPILE_SERVICE_THREADS` | compiler CPU count | Compile threads in the resident Java service, capped at 16. Passed through by both Compose files; empty uses the CPU count. Tune with compiler queue/work timings and host CPU/memory measurements, rather than raising it alone |
| `JUDGE_COMPILE_SERVICE_MAX_PENDING` | twice the compiler threads | Maximum active plus queued requests sent to the compiler JVM, capped at 64. Excess requests wait in Go before source encoding/JVM watcher creation and obey their caller deadline. This does not raise CPU/memory limits. `/stats.compile_service` reports `max_pending`, `outstanding`, and `waiting_admission`; the stage histogram includes `compiler_admission` |
| `JUDGE_PRECOMPILE_BEFORE_ACQUIRE` | `false` | Experimental Java stdin path: prepare and compile with the resident Java compiler before waiting for a sandbox, then transfer per-submission sources and class files into the acquired sandbox. Requires `JUDGE_COMPILE_SERVICE=java`. Falls back to sandbox compilation if external compile or artifact transfer is unavailable. Student execution remains in the sandbox. Enable on testing only and compare mixed-language throughput, failure rates, and acquire/compiler wait stages before deciding whether to retain it |
| `JUDGE_STDIN_DIRECT_SINGLE` | `false` | Experimental: `true` sends a single-test stdin submission through the existing direct execution path, avoiding the batching shell, per-test output files, and base64 protocol. Multiple tests keep the batched path. Test on testing first; this is not the legacy `/raw-run` endpoint |
| `JUDGE_IMAGE_TAG` | the Dokploy compose name (`COMPOSE_PROJECT_NAME`) | Tag of the language images this stack builds and runs (`judge-<lang>-env:<tag>`), so two stacks on one server don't replace each other's images. Must equal the `image:` tags in the compose file, which use the same default |
| `JUDGE_INSTANCE` | the Dokploy compose name (`COMPOSE_PROJECT_NAME`) | Labels this judge's sandboxes. A judge cleans up only its own, so two stacks' judges can share a server. Leave it unset unless two judges on one server have the same compose name |
| `JUDGE_RPC_CONCURRENCY` | 16 | Run, reference checks and raw runs this judge takes at once from the `judge_rpc` queue |
| `JUDGE_SANDBOX_RUNTIME` | empty (runc) | `runsc` runs submissions under gVisor. Install and register runsc in the host's Docker first, or every sandbox create fails |
| `JUDGE_SANDBOX_CGROUP_PARENT` | empty (Docker default) | Optional exact systemd cgroup slice for the testing Go judge, its sandboxes, and resident Java compiler. The host must create the slice and apply its CPU quota first; the Docker guard only permits this exact parent for dynamic containers. Leave empty on production unless separately designed and approved |
| `JUDGE_USER` | `judge` | The user submissions run as inside a sandbox. Must exist in the language images |
| `GUARD_MAX_MEMORY_MB` | 4096 | Docker guard (`cmd/docker-guard`): largest memory limit a sandbox may be created or updated with. `GUARD_LISTEN` (`:2375`) and `GUARD_DOCKER_SOCKET` (`/var/run/docker.sock`) set where it listens and what it forwards to |
| `SUBMISSION_QUEUE` | `submission_queue` | Name of the bulk queue (the fast queue is `<name>_fast`) |
| `MONGO_URI`, `MONGO_DB_NAME`, `REDIS_URI`, `RABBITMQ_*` | | Same services as the API. `MONGO_DB_NAME` must match the API's or the judge reads the wrong database |
| `HEALTH_PORT` | 8081 | Internal HTTP (`/health`, `/stats`, `/raw-run`). **Never expose publicly** |
| `LOG_LEVEL` | | `debug`, `info`, ... |

The judge's HTTP port has **no authentication**; the network boundary is the only control. Keep it off the public internet.

`JUDGE_SANDBOX_CGROUP_PARENT` is an opt-in testing control for Linux hosts using systemd cgroup v2.
Set it to a host-created slice name (for example, `judge-testing-deploy2.slice`) in the testing
judge's Dokploy environment. Create that `.slice` on the host first and set its `CPUQuota` there;
the same variable is passed to the Docker guard, which requires every sandbox and resident compiler
container to use exactly that parent; Compose also places the judge process itself in the slice.
An empty value keeps today's behavior. A judge restart removes
and recreates that judge's old pooled sandboxes, so the new cgroup applies consistently. This does
not alter production or unrelated cgroups unless those stacks are explicitly configured.

---

## 3. Monitoring

| What | Where | Look for |
|---|---|---|
| Overall health | `GET /api/health` | `mongodb`, `redis`, `rabbitmq`, `judge` all `connected` |
| Queue depth, dead letters, per-client monthly usage | `GET /api/admin/queue-stats` (superadmin) | `queues.bulk`/`interactive` climbing; `deadLetters` above 0; `saturation` approaching 1 (RabbitMQ rejects new publishes at 5000 ready messages per submission queue) |
| One client's standing | `GET /api/admin/api-clients/:id/usage` | `usedThisMonth` vs `monthlyQuota` |
| Tenant stats | `GET /api/admin/system-stats` (admin: own college; superadmin: all) | |
| Judge pool and acquire-wait metrics | `GET :8081/stats` on the judge, internal only | Rising acquire wait is the scale-up signal |
| API process pressure | `assessment-api` log entry `event=runtime_pressure` every 30s | Event-loop delay p50/p95/max and utilization; native Mongo and Mongoose pool checkout counts, failures, and wait-time histogram upper bounds |
| Queues directly | RabbitMQ management UI (port 15672, where exposed), or `rabbitmqctl list_queues name messages consumers` | `submission_queue` and `submission_queue_fast` should each have 1 consumer per judge |

A queue depth of `null` means "could not be read", which is **not** the same as empty. It usually means the
judge has not started and has not declared that queue yet.

### Log lines worth searching for

| Log text | Meaning |
|---|---|
| `No available containers for language, routing to retry queue` | The pool is exhausted for that language. Normal in bursts; constant means under-provisioned |
| `Submission exceeded max retries waiting for a container; marking as failed` | Overload: a submission gave up after about 7 minutes |
| `Validation failed` | A malformed message was dead-lettered |
| `legacy shared secret used for scope=...` | A caller is still on an unmetered shared secret |
| `rejected key prefix=... reason=revoked/unknown/scope` | A bad key was presented (the prefix identifies the key without exposing it) |
| `Starting interactive workers` | Startup confirmation of the priority path |
| `stdin runtime stderr` | A student's program wrote to stderr. Not a platform fault |

---

### Which languages to optimise (language statistics)

`GET /api/admin/language-stats?days=30` (superadmin; `days` from 1 to 365) and the **Submissions by language**
card on the System page show, per language: submissions, per-day average, share of traffic, median and p95 run
time, compile errors and **judge time** (volume x run time).

Read it by judge time, not by count: the top rows are where the judge actually spends its CPU, so that is where
work pays off (C/C++ precompiled headers, warmer or larger pools for that language, JVM flags for Java/Kotlin,
compile caching). A language with many submissions but tiny run times needs nothing.

Where the numbers come from: `usageevents`, which the judge writes for every execution, tagged with `source`:

| `source` | Path |
|---|---|
| `queue` | Platform submissions and the keyed public API (also every event written before the field existed) |
| `run` | Synchronous sample runs (the "Run" button, Arventiq runs) |
| `raw-run` | The legacy shared-key public API (`/raw-run`), e.g. the exam portal |

Events from `run` and `raw-run` have no `apiClientId` or `collegeId`, so they never count towards billing or
quotas; they exist only for these statistics. Ad-hoc submission rows expire after a day, but their usage events do
not, so the history is complete. Load tests also show up here; note when you ran one.


## Capacity and tuning

### The model

The judge is **CPU-bound**. Each sandbox is allowed a full core and really uses it, so throughput is set by
host cores, not by memory, container count or worker count. Past a small number of concurrent compile-heavy
runs, adding concurrency only raises latency.

Measured on the 8-core development machine, mixed C++/Java/Python through the public API:

| Concurrent | Throughput | p50 | p95 |
|---|---|---|---|
| 1 | 0.51 /s | 2.0 s | 3.8 s |
| 4 | 0.84 /s | 4.8 s | 8.2 s |
| 8 | 0.89 /s | 7.2 s | 14.9 s |
| 16 | 0.83 /s | 12.1 s | 27.4 s |

The knee is near 4, and 16 is *worse* than 8. Earlier measurements on a small VPS: interpreted languages about 7
requests/s sustained; slow-compiling languages (C#, Kotlin, Go) 8-12 requests/min each. **Re-measure on the
production host before trusting any of these.**

### Measuring your own host

```bash
# Contract + latency; run against a local or staging stack, never production.
node scripts/judge_contract_check.mjs --target shim --base http://localhost:3100 --key <key> \
     --filter accepted --repeat 24 --concurrency 4
```

Run it at concurrency 1, 4, 8, 16 and find where throughput stops rising. That knee, times 60, is your
sustainable executions per minute `C`. Size per-client limits from it
([`CLIENT_ONBOARDING.md`](./CLIENT_ONBOARDING.md#5-choosing-limits)).

### What helps and what does not

| Change | Effect |
|---|---|
| Clients using **batch** | ~3.5x for C/C++/Java; the single biggest lever |
| More CPU cores | Raises the ceiling directly |
| Lower `JUDGE_WORKER_CONCURRENCY` toward 2x cores | Stops oversubscription; improves tail latency |
| Raising pool sizes or the global cap | Little once CPU is saturated; adds contention |
| Autoscaling on | Helps bursty load across languages; does not raise the ceiling |
| Faster compile flags / precompiled headers / JVM startup flags | Cuts per-run CPU; listed as follow-ups in the plan |

### Exam-day settings

Before a large exam, in this order:

1. Raise `COLLEGE_SUBMISSION_QUOTA` (default 30/min is far below hundreds of students). Judge capacity must
   support what you set.
2. Confirm `JUDGE_WORKER_CONCURRENCY` suits the host.
3. Warm the pool (start the judge a few minutes early).
4. Make sure no deploy is scheduled.
5. Watch `queue-stats` during the exam.

---

## 5. Incident playbooks

### Submissions stay "Pending" or "In Queue"

1. `GET /api/health`: is `judge` connected? Is `rabbitmq`?
2. `queue-stats`: is `bulk`/`interactive` growing? Is `deadLetters` above 0?
3. Is the judge consuming? `rabbitmqctl list_queues name consumers` should show consumers on both queues.
   If not, restart the judge.
4. Judge logs: repeated `No available containers` means the pool is exhausted or Docker is unhealthy.
5. Find the stuck rows:
   ```js
   db.submissions.find({ status: "Pending", createdAt: { $lt: new Date(Date.now() - 10*60*1000) } }).count()
   ```
6. Re-queue one stuck stored-problem submission with `assessment-api/scripts/requeue_one.mjs`, or use the rejudge
   endpoints (`/api/admin/rejudge/submission/:id`, `/problem/:id`, `/assessment/:id`).

Ad-hoc (public API) rows are deleted after 24 hours regardless.

### `503 Service Overloaded` or `Queue Service Unavailable`

- *Overloaded*: a submission queue reached its 5000-ready-message policy limit. RabbitMQ rejects additional publishes (including concurrent publishers); unacknowledged deliveries are not part of the ready-message count. The judge cannot keep up. Check `queue-stats`, look for a client
  flooding (the per-client table shows who), and consider lowering that client's `rateLimitPerMin`.
- *Unavailable*: the API cannot reach RabbitMQ. Check the broker. The legacy synchronous path still works.

### A client reports `429`

1. `GET /api/admin/api-clients/:id/usage`: compare `usedThisMonth` with `monthlyQuota`, `usedThisMinute` with
   `rateLimitPerMin`.
2. Per-minute: is the client's traffic legitimately bursty? Raise `rateLimitPerMin` or tell them to batch.
3. Monthly: is it a real overage? Raise `monthlyQuota` (and invoice) or leave the stop in place. Policy is the owner's.
4. A `422` with `exceeds_rate_limit` means a single request is larger than the whole per-minute allowance; raise
   the limit or have them send fewer cases per request.

### Dead letters are growing

Messages in `submission_dead_letters` were rejected permanently (malformed, unsupported, too large). Peek with the
management UI. Common causes: a client sent a problem the judge cannot run, or a version mismatch between API and
judge. The affected submission rows stay `Pending` until deleted or re-queued.

### The judge is unhealthy or containers are not coming up

- Run, reference-solution checks and the exam portal's raw runs go to the judge over the RabbitMQ queue `judge_rpc` (any judge consuming it answers), and over HTTP to `JUDGE_SERVICE_URL` when no judge consumes it. `rabbitmqctl list_queues name messages consumers` shows it; a judge logs `Judge RPC consumer started` at start-up. `JUDGE_RPC=off` on the API (or the judge) forces HTTP.
- Is Docker healthy on the host? Is `docker-socket-proxy` (docker-guard) running? The judge talks to Docker only through it. Its log names every refused request and why (`refused ... reason=`); a refusal of something the judge needs means the judge's sandbox settings changed without updating `cmd/docker-guard/guard.go`.
- Are the language images present (`judge-<lang>-env`)? A missing image means that language fails.
- Check disk space on the Docker host: images and workspaces fill disks.
- Restart the judge. It rebuilds its pool on start.

### Redis is down

Quotas **fail open** (everything is admitted) and the result cache is skipped; a judge that is already running
keeps working. When Redis returns, per-client monthly counters re-seed themselves from `usageevents`. Per-minute
counters restart empty. Expect a noisy client to go unlimited for the duration.

**Caveat: the judge connects to MongoDB, Redis and RabbitMQ at startup and exits if any is unreachable.** So a
judge restarted *while* one of them is down will not come back until it returns. Bring dependencies up first,
then the judge.

### A client's key may have leaked

1. `DELETE /api/admin/api-clients/:id` (instant; their calls get `401`).
2. Issue a new key, hand it over securely.
3. Check their usage for the exposure window: unusual spikes show in `usage` and `queue-stats`.

### Latency for `wait=true` callers is high

- Check the interactive queue depth. If it is large, `JUDGE_INTERACTIVE_WORKERS` is too low for the demand.
- If it is empty but latency is high, containers may be exhausted: all of a language's containers busy. Raise that
  language's pool max or add CPU.
- Remember the floor: interactive work waits for about one in-flight submission at worst, because nothing
  interrupts a running container.

---

## 6. Routine tasks

| Task | How |
|---|---|
| Issue a key | `POST /api/admin/api-clients` (see [`CLIENT_ONBOARDING.md`](./CLIENT_ONBOARDING.md)) |
| Change limits | `PATCH /api/admin/api-clients/:id` |
| Revoke | `DELETE /api/admin/api-clients/:id` |
| Rotate a key | Issue new, switch the client, revoke old |
| Monthly usage for invoicing | `GET /api/admin/api-clients/:id/usage`, or aggregate `usageevents` summing `testCount` (missing means 1) |
| Backup / restore | Superadmin `GET /api/admin/backup`, `POST /api/admin/restore`; restore-test before first real exam (Admin Guide) |
| Find clients still on legacy secrets | Search judge/API logs for `legacy shared secret used` |
| Retire a legacy secret | Only when logs show it unused for a full billing cycle |

---

## Known risks

### Shared-network names on Dokploy (found in production, 2026-10-17)

Dokploy attaches every service that has a **domain** to one network shared by all projects on the server
(`dokploy-network`), in addition to the stack's own network. Docker answers a bare service name such as `redis`
from the shared network first, so another project's `redis` (or `mongo`, `rabbitmq`, `assessment-api`,
`judge-service-go`) can answer instead of ours.

What it looked like: the API container stayed "unhealthy" and never opened its port, its log repeated
`ERR AUTH <password> called without any password configured for the default user` (it had reached someone else's
Redis, which has no password), and the frontend's nginx logged `connect() failed (111: Connection refused)`.

The rule: **a service that has a domain must reach its dependencies through aliases that exist only on this stack's own
network.** `docker-compose.prod.yml` defines them: `go-judge-api`, `go-judge-mongo`, `go-judge-redis`,
`go-judge-rabbitmq` and `go-judge-engine`. Services with no domain (the judge, the databases) only sit on the private
network and keep using the plain names. If you add a domain to another service, give its dependencies aliases the same
way. If a service starts failing right after a domain is attached or added, suspect this first.

Things that are true today and that an operator should keep in mind. None are emergencies; each is a decision or a
fix waiting for its turn.

| Risk | Detail | What to do |
|---|---|---|
| **IP rate limits may be global behind a proxy** | The API never sets `trust proxy`. If production sits behind a reverse proxy, every request appears to come from the proxy's IP, so the per-IP limiters (login: 100 per 15 min) apply to **all users combined**. Audit-log IPs would also all be the proxy's | Verify with a request from two different networks. If confirmed, set Express `trust proxy` to the proxy's hop count. Not changed yet because it alters live behaviour |
| **Legacy shared secrets are unmetered** | A client on one has no identity: no usage, no quota, no revocation without rotating for everyone | Issue every client a real key; then retire the secrets |
| ~~**Unescape step corrupts some stored-problem code**~~ | **Fixed 2026-10-24** (JUDGE_FIX_PLAN F1): production had 0 pre-escaped submissions, so the step was removed from every path | — |
| **Fixed-window limits allow up to 2x across a boundary** | Accepted: the aim is to stop a runaway client, not meter exactly | Billing reads the exact `usageevents` record |
| **No per-client fairness inside a queue** | Each queue is a single FIFO. A rate limit bounds how much one client can enqueue, which is the protection | Future work if one client's burst starts hurting another's latency |
| **One judge host** | No redundancy; Docker access needs the host's own daemon | Horizontal scale-out is plan Phase 5 |
| **`usageevents` is kept forever** | Contains tenant, user and client identifiers | Set a retention policy (an owner decision) |
| **Stuck rows if the judge dead-letters a message** | The row stays `Pending`/`In Queue` | Watch `deadLetters`; ad-hoc rows expire in 24 h |
| **Idempotency** | No idempotency keys: a retried `POST` after a timeout can run and be counted twice | Documented for clients |


### Stdin throughput profiling (2026-11-28)

The judge's internal `/stats` response exposes `metrics.stages`, grouped by language,
and `metrics.stage_bucket_bounds_ms` (1, 5, 10, 25, 50, 100, 250, 1,000, 5,000,
10,000, 30,000, 60,000, 120,000, and 300,000 ms). Each stage has cumulative count, total milliseconds,
maximum milliseconds, and non-cumulative histogram buckets (the last bucket is above the
largest published bound). Take snapshots before/after a run: mean latency over that interval
is the change in total divided by the change in count. The reported maximum is since startup,
not an interval maximum. Timings are wall time and can overlap; do not sum nested stages.

Stages include queue age at delivery, acquisition, preparation, compilation, artifact upload,
test execution, persistence/notification, reset/release, and total delivery/runner time.
`queue_age_at_delivery` requires an updated API publisher and includes delay/retries since
original publish; it is not an exclusive broker-only measurement. It uses host clocks, so
negative or day-old samples are ignored. `compiler_queue` and `compiler_work` require the
updated Java image; they distinguish thread-queue delay from compilation/artifact work.
The Java service uses one monotonic clock for these two durations. No source or student IDs
are metric labels.

Successful batched protocol frames are not error diagnostics and are no longer copied into
error logs. Genuine non-protocol stderr and fatal messages are still retained, and per-test
student stderr remains part of the result.

The reduced `bits/stdc++.h` optimization was removed: a source using conditional compilation
compiled successfully under both headers but generated different program logic. Stdin and
function-mode C++ now explicitly use `-std=gnu++20 -O2`, and the image builds the complete
precompiled header with matching flags. Old light-header throughput numbers are historical,
not a promise for this corrected path. Rebuild the C++ image when deploying this change.

Next experiments, still pending: compiler CPU/thread sweep under mixed language load;
compile-before-sandbox admission; native agent orchestration for multiple stdin tests;
prewarming compiler successors. There is no new automatic compiler scaling in this change.

When running Go tests remotely, keep build/module caches outside the source package tree,
or use explicit package patterns (`go test . ./cmd/... ./pkg/...`) so `./...` cannot accidentally
walk a dependency cache. Use a unique `judgetest-...` instance, bounded CPU/memory/logs and a
hard timeout; verify test containers are removed afterward. Never reuse a deployed stack's
instance label for integration tests.


Controlled checks on deploy2 (2026-11-28, temporary containers; no deployed settings changed):

| Check | Baseline | Candidate | Scope |
| --- | --- | --- | --- |
| Single-test Python | 25.1 ms | 23.4 ms | Median of five warm compile/run/reset samples; direct-single flag off/on |
| Single-test C++ | 331.4 ms | 331.3 ms | Same comparison, complete header, cache disabled; no meaningful change |
| Single-test Java | 148.2 ms | 123.8 ms | Same comparison, warm compiler, cache disabled |
| Java compile-only | 3,697 compiles/min | 5,488 compiles/min | Two vs four CPUs/threads; 80 unique trivial programs, eight in flight, five warmups |

These are short controlled samples, not sustained API throughput. The CPU comparison ran
sequentially and needs a longer mixed-language comparison before selecting deployment limits.
The direct-single flag stays off by default. Unit suite passed on Linux; targeted integration
checks covered direct/batched parity, stdout/stderr, output limits, timeouts, Java cache reuse,
compiler recycling/concurrency, and multi-test verdicts for Python/C++/Go/Java/Kotlin/C#.
The updated Java source was also run directly in an isolated container to verify its framed
reply includes successful class artifacts and nonzero compiler queue/work timings.


Pre-push isolation regression check (2026-11-28): runner memory/fd/environment/ptrace
access denied; killing the runner did not affect the next submission; priority/affinity/resource
limit tampering did not carry over; fork/memory limits, leftover-process cleanup, Go/Python/Java
workspace reset, deferred wipe, and failed-wipe discard checks all passed. These checks retain
the existing sandbox restrictions; they are regression evidence, not a proof against every
kernel/compiler vulnerability.


Compiler admission follow-up (2026-11-28): the resident compiler now admits a bounded number
of outstanding requests. Cancellation and shutdown release permits/wake waiters, and shutdown
prevents a racing request from starting a replacement server. The compiler CPU quota, memory,
pid cap, network prohibition, read-only root, unprivileged compiler process, disabled annotation
processing, and sandbox execution/cleanup model remain in place. Admission limits protect JVM
queue/watchdog resources; they do not implement adaptive compiler CPU scaling or move compilation
ahead of sandbox acquisition yet. Student programs still execute as fresh sandbox processes.
