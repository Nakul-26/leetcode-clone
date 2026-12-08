"""Compares the batched runners against plain one-process-per-case runs.

usage: drive.py <py|java> <image> <root> [runner-dir-on-host] [only-name ...]
For each program under <root>/<lang>/, one container runs every case twice: plain (python prog.py /
java Main, one process per case) and through the runner, then the results are compared.
"""
import base64
import glob
import json
import os
import subprocess
import sys

lang, image, root = sys.argv[1:4]
root = os.path.abspath(root)
override = os.path.abspath(sys.argv[4]) if len(sys.argv) > 4 and sys.argv[4] != "-" else None
only = set(sys.argv[5:])

PLAIN_PY = 'python prog.py < judge-input-$k > plain-$k.out 2> plain-$k.err; echo $? > plain-$k.code'
RUN_PY = 'python /opt/judge-py/judge_runner.py 1 $n 65536 65536 prog.py 2> runner.err > runner.stdout'
PLAIN_JAVA = ('timeout 20 java -cp /usr/share/java/gson.jar:. Main < judge-input-$k > plain-$k.out 2> plain-$k.err; '
              'echo $? > plain-$k.code')
RUN_JAVA = ('timeout 60 java --add-opens java.base/java.lang=ALL-UNNAMED -cp /usr/share/java/gson.jar:/opt/judge-java/runner JudgeRunner 1 $n 65536 65536 Main '
            '2> runner.err > runner.stdout')


def script():
    n = 'n=$(ls judge-input-* | wc -l); '
    if lang == "py":
        return n + 'for k in $(seq 1 $n); do timeout 20 ' + PLAIN_PY + '; done; timeout 60 ' + RUN_PY
    return ('javac -cp /usr/share/java/gson.jar Main.java 2> javac.err; ' + n +
            'for k in $(seq 1 $n); do ' + PLAIN_JAVA + '; done; ' + RUN_JAVA)


def text(b):
    return b.decode("utf-8", "replace")


def show(s, limit=300):
    s = s if len(s) <= limit else s[:limit] + "...(%d more)" % (len(s) - limit)
    return json.dumps(s, ensure_ascii=False)


bad = 0
total = 0
for d in sorted(glob.glob(os.path.join(root, lang, "*"))):
    name = os.path.basename(d)
    if only and name not in only:
        continue
    for f in glob.glob(os.path.join(d, "plain-*")) + glob.glob(os.path.join(d, "runner.*")):
        os.remove(f)
    cmd = ["docker", "run", "--rm", "--network", "none", "--memory", "768m", "--cpus", "1", "--pids-limit", "256",
           "--user", "root", "-v", d + ":/w", "-w", "/w"]
    if override:
        target = "/opt/judge-py" if lang == "py" else "/opt/judge-java/runner"
        cmd += ["-v", override + ":" + target + ":ro"]
    cmd += ["--entrypoint", "sh", image, "-c", script()]
    try:
        subprocess.run(cmd, capture_output=True, timeout=240)
    except subprocess.TimeoutExpired:
        print("TIMEOUT", name)
        continue
    n = len(glob.glob(os.path.join(d, "judge-input-*")))
    results = {}
    try:
        with open(os.path.join(d, "runner.err"), "rb") as fh:
            for line in fh.read().splitlines():
                try:
                    j = json.loads(line)
                except ValueError:
                    results.setdefault("junk", []).append(text(line))
                    continue
                if "test" in j:
                    results[j["test"]] = (j["exit"], base64.b64decode(j["out"]), base64.b64decode(j["err"]))
    except OSError:
        pass
    for k in range(1, n + 1):
        total += 1
        try:
            pcode = int(open(os.path.join(d, "plain-%d.code" % k)).read().strip())
            pout = open(os.path.join(d, "plain-%d.out" % k), "rb").read()
            perr = open(os.path.join(d, "plain-%d.err" % k), "rb").read()
        except (OSError, ValueError):
            print("NOPLAIN", name, k)
            bad += 1
            continue
        if k not in results:
            print("DIFF %s case %d: runner gave no result (junk=%s)" % (name, k, results.get("junk")))
            bad += 1
            continue
        rcode, rout, rerr = results[k]
        problems = []
        if pcode != rcode:
            problems.append("exit plain=%s runner=%s" % (pcode, rcode))
        if pout != rout:
            problems.append("stdout plain=%s runner=%s" % (show(text(pout)), show(text(rout))))
        if perr != rerr:
            problems.append("stderr plain=%s runner=%s" % (show(text(perr)), show(text(rerr))))
        if problems:
            bad += 1
            print("DIFF %s case %d:\n    %s" % (name, k, "\n    ".join(problems)))
print("compared %d cases, %d differ" % (total, bad))
