# Runner edge-case comparison

Checks that the batched stdin runners (`JUDGE_JAVA_ONE_JVM`, `JUDGE_PY_FORK`) behave like a plain
one-process-per-case run: same exit code, stdout and stderr, over ~45 programs (exit codes,
tracebacks, EOF, threads, static state, shutdown hooks, main-method rules, deep recursion, ...).

```sh
python3 gen.py out                       # writes out/py/* and out/java/*
python3 drive.py py   <judge-py-env image>   out [runner-dir|-] [program ...]
python3 drive.py java <judge-java-env image> out [runner-dir|-] [program ...]
```

`runner-dir` mounts a directory over `/opt/judge-py` or `/opt/judge-java/runner` (for Java,
compile `JudgeRunner.java` into it first), so a change can be checked without rebuilding the image.
Needs Docker and python3 on the host; absolute paths are used for the mounts. Run it on a quiet
server (`uptime`), not the laptop.

Expected differences (the same as the shell loop's): a program that writes past the stdout/stderr
cap is ended (`big_output`, `big_stderr` for Python), and `frame_depth` shows the launcher's frames.
