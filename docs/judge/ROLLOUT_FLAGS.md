# Rolling out the judge speed-ups and hardening switches

Everything below is **off by default** and was measured on the testing stack only (2026-12-06,
see `STDIN_THROUGHPUT_EXPERIMENTS.md`). Production does not have any of it until it is deployed
on purpose. Each switch needs an image built from the same commit as the judge, plus its
environment variable on **every** judge (deploy2's GO Judge and each worker such as deploy4's).
An image without the new files falls back to the old behaviour, so a half-finished rollout is
safe, just not faster.

| Switch | Needs image | Effect (deploy4, 10 cases/program) | Falls back when |
|---|---|---|---|
| `JUDGE_CPP_HEADER_UNIT=true` | `judge-cpp-env` | C++ compile 380 -> ~230 ms; ceiling ~770 -> 1,300+/min. Also installs and uses the gold linker (no flag; used when the image has it). | image has no header unit; source has a `#define`/`#undef` before `#include <bits/stdc++.h>` |
| `JUDGE_JAVA_ONE_JVM=true` | `judge-java-env` | one JVM per submission instead of per case; ceiling ~590 -> ~1,700/min | image has no `/opt/judge-java/runner` |
| `JUDGE_PY_FORK=true` | `judge-py-env` | one interpreter, one fork per case; ceiling ~1,730 -> 4,100+/min | image has no `/opt/judge-py/judge_runner.py` |
| `JUDGE_INTERNAL_TOKEN=<secret>` | none | judge `/run`, `/raw-run`, `/stats` need `X-Judge-Token`; set the same value on the API and the judge | unset = open, as before |
| `API_HOST_BIND=127.0.0.1` | none | API host port only on localhost (Traefik still reaches it over the compose network) | default `0.0.0.0` = as before |

`JUDGE_MERGED_EXECS=true` and `JUDGE_AGENT_LANGS=all` are already set on both servers.

## Order

1. Deploy the **testing** stack first (it is the rehearsal): redeploy the judge and the workers so the images rebuild, then set the variables.
2. Check each switch took effect (below), run a small load test (`npm run loadtest:batch -- --students=300 --cases=10 --ramp-seconds=60 --langs=<lang>`), and compare outputs with the old path if anything looks off.
3. Production: only after the exam portal that calls it has been updated. Deploy one switch at a time, not during an exam, and keep the previous values to hand for rollback.

## Checking a switch took effect

On the host running the judge (replace the container name; `docker ps` lists them):

```sh
# variable reached the judge process
docker exec <judge-service-go-container> sh -c 'env | grep -E "JUDGE_(CPP_HEADER_UNIT|JAVA_ONE_JVM|PY_FORK|INTERNAL_TOKEN)"'
# the rebuilt image has the files
docker exec <a judge-cpp-env container>  ls /opt/judge-cpp/cmi/stdcxx.gcm; ls -l /usr/bin/ld.gold
docker exec <a judge-java-env container> ls /opt/judge-java/runner
docker exec <a judge-py-env container>   ls /opt/judge-py
```

Judge stage timings (`/stats` on the judge's `HEALTH_PORT`, 8081; add `-H "X-Judge-Token: ..."` once a token is set) show the effect: take two snapshots around a run and compare `execute_tests` and `compile` per submission.

## Rolling back

Set the variable back to `false` (or unset it) and redeploy or restart the judge; the old path is
still in the code and the images keep working. No data or database change is involved.

## Known differences from the old path

* **Java runner:** a shutdown hook the student registers runs when the whole run ends, not after
  its own case; code that replaces the security manager can make `System.exit` end the whole run
  (the judge then reruns the remaining cases). Student code can write forged result lines to the
  real stderr; it would still need the hidden expected output to pass.
* **Python fork runner:** none known; each case is a process of its own, checked against separate
  runs on 20 programs.
* **C++ header unit:** a macro defined before the include no longer reaches the header, which is
  why such sources keep the old precompiled header.

## Housekeeping on shared servers

deploy4 is shared with other jobs. Check `uptime` before benchmarking; a foreign job at ~1,000%
CPU halved a result on 2026-12-06.
