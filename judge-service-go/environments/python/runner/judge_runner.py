"""Runs a stdin submission's test cases from one interpreter that forks once per case.

Python start-up is about 12 ms per case, plus the shell loop around it; here the interpreter
starts once and each case is a fork of it. A fork is a process of its own, so a case gets what a
separate "python solution.py < input" gives it: real stdin, stdout and stderr (file descriptors
0, 1 and 2), its own exit code, a crash or out-of-memory kill that ends only that case, and a
normal interpreter shutdown (buffers flushed, atexit handlers run, non-daemon threads joined).

It speaks the protocol of stdinRunnerScript (stdin_runner.go): arguments are the first and last
test number, the stdout and stderr caps in bytes, then the script. The input of test k is the
file judge-input-k in the working directory. After each case one line goes to the real stderr,
{"test":n,"exit":code,"out":base64,"err":base64}, n counted from 1 within this run, as the
script prints it. A first line {"ready":true} tells the judge start-up is over. Output past a cap
is dropped and the pipe closed, as the script's "head -c" did (the program's next write fails).
"""
import base64
import builtins
import os
import select
import sys
import traceback
import types
from importlib.machinery import SourceFileLoader


def emit(line):
    data = line.encode("ascii")
    while data:
        n = os.write(2, data)
        data = data[n:]


def exit_status(exc):
    """The exit status the interpreter gives for SystemExit(code)."""
    code = exc.code
    if code is None:
        return 0
    if isinstance(code, int):
        return code & 0xFF
    try:
        sys.stderr.write(str(code) + "\n")
    except Exception:
        pass
    return 1


def execute(path):
    """Runs the script like "python path" does and returns the exit status."""
    # "python script.py" gives the script an absolute path (3.9+), which shows in tracebacks and __file__.
    full = os.path.abspath(path)
    sys.argv = [path]
    sys.path[0] = os.path.dirname(full)
    main = types.ModuleType("__main__")
    main.__file__ = full
    main.__builtins__ = builtins
    main.__loader__ = SourceFileLoader("__main__", full)
    sys.modules["__main__"] = main
    # The launcher's own frames sit below the script's, so give back that much recursion depth:
    # a script that recurses 990 deep must not fail only because it runs under the launcher.
    depth = 0
    frame = sys._getframe()
    while frame is not None:
        depth += 1
        frame = frame.f_back
    # (+1: the exec() call itself counts one level in CPython's recursion check.)
    sys.setrecursionlimit(sys.getrecursionlimit() + depth + 1)
    try:
        with open(path, "rb") as f:
            source = f.read()
        code = compile(source, full, "exec")
        exec(code, main.__dict__)
        return 0
    except SystemExit as exc:
        return exit_status(exc)
    except BaseException:
        etype, value, tb = sys.exc_info()
        # Drop this launcher's own frame, so the trace starts at the script as it does normally.
        traceback.print_exception(etype, value, tb.tb_next if tb else None)
        return 1


def child(k, in_fd, out_w, err_w, path):
    os.dup2(in_fd, 0)
    os.dup2(out_w, 1)
    os.dup2(err_w, 2)
    os.closerange(3, 1024)
    # A normal interpreter exit from here: flush, atexit handlers, non-daemon threads.
    sys.exit(execute(path))


def collect(out_r, err_r, out_cap, err_cap):
    bufs = {out_r: (bytearray(), out_cap), err_r: (bytearray(), err_cap)}
    open_fds = set(bufs)
    while open_fds:
        ready, _, _ = select.select(list(open_fds), [], [])
        for fd in ready:
            data = os.read(fd, 65536)
            buf, cap = bufs[fd]
            if data:
                room = cap - len(buf)
                if room > 0:
                    buf += data[:room]
            if not data or len(buf) >= cap:
                open_fds.discard(fd)
                os.close(fd)
    return bytes(bufs[out_r][0]), bytes(bufs[err_r][0])


def status_code(status):
    if os.WIFEXITED(status):
        return os.WEXITSTATUS(status)
    if os.WIFSIGNALED(status):
        return 128 + os.WTERMSIG(status)
    return 255


def main():
    first, last, out_cap, err_cap = (int(a) for a in sys.argv[1:5])
    path = sys.argv[5]
    emit('{"ready":true}\n')
    for k in range(first, last + 1):
        try:
            in_fd = os.open("judge-input-%d" % k, os.O_RDONLY)
        except OSError:
            in_fd = os.open(os.devnull, os.O_RDONLY)
        out_r, out_w = os.pipe()
        err_r, err_w = os.pipe()
        pid = os.fork()
        if pid == 0:
            os.close(out_r)
            os.close(err_r)
            child(k, in_fd, out_w, err_w, path)
            os._exit(1)  # not reached: child ends with sys.exit
        os.close(in_fd)
        os.close(out_w)
        os.close(err_w)
        out, err = collect(out_r, err_r, out_cap, err_cap)
        _, status = os.waitpid(pid, 0)
        b64 = lambda b: base64.b64encode(b).decode("ascii")
        emit('{"test":%d,"exit":%d,"out":"%s","err":"%s"}\n' % (k - first + 1, status_code(status), b64(out), b64(err)))


if __name__ == "__main__":
    main()
