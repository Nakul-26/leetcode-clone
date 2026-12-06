# Stdin/stdout throughput experiments

This is the running record for the **testing** judge's stdin/stdout path. It separates end-to-end results from treatment effects: a benchmark can be valid while a setting changed in that run does not affect the path under test.

## Current reading

- The exam portal now uses `POST /api/codeAssess/submissions/batch` and polls `GET /api/codeAssess/submissions/batch?tokens=...` with an `ak_...` key. Earlier one-case `wait=true` runs were valid observations of the interactive endpoint, but did not represent exam batch traffic.
- A batch coalesces test cases sharing source, language and limits, compiling that student's program once per chunk. Match the portal's actual case count, time limits and poll cadence for capacity estimates.
- The deployed candidate routes `wait=true` singles to `submission_queue_fast`; async singles and batch groups go to `submission_queue`. Thus `JUDGE_WORKER_CONCURRENCY` governs exam batch traffic; `JUDGE_INTERACTIVE_WORKERS` governs waiting single requests. At 100 students/60 s, throughput stayed near baseline; the larger batch runs below establish capacity under their stated limits, not a causal gain from queue routing.
- Earlier `JUDGE_PRECOMPILE_BEFORE_ACQUIRE` tests used interactive deliveries, where the setting is gated off. They do not measure this batch path.
- Current objective is submissions/min. The 10/10 x80 runs now range from 3,862 to 4,190/min; the single 6/10 run was 4,029/min. The 6/10 value is inside the 10/10 run-to-run spread, so there is not yet a reliable throughput difference. Its p95 was lower in that one run, but host pressure was not captured for these latest trials.
- Latest reported setting: `JUDGE_STDIN_DIRECT_SINGLE=false` on both judges after rollback; both interactive worker counts are 10. The post-rollback x80 run was 4,034/min, inside the all-off control range and close to the direct-single-on run, so the flag showed no measurable throughput benefit.

## End-to-end path and available timings

1. Client sends base64 source and stdin to the API. API key authentication and decoding happen before the controller.
2. The API reserves any client quota, creates a Mongo ad-hoc submission row, asserts/checks the selected RabbitMQ queue, and waits for publisher confirmation.
3. For a single `wait=true` request, the API registers for the Redis completion event, reads the Mongo row, and waits; it checks Mongo again on notification or fallback timeout, then shapes and returns the GO-Judge response. Batch callers poll their tokens with GET requests.
4. A judge queue consumer (bulk for batch; interactive for `wait=true`) consumes the message, validates it, builds the ad-hoc stdin problem, claims/acquires a pooled sandbox, and prepares a per-submission workspace.
5. The judge compiles when required, uploads files/artifacts, runs the student program as a fresh process in the existing sandbox, captures output, applies the verdict, and stores/notifies the result.
6. The judge resets the sandbox and releases it to the pool; the API returns the result.

The judge already has `/stats` stage counters for queue age, acquire, prepare, upload, compile, sandbox/external compile, Java admission/queue/work, test execution, store/notify, reset/release, and whole delivery. These are cumulative; take before/after snapshots and compare count and total deltas. Stages can be nested, so do not add them blindly. Host CPU/PSI, memory/PSI, swap, fast-queue depth, and sandbox pool state are separate measurements.

The API side is not fully timed today: auth/decoding, quota, Mongo row creation, Rabbit queue check/publish-confirm, wait-for-completion and response shaping lack separate durations. The end-to-end load-test latency includes all of these, but cannot attribute them. Queue age starts at message publish, so it does not expose the pre-publish part of API work.

## Results log

The single-submission request-rate runs below used unique source per request and 45 seconds per measured step. Batch tests state their student count, cases, arrival ramp and poll interval. Raw JSON is under `loadtest/results/` (gitignored); preserve those files when cleaning temporary test artifacts.

| Experiment | Result | What it tells us |
|---|---|---|
| Saved baseline, 2026-11-28 07:38 UTC, Python/C++/Java at 1/10/20/40/80 | 34,286 total passed. At x80: Python 14,354/min (p50 321 ms, p95 411 ms); C++ 1,737/min (2,704/2,993 ms); Java 4,197/min (978/1,785 ms). From x40 to x80, C++ rose only 4%, versus Python 64% and Java 32%. | Stable comparison point. C++ has especially high compile-driven latency and plateaus earliest. [Raw baseline](../../loadtest/results/2026-11-28T07-38-29-282Z-full.json) |
| C++ full-header PCH and compile profiling | Full `<bits/stdc++.h>` PCH verified in use. Keep C++20, `-O2`, and the complete header. A smaller header appeared faster but changed semantics for valid conditional-compilation programs, so it was removed. Piping compiler intermediates saved only a few milliseconds. | Correctness constraints rule out the apparent large header shortcut. Total compile time was measured, but saved results do **not** separate PCH/header work, optimization/codegen, and link time. A phase-level profile is still pending. |
| Isolated C++ compiler quota, ABBA 2/4/4/2 CPUs, 8 workers, 96 unique builds per trial | 2 CPU: 197 builds/min, p50 2.40 s, p95 2.94 s. 4 CPU: 398 builds/min, p50 1.18 s, p95 1.46 s. No build failures; PCH used. Memory PSI stayed zero. | Compiler work scales with CPU quota in isolation. This does not prove that a judge-level setting can grant those CPUs; judge sandbox containers had no corresponding Docker CPU quota. [Summary](../../loadtest/results/cpp-capacity-complete-20261129T021107Z/summary.json) |
| Java compiler 2 vs 4 CPU/thread configurations | Isolated compile-only throughput rose from about 3,697 to 5,488 compiles/min. In full tests, x80 Java and mixed-language totals did not show a repeatable material gain; queue/admission became short under the later bounded configuration, with no fallbacks in saved runs. | More compiler CPUs help the isolated compiler but have not shown an end-to-end throughput win on shared hosts. Do not raise the cap based only on compile-only numbers. See `comparison-java-*` raw results and `paired-comparison.json`. |
| Host pressure and stage snapshot, 2026-11-28 16:27 UTC, mixed x80 | 4,074/min, p50 1,012 ms, p95 1,792 ms, 3,195/3,195 passed. Host CPU busy about 62–63%; CPU PSI present; memory PSI effectively zero and several GiB available. Pool/compiler outstanding work was zero after the run. | CPU contention is measurable; RAM and post-run cleanup were not constraints. [Summary](../../loadtest/results/resource-pressure-20261128T162645Z/resource-pressure-summary.json) |
| Detailed stage capture, 2026-11-28 16:45 UTC, mixed x80 | 4,087/min, p50 1,097 ms, p95 1,853 ms, 3,157/3,157 passed. C++ compile averaged 658 ms on deploy2 / 751 ms on deploy4; execution 23/20 ms. Python execution averaged 48 ms. Java admission/queue were negligible; compiler work about 46–52 ms and execution about 160–167 ms. Acquire waits were small. Queue age averaged about 0.5–0.7 s. | C++ compile dominates its judge work. Java compilation is no longer the main wait; Java startup/execution and shared CPU remain. Queueing contributes noticeable end-to-end latency. [Summary](../../loadtest/results/constraint-measure-20261128T164455Z/constraint-summary.json) |
| `JUDGE_WORKER_CONCURRENCY` 24/32, 32/32, and 16/24 experiments | Mixed x80 runs landed around 4,011–4,122/min with no failures and little consistent change. | These were not causal tests for the API load test: its messages use the fast/interactive queue. Bulk worker settings do not govern those deliveries. |
| `JUDGE_PRECOMPILE_BEFORE_ACQUIRE` on/off, both judges set to 24 bulk workers | On run: 3,973/min, p50 1,054 ms, p95 1,769 ms. Off run: 4,190/min, p50 966 ms, p95 1,917 ms. No failures. | **Invalid treatment comparison.** The feature is disabled for interactive deliveries (`!interactive` guard), so this toggle did not change the tested path. The difference is run-to-run noise/config context, not evidence for keeping or removing the feature. Both raw files: [on](../../loadtest/results/2026-11-29T03-01-11-697Z-mixed.json), [off](../../loadtest/results/2026-11-29T03-10-57-961Z-mixed.json). |
| Interactive workers 10/10 vs deploy2=6, deploy4=10; both bulk settings 24 | 10/10: 4,190/min, p50 966 ms, p95 1,917 ms, 3,257 passed. 6/10: 4,029/min, p50 1,059 ms, p95 1,724 ms, 3,117 passed. | Valid one-run comparison of the actual worker pool. Six on deploy2 lowered throughput ~4% but improved aggregate p95 ~10%. It is a throughput/latency tradeoff, not a throughput improvement. [10/10 raw](../../loadtest/results/2026-11-29T03-10-57-961Z-mixed.json), [6/10 raw](../../loadtest/results/2026-11-29T03-24-22-273Z-mixed.json). |
| Fresh 10/10 control and immediate repeat after deploy2 redeploy | First: 3,862/min, p50 1,099 ms, p95 1,792 ms, 2,994 passed. Repeat: 4,088/min, p50 1,040 ms, p95 1,803 ms, 3,156 passed. No failures in either run. | The two 10/10 controls differ by 5.9% in throughput. Combined with the earlier 4,190/min 10/10 result, this shows enough run-to-run variation that one 6/10 result cannot establish a throughput change. Raw: [first](../../loadtest/results/2026-11-29T03-33-30-470Z-mixed.json), [repeat](../../loadtest/results/2026-11-29T03-34-46-995Z-mixed.json). |
| Direct single enabled on deploy2 only; deploy4 off; interactive workers 10/10 | 4,174/min, p50 1,000 ms, p95 1,802 ms, 3,209/3,209 passed. | No clear throughput effect: the rate is inside the 10/10 control range (3,862–4,190/min), and only one judge ran the treatment. This smoke/load run checked the usual answer only; it is not full verdict-parity coverage for compile errors, runtime failures, TLE, or output limits. [Raw](../../loadtest/results/2026-11-29T03-41-00-833Z-mixed.json). |
| Direct single enabled on both judges; interactive workers 10/10 | 3,983/min, p50 1,043 ms, p95 1,804 ms, 3,073/3,073 passed. | No measured throughput or p95 improvement versus the all-off 10/10 controls (3,862–4,190/min; median 4,088/min). Do not keep this experimental flag for a throughput claim. [Raw](../../loadtest/results/2026-11-29T03-44-02-003Z-mixed.json). |
| Direct single disabled on both after redeploy; interactive workers 10/10 | 4,034/min, p50 1,061 ms, p95 1,741 ms, 3,104/3,104 passed. | Consistent with the saved all-off range and no meaningful difference from both-on (3,983/min). This confirms no measured gain from retaining the flag. [Raw](../../loadtest/results/2026-11-29T03-48-23-496Z-mixed.json). |
| Exam-shaped batch baseline before queue split, 100 students ramped over 60 s, 10 cases/student, mixed Python/C++/Java, 1 s polling | All 100 students and 1,000 cases passed. Elapsed 62.4 s; 96 completed students/min and 961 cases/min; result latency p50 1.79 s, p95 3.29 s; 111 poll requests. | First batch-and-poll baseline. Repeat the exact run after queue split before claiming improvement. [Raw](../../loadtest/results/2026-11-29T04-01-12-953Z-batch.json). |
| Unplanned default batch invocation after candidate push, 100 students ramped over 30 s, 10 cases/student, mixed Python/C++/Java, 1 s polling | All 100 students and 1,000 cases passed. Elapsed 31.8 s; offered 200 students/min, completed 189 students/min (including drain), 1,889 cases/min; result p50 1.64 s, p95 2.45 s. | `--help` unexpectedly started the default run. The deployed code version was not verified, so this is not attributed to either queue route and is not an A/B result. [Raw](../../loadtest/results/2026-11-29T04-15-36-413Z-batch.json). |
| Queue split deployed; matched 100-student/10-case run, 60 s ramp | 100/100 students and 1,000/1,000 cases passed; 98 students/min, 985 cases/min; p50 1.81 s, p95 3.03 s. | Versus the pre-change 60 s baseline (96 students/min, p95 3.29 s), throughput is effectively unchanged; one run each is not enough to attribute the p95 difference. [Raw](../../loadtest/results/2026-11-29T06-14-42-795Z-batch.json). |
| Queue split deployed; 1,000 students over 5 min, 10 cases/student, mixed Python/C++/Java | 1,000/1,000 students and 10,000/10,000 cases passed; 199 students/min, 1,988 cases/min; p50 2.12 s, p95 2.22 s. | Sustained 200 students/min for five minutes with no failures. [Raw](../../loadtest/results/2026-11-29T06-16-21-058Z-batch.json). |
| Queue split deployed; 1,000 students over 60 s, 10 cases/student, mixed Python/C++/Java | 1,000/1,000 students and 10,000/10,000 cases passed; 967 students/min including drain; p50 2.15 s, p95 2.53 s. | Handles a 1,000-student, one-minute arrival burst under the harness limits. [Raw](../../loadtest/results/2026-11-29T06-21-51-676Z-batch.json). |
| Queue split deployed; 5,000 students over 5 min, 10 cases/student, mixed Python/C++/Java | 5,000/5,000 students and 50,000/50,000 cases passed; 991 students/min including drain; p50 1.53 s, p95 3.08 s; 6,106 poll requests. | Supports 5,000 students arriving at 1,000/min over five minutes under the harness limits. This does not test all 5,000 arriving in one minute. [Raw](../../loadtest/results/2026-11-29T06-23-27-261Z-batch.json). |
| Queue split deployed; 5,000 over 3 min, client cap 300 (invalid arrival measurement) | All students passed, but scheduled-start delay p95 was 45.6 s. | The load generator's semaphore delayed requests, so this did not deliver the intended 1,667/min rate. Do not use its throughput as server capacity. [Raw](../../loadtest/results/2026-11-29T06-40-15-343Z-batch.json). |
| Queue split deployed; 5,000 over 3 min, client cap 2,000, 1 s polling | 4,990 students completed; 10 received HTTP 504 (8 during polling, 2 during POST); 49,900 known cases passed and 100 were unverified. Throughput 1,286 completed students/min including drain; p50 27.9 s, p95 51.5 s; start-delay p95 11 ms. | The generator reached the offered rate. At 1,667 arrivals/min, latency rose sharply; failures were transport errors, not observed wrong-answer or compile verdicts. The first runner version did not preserve tokens for verification. [Raw](../../loadtest/results/2026-11-29T06-45-20-007Z-batch.json). |
| Queue split deployed; same 5,000 over 3 min, client cap 2,000, 2 s polling | 4,979 completed; 20 HTTP 504s (19 during polling, 1 during POST) and 1 POST transport failure; 49,790 cases passed, 0 judged-wrong, 210 unverified by the runner. Throughput 1,251 completed/min; p50 32.1 s, p95 57.4 s; start-delay p95 11 ms; 32,635 poll requests. | Slower polling did not relieve overload: poll count fell only 8.6%, p95 rose 5.8 s, and transport errors increased. These are separate runs, so treat the difference as an overload signal, not a precise treatment effect. Afterward, all 190 tokens from the 19 poll-failed batches reached terminal status 3 (Accepted); outputs were not rechecked. The two POST failures had no tokens, so acceptance is unknown. [Raw](../../loadtest/results/2026-11-29T06-54-35-667Z-batch.json), [recovery check](../../loadtest/results/2026-11-29T06-54-35-667Z-batch-recovery.json). |
| Queue split deployed; 1,000 students over 60 s, 1 s polling control (two trials) | Both trials passed all 10,000 cases; 967 students/min including drain; p50 2.13–2.15 s; p95 2.25–2.53 s; 1,008–1,027 poll requests. | Control for the polling interval comparison. [First](../../loadtest/results/2026-11-29T06-21-51-676Z-batch.json), [repeat](../../loadtest/results/2026-11-29T06-35-10-725Z-batch.json). |
| Queue split deployed; 1,000 students over 60 s, poll interval 250 ms (two trials) | Both trials passed all 10,000 cases. Throughput 966–967 students/min including drain; p50 1.40–1.41 s; p95 2.25–2.32 s; 1,334–1,350 poll requests. | Median result visibility improved about 0.73 s versus the controls. p95 overlaps the 1 s controls, so there is no measured tail-latency win; poll traffic rose about 30%. The portal's actual poll interval still needs confirmation. [Trial 1](../../loadtest/results/2026-11-29T06-32-10-159Z-batch.json), [trial 2](../../loadtest/results/2026-11-29T06-33-35-111Z-batch.json). |
| Queue split deployed; 1,000 students over 60 s, poll interval 500 ms (one trial) | All 10,000 cases passed; 965 students/min including drain; p50 1.63 s, p95 2.72 s; 1,381 poll requests. | Intermediate polling did not improve tail latency in this single run. Keep the current portal interval until its actual cadence and host/API pressure are measured. [Raw](../../loadtest/results/2026-11-29T06-36-33-068Z-batch.json). |
| Event-backed long poll deployed; 5,000 students over 60 s (5,000/min), 10 cases/student, mixed languages, `wait_ms=10000`, max in-flight 5,000 | 2,913/5,000 finished with verified outputs; 2,087 clients failed during POST or result polling. Gateway/transport failures: 1,277 HTTP 504, 718 HTTP 502 (both served by Cloudflare), and 92 fetch failures. 29,130 cases verified accepted, none judged wrong; 20,870 were unverified in the initial run. Effective completed throughput 945 students/min; successful-result p50 76.7 s, p95 123.8 s; scheduled-start p95 18 ms. 13,590 GET attempts (12,453 responses, 1,137 failures). | POST failures: 581 HTTP 504, 320 HTTP 502, 49 transport; poll failures: 696 HTTP 504, 398 HTTP 502, 43 transport. Gateway responses took about 60 s (p50 60.2 s, p95 61.9 s) and had Cloudflare headers, with no API request ID. All 1,137 poll-failed batches were re-read afterward: 11,370 cases reached terminal Accepted; their outputs were not independently checked. The 950 POST failures had no tokens, so acceptance is unknown. Successful POSTs had p95 wall time 24.2 s while API timing showed p95 enqueue 2.1 s, auth 25 ms; the remaining request delay is not yet attributed. This confirms long polling alone does not remove overload gateway errors. [Raw](../../loadtest/results/2026-11-29T08-08-22-444Z-batch.json), [recovery](../../loadtest/results/2026-11-29T08-13-56-024Z-longpoll-recovery.json). |

## 2026-12-05/06 measurements (testing stack, deploy2 + deploy4, after `7e01624`)

Batch runner, 10 cases per student, mixed Python/C++/Java, `wait_ms=10000`, 1 s polling. Raw JSON is under `loadtest/results/e2e-20261205/` and `per-language-20261206/` (gitignored). Server-side CPU was not sampled in these runs.

| Run | Result |
|---|---|
| 1,000 students / 60 s | 1,000/1,000 passed; p50 1.2 s, p95 2.5 s |
| 5,000 students / 5 min | 5,000/5,000 passed; 996 completed/min; p50 0.8 s, p95 1.6 s |
| 1,500 / 60 s (stress) | all passed; 1,058/min; p50 13 s, p95 24 s |
| 2,500 / 60 s (stress) | all passed; 1,045/min; p50 43 s, p95 79 s |
| 5,000 / 60 s (stress) | all passed, 0 lost; 811/min; p50 119 s, p95 299 s. 22 POSTs and 69 polls needed retries; the POST retries reused the `Idempotency-Key` and were accepted once. The 2026-12-05 morning run of the same shape lost 68 students before nginx. |

Capacity is about 1,000 mixed students/min; above that the queue absorbs the burst and latency grows, with nothing lost.

Per language, one language at a time (programs/min = students/min; cases/min is x10):

| Language | Ceiling (programs/min) | Cases/min | Evidence |
|---|---|---|---|
| Python | ~1,730 | ~17,300 | 2,000 / 3,000 / 4,500 offered all completed 1,729-1,738/min |
| C++ | ~770 | ~7,700 | 900 offered: 750; 1,200 offered: 775 |
| Java | ~590 | ~5,900 | 800 offered: 592. The 1,000 step shows 401/min only because its long drain tail was averaged in. |

### C++ compile profile (deploy4 testing image, GCC 16.2, 1 CPU, idle host)

Capped throwaway container (1 CPU, 1 GB, no network, 10 MB log cap, labelled, removed afterwards). Program: `#include <bits/stdc++.h>` plus a read-and-double loop.

| Stage | Time |
|---|---|
| Full compile + link (`-pipe -std=gnu++20 -O2`) | ~383 ms |
| `-fsyntax-only` (precompiled-header load + parse) | ~313 ms (about 80%) |
| Optimise + codegen of the student's code | ~20 ms |
| Link | ~45 ms |
| Same source at `-O0` | ~1,570 ms (flags differ, so the PCH is not used) |
| Run the binary | 2 ms |

`-ftime-report` puts 87% in "lang. deferred": loading the ~142 MB `.gch`, not the student's code.

Linker: `gold` and `lld` are not in the image, `-fno-use-linker-plugin` and ld flags change nothing (45-48 ms). The ceiling for a faster linker is ~30 ms (8%); parked.

### Header unit instead of the PCH (built behind `JUDGE_CPP_HEADER_UNIT`, off by default)

**Built 2026-12-06.** `environments/cpp/Dockerfile` builds the interface into `/opt/judge-cpp/cmi` with a read-only module mapper (the build fails unless an include is really translated to an import). With `JUDGE_CPP_HEADER_UNIT=true` the stdin and function-mode compile commands add `-fmodules-ts -fmodule-mapper=...` only when `/opt/judge-cpp/stdcxx.map` and the interface exist, `prelude.h` is empty (stdin), and no `#define`/`#undef` precedes the first `<bits/stdc++.h>` include. Anything else keeps the PCH.

Validated on deploy4 with the real image build and the exact scripts the judge generates (one CPU, throwaway container, removed afterwards): 9 sources, same output everywhere, same compiler errors for the failing source; `#define int long long`, `#define protected public`, `#define _GLIBCXX_DEBUG`, no-`bits` and non-empty-`prelude.h` sources all fall back to the PCH and behave exactly as before. Stdin compile 381 -> 256 ms (8 runs each), function mode 437 -> 252 ms. Still to do: deploy the rebuilt `judge-cpp-env` to testing, set the flag on both testing judges, and repeat the C++-only capacity sweep (ceiling was ~770 programs/min).

Original experiment:

`g++ -std=gnu++20 -O2 -fmodules-ts -fmodule-header=system -xc++-system-header bits/stdc++.h` builds a 27 MB CMI in ~2.8 s (once). With it present, `#include <bits/stdc++.h>` is "translated to import" automatically.

| | PCH (today) | Header unit |
|---|---|---|
| Full compile + link | 387 ms | **256 ms (-34%)** |
| Compile only | 336 ms | 209 ms |
| Output of the test program | 42 8 | 42 8 |
| Artifact size | ~142 MB | ~27 MB |

Semantics probe: a program with `#define int long long` before the include fails to compile today (`'long long long' is too long`) and compiles with the header unit, because user macros no longer reach the header. The opposite risk is code that relies on a macro before the include to change the header (for example `#define private public`); it would no longer see the change. Needs a corpus check before any rollout. If the CMI is missing or stale, g++ with `-fmodules-ts` would rebuild it (~2.8 s) in the writable workspace, so rollout must use a read-only module mapper and a presence check, falling back to the PCH.

## What to do next

1. Keep production untouched. The testing stack handled 5,000 students over five minutes with no failures, but at 5,000 arrivals/min the long-poll run completed only 2,913 before 2,087 gateway/transport failures. Do not treat 5,000/min as supported.
2. The 502/504 pages came from Cloudflare after about 60 s, but the exact origin-side cause is unresolved. Capture host CPU/CPU PSI/memory PSI, API request logs, bulk-queue depth and judge `/stats` during a repeat before changing worker or compiler caps. This load runner cannot access those internal metrics.
3. Match the portal's actual per-case limits, test counts and poll cadence before extrapolating. At 2 s per case, ten same-source cases form one queue message/student; at longer limits, the API may split a batch into multiple messages and hit its 5,000-pending-message limit sooner.
4. At normal load, 250 ms polling lowered median visibility but not p95. Long polling at 5,000 arrivals/min still saw Cloudflare 502/504s; there is no matched interval-poll control at that rate, so its traffic reduction is not yet a causal comparison. A follow-up GET recovered every poll-failed batch to terminal Accepted, showing why the portal must retry safe result reads.
5. POST gateway failures remain ambiguous: 950 create requests failed before returning tokens, so the caller cannot tell whether each batch was accepted. Add an idempotency key before allowing the portal to retry POST safely.
6. Profile C++ phases separately (PCH/header, optimization/codegen, link). Keep C++20, `-O2`, and the complete standard header. Do not change worker/compiler caps without host metrics and a matched mixed-language batch result.

All experiments stay on the testing stack, with unique labels, hard request timeouts, unique-source traffic, and student programs in fresh existing sandboxes. Do not change production or Dokploy production settings. Java's resident compiler remains annotation-processing-disabled and never runs student code.

### Linker (2026-12-06, deploy4, one core)

Link only: bfd 45 ms, gold 14 ms, lld 25 ms. Full compile+link with the header unit: 254 / 224 /
231 ms. Output identical on a simple program and on one with threads, math, exceptions and regex.
Adopted gold: the C++ image installs `binutils-gold`, and both compile commands add
`-fuse-ld=gold` only when `/usr/bin/ld.gold` exists (`cppGoldProbe`), so older images are
unchanged. It needs no env flag; it takes effect when the C++ image is rebuilt.

### C++ capacity after header unit + gold (2026-12-06, deploy4 testing worker)

C++ only, 10 cases per program, 60 s ramp, `wait_ms=10000`, 1 s polling. Both `JUDGE_CPP_HEADER_UNIT=true` and the gold image were on (deploy4; deploy2 was not checked).

| Offered/min | Completed/min | Passed | e2e p50 / p95 |
|---|---|---|---|
| 900 | 883 | 900/900 | 1.2 s / 1.4 s |
| 1,200 | 1,176 | 1,200/1,200 | 1.2 s / 1.5 s |
| 1,600 | 1,325 | 1,600/1,600 | 8.1 s / 12.1 s |

Before (same shape): 900 offered gave 750/min and 1,200 offered gave 775/min. The ceiling is now at least ~1,300 programs/min (about 1.7x), and 1,200/min is still served without queueing. No failures, retries or lost submissions.

### Java: one JVM per submission (2026-12-06)

Cause of the Java ceiling (~590 programs/min): `stdinRunnerScript` runs all cases in one exec but starts a new `java` process per case, about 100 ms each on one core. Function-mode Java already runs every case in one JVM (the batch harness).

JVM flag experiments (deploy4, 1 CPU, 40 runs each, 10-case-sized program): only `-XX:TieredStopAtLevel=1` helps (106 -> 78 ms) and it makes a 0.6 s CPU-heavy program 17% slower, so it is not used (exam problems are complex). Code-cache flags, `-XX:-UsePerfData`, `-Xss`, `CICompilerCount` and no-verify changed nothing. The class-data archive works (738 of 756 classes shared) but the JDK's default archive covers almost the same classes (748 of 780), so a run without it is no slower.

`environments/java/runner/JudgeRunner.java` runs the cases of a stdin submission in one JVM and prints the same result lines as the script. Per case it gives a fresh class loader (static fields start clean), System.in/out/err on the case's input and capture buffers, a thread group (non-daemon threads are waited for, leftovers stopped), the exit code a separate JVM would report (uncaught exception 1, `System.exit(n)` n, output past the cap 141), and restores locale, time zone and system properties. A JVM that dies (halt, OOM kill, a case past its time limit) ends the run and the judge's existing resume logic starts a new one after that test. Off by default: `JUDGE_JAVA_ONE_JVM=true`, and needs a `judge-java-env` image built from this commit (an older image falls back to one JVM per case).

Checked on deploy4 against one `java` per case on 10 programs (echo, statics, `System.exit(3)`, uncaught exception with stack trace, a thread outliving main, BufferedReader and stderr, locale and property changes, a second class with statics, a non-public Main calling `Runtime.exit(0)`, StackOverflowError caught): stdout, stderr and exit codes identical, stack traces included. Endless output is cut at the cap with exit 141.

Known differences: a shutdown hook registered by student code runs when the runner exits, not after its own case; code that replaces the security manager can make `System.exit` end the whole run (the judge then reruns the remaining cases).

### Java capacity with the one-JVM runner (2026-12-06, deploy4 testing worker, `JUDGE_JAVA_ONE_JVM=true`)

Java only, 10 cases per program, 60 s ramp, `wait_ms=10000`, 1 s polling. Deploy2 was not checked.

| Offered/min | Completed/min | Passed | e2e p50 / p95 |
|---|---|---|---|
| 100 | 100 | 100/100 | 0.6 s / 1.2 s |
| 800 | 794 | 800/800 | 0.8 s / 1.2 s |
| 1,200 | 1,066 | 1,200/1,200 | 4.1 s / 7.7 s |
| 1,600 | 1,108 | 1,600/1,600 | 14.5 s / 25.8 s |

Before (same shape): 800 offered gave 592/min. The ceiling is now ~1,100 programs/min (about 1.9x), and 800/min is served without queueing. No failures, retries or lost submissions.

Caveat (added 2026-12-06 11:35 UTC): deploy4 is shared. A foreign job (`necro-video/tts-test`, ~1,000% CPU) started on it around 11:12 UTC, after the 800/min step and during the 1,200 and 1,600 steps, and the host load was ~12 on 12 CPUs. Treat the 1,200 and 1,600 rows, and the ~1,100/min ceiling, as measured under noise (the true ceiling is probably higher); the 100 and 800 rows are clean. The stage timings captured afterwards (Java/Python/C++ at 300/min, load ~12) are inflated and were not used. Repeat the Java 1,200/1,600 steps and the stage capture on a quiet host.

### Java re-measured on a quiet host (2026-12-06 13:00-13:15 UTC, deploy4 load < 1 before each run)

Replaces the 1,200 and 1,600 rows above (the foreign job had finished). Same shape: Java only, 10 cases, 60 s ramp.

| Offered/min | Completed/min | Passed | e2e p50 / p95 |
|---|---|---|---|
| 1,200 | 1,187 | 1,200/1,200 | 0.6 s / 1.0 s |
| 1,600 | 1,571 | 1,600/1,600 | 1.6 s / 2.3 s |
| 2,200 | 1,674 | 2,200/2,200 | 9.9 s / 17.3 s |
| 3,000 | 1,696 | 3,000/3,000 | 23.5 s / 42.9 s |

The Java ceiling with the one-JVM runner is ~1,700 programs/min (was ~590, about 2.9x), the same as Python. Nothing lost, no retries.

Judge stage averages per submission at 300/min, 10 cases, quiet host (deploy4's half, n=150 each; stages nest):

| Language | delivery | execute_tests | compile | upload | reset/release | store/notify | queue age |
|---|---|---|---|---|---|---|---|
| Java | 495 ms | 405 | 72 | 40 | 12 | 5 | 2.3 |
| Python | 259 ms | 249 | - | - | 5 | 4 | 2.2 |
| C++ | 365 ms | 55 | 302 | - | 4 | 4 | 1.8 |

Queueing is not a cost at these rates (about 2 ms). Python spends its time starting 10 interpreters (about 25 ms each); Java's remaining cost is in execution (one JVM start plus 10 cases); C++ is compile-dominated.

### Where the C++ compile stage goes (2026-12-06, deploy4 quiet host)

Judge `compile` stage for C++ averages 302 ms (header unit + gold on). The same compile script run in a throwaway container with the pool's settings (1 CPU quota, read-only root, tmpfs /app, no network, caps dropped), 20 runs, minus the 50 ms a bare `docker exec` costs: judge script 228-233 ms; header unit without gold ~258 ms; neither ~390 ms. So about 230 ms is g++ itself (mostly importing the iostream closure from the header unit) and about 70 ms is the judge's own steps. One of those is the `docker update` that sets the memory limit before compiling (19 ms each, two per submission = 39 ms, one before compile and one before run); the rest is the upload and the exec round trip. The runtime is runc, not gVisor.

### Python: where 25 ms per case goes (deploy4, one core, 10 cases, minus 51 ms of `docker exec`)

Judge's stdinRunnerScript running `python3 solution.py` 10 times: ~150-165 ms. A bare shell loop of the same 10 runs: ~119 ms (interpreter start ~12 ms each). `python3 -S -E`: ~75 ms. `/bin/true` loop: ~1 ms. One interpreter running all 10 cases through `runpy`: ~21 ms. So the shell loop adds about 40 ms (head, base64, subshells) and interpreter start about 120 ms; a single long-lived interpreter that forks per case would remove most of the 120 and keep per-case process isolation.

### Python: one interpreter, one fork per case (2026-12-06)

`environments/python/runner/judge_runner.py` starts Python once per submission and forks for each case, printing the same result lines as `stdinRunnerScript`. A fork is a process of its own, so each case has real stdin/stdout/stderr, its own exit code, and a crash or out-of-memory kill ends only that case; the interpreter shuts down normally (buffers flushed, atexit handlers, non-daemon threads joined). Off by default: `JUDGE_PY_FORK=true`, and it needs a `judge-py-env` image built from this commit (an older image falls back to one interpreter per case).

Checked on deploy4 against a separate `python /path/solution.py` per case, on 20 programs: `input()`, `sys.stdin.read`, `sys.stdin.buffer`, `open(0)`, `sys.exit(3)`, `sys.exit("msg")`, `os._exit(5)`, an uncaught exception with traceback, a chained exception, a syntax error, `__name__ == "__main__"` and `__file__`, stderr output, output without a newline, a non-daemon thread outliving the script, an atexit handler, a caught RecursionError, `os.kill(SIGKILL)` (exit 137), EOF on empty input, `sys.argv`/`sys.path[0]`, and state set in one case not reaching the next. Stdout, stderr and exit code identical on all 20, traceback text included. Endless output is cut at the cap and the program gets BrokenPipeError, as behind `head -c`.

### Python capacity with the fork runner (2026-12-06 13:35-13:42 UTC, deploy4 load < 2 before each run, `JUDGE_PY_FORK=true`)

Python only, 10 cases per program, 60 s ramp, `wait_ms=10000`, 1 s polling. Deploy2 was not checked.

| Offered/min | Completed/min | Passed | e2e p50 / p95 |
|---|---|---|---|
| 300 | 295 | 300/300 | 1.15 s / 1.23 s |
| 1,800 | 1,767 | 1,800/1,800 | 1.15 s / 1.32 s |
| 3,000 | 2,947 | 3,000/3,000 | 1.15 s / 1.34 s |
| 4,500 | 4,141 | 4,500/4,500 | 4.1 s / 5.3 s |

Before (same shape): ceiling ~1,730/min. Now 3,000/min is served with no queueing and the ceiling is at least ~4,100/min (about 2.4x). Judge stage averages at 300/min (n=150): execute_tests 249 -> 153 ms, delivery_total 259 -> 164 ms. No failures, retries or lost submissions.
