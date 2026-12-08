"""Writes the edge-case programs: <out>/<lang>/<name>/{prog file, judge-input-k files}."""
import os
import sys

out = sys.argv[1]

PY = {
    "recursion_depth": (r'''
def f(n):
    return 0 if n == 0 else 1 + f(n - 1)
print(f(int(input())))
''', ["900", "980", "990", "994", "996", "1200"]),
    "main_guard": (r'''
print(__name__)
if __name__ == "__main__":
    print("main ran")
''', [""]),
    "builtins_module": (r'''
print(type(__builtins__).__name__)
print(__file__)
print(__doc__)
print(__package__, __spec__ is None, __loader__ is None)
''', [""]),
    "eof_input": (r'''
a = input()
b = input()
print(a, b)
''', ["only one line\n", "x\ny\n", ""]),
    "exit_codes": (r'''
import sys, os
n = int(sys.stdin.read().strip() or 0)
print("before")
if n == 1: sys.exit(3)
if n == 2: os._exit(4)
if n == 3: raise ValueError("boom")
if n == 4: sys.exit("message to stderr")
if n == 5: sys.exit(300)
if n == 6: sys.exit(None)
if n == 7: raise SystemExit(True)
print("after")
''', ["0", "1", "2", "3", "4", "5", "6", "7"]),
    "traceback_text": (r'''
def a(x):
    return b(x)
def b(x):
    return 1 // x
print(a(int(input())))
''', ["0", "2"]),
    "syntax_error": (r'''
print("a"
''', [""]),
    "atexit_threads": (r'''
import atexit, threading, time, sys
atexit.register(lambda: print("atexit ran"))
def work():
    time.sleep(0.05)
    print("thread done")
threading.Thread(target=work).start()
sys.stdout.write("no newline at end")
''', ["", ""]),
    "daemon_thread": (r'''
import threading, time
threading.Thread(target=lambda: time.sleep(60), daemon=True).start()
print("main done")
''', [""]),
    "stdin_variants": (r'''
import sys
data = sys.stdin.buffer.read()
print(len(data), sys.stdin.fileno(), sys.stdin.isatty())
print(sys.stdin.read() == "")
''', ["abc", "", "line1\nline2\n", "x" * 100000]),
    "open_fd0": (r'''
print(open(0).read().upper(), end="")
''', ["hello\n", "multi\nline\n"]),
    "global_state": (r'''
import random
counter = globals().get("counter", 0) + 1
print(counter)
cache = {}
cache[1] = 2
print(len(cache))
''', ["", "", ""]),
    "stack_thread": (r'''
import sys, threading
sys.setrecursionlimit(10**6)
threading.stack_size(2**26)
def f(n): return 0 if n == 0 else 1 + f(n - 1)
def run():
    print(f(int(input())))
t = threading.Thread(target=run); t.start(); t.join()
''', ["50000", "100000"]),
    "big_output": (r'''
import sys
sys.stdout.write("0123456789" * 20000)
print("tail")
''', [""]),
    "big_stderr": (r'''
import sys
sys.stderr.write("e" * 200000)
print("done")
''', [""]),
    "unicode_io": (r'''
import sys
s = input()
print(s[::-1], len(s), sys.stdout.encoding, sys.stdin.encoding)
''', ["héllo 世界", "plain"]),
    "set_order_random": (r'''
import random
random.seed(5)
print(random.random())
print(sorted({"b", "a", "c"}))
''', ["", ""]),
    "sys_modules_main": (r'''
import sys
print(sys.modules["__main__"].__name__, sys.argv)
print(sys.path[0] == __import__("os").getcwd())
''', [""]),
    "print_flush_order": (r'''
import sys
print("out1")
print("err1", file=sys.stderr)
print("out2")
sys.stderr.write("err2\n")
''', [""]),
    "runtime_error_after_output": (r'''
print("partial")
x = [][1]
''', [""]),
    "memory_error": (r'''
x = bytearray(10 ** 12)
''', [""]),
    "recursion_error_caught": (r'''
def f(n): return f(n + 1)
try:
    f(0)
except RecursionError:
    print("caught")
''', [""]),
}

JAVA = {
    "scanner_ints": (r'''
import java.util.*;
public class Main {
    public static void main(String[] args) {
        Scanner sc = new Scanner(System.in);
        long s = 0;
        while (sc.hasNextInt()) s += sc.nextInt();
        System.out.println(s);
    }
}
''', ["1 2 3\n", "", "10\n20\n30\n", "5"]),
    "buffered_reader": (r'''
import java.io.*;
public class Main {
    public static void main(String[] args) throws IOException {
        BufferedReader br = new BufferedReader(new InputStreamReader(System.in));
        String line; int n = 0;
        while ((line = br.readLine()) != null) { n += line.length(); }
        System.out.println(n);
    }
}
''', ["abc\nde\n", "", "x"]),
    "static_state": (r'''
public class Main {
    static int counter = 0;
    static final java.util.List<Integer> items = new java.util.ArrayList<>();
    public static void main(String[] args) {
        counter++; items.add(counter);
        System.out.println(counter + " " + items.size());
    }
}
''', ["", "", ""]),
    "exit_codes": (r'''
import java.util.*;
public class Main {
    public static void main(String[] args) throws Exception {
        int n = new Scanner(System.in).nextInt();
        System.out.println("before");
        if (n == 1) System.exit(3);
        if (n == 2) throw new IllegalStateException("boom");
        if (n == 3) { Thread t = new Thread(() -> System.exit(5)); t.start(); t.join(); }
        if (n == 4) throw new Exception("checked", new RuntimeException("cause"));
        if (n == 5) { int[] a = new int[1]; a[2] = 1; }
        if (n == 6) Runtime.getRuntime().exit(7);
        if (n == 7) System.exit(300);
        System.out.println("after");
    }
}
''', ["0", "1", "2", "3", "4", "5", "6", "7"]),
    "threads": (r'''
public class Main {
    public static void main(String[] args) throws Exception {
        Thread t = new Thread(() -> {
            try { Thread.sleep(80); } catch (InterruptedException e) {}
            System.out.println("worker done");
        });
        t.start();
        Thread d = new Thread(() -> { try { Thread.sleep(60000); } catch (InterruptedException e) {} });
        d.setDaemon(true); d.start();
        System.out.println("main done");
    }
}
''', ["", ""]),
    "thread_uncaught": (r'''
public class Main {
    public static void main(String[] args) throws Exception {
        Thread t = new Thread(() -> { throw new RuntimeException("in thread"); });
        t.start(); t.join();
        System.out.println("main continues");
    }
}
''', [""]),
    "static_init_fails": (r'''
public class Main {
    static int x = 1 / Integer.parseInt("0");
    public static void main(String[] args) { System.out.println("unreachable"); }
}
''', [""]),
    "non_public_main": (r'''
public class Main {
    static void main(String[] args) { System.out.println("ran"); }
}
''', [""]),
    "non_static_main": (r'''
public class Main {
    public void main(String[] args) { System.out.println("ran"); }
}
''', [""]),
    "int_main": (r'''
public class Main {
    public static int main(String[] args) { System.out.println("ran"); return 1; }
}
''', [""]),
    "varargs_main": (r'''
public class Main {
    public static void main(String... args) { System.out.println("ran " + args.length); }
}
''', [""]),
    "stack_overflow": (r'''
public class Main {
    static int depth = 0;
    static void f() { depth++; f(); }
    public static void main(String[] args) {
        try { f(); } catch (StackOverflowError e) { System.out.println("overflow " + (depth > 1000)); }
    }
}
''', [""]),
    "uncaught_stack_overflow": (r'''
public class Main {
    static int f(int n) { return f(n + 1) + 1; }
    public static void main(String[] args) { System.out.println(f(0)); }
}
''', [""]),
    "shutdown_hook": (r'''
public class Main {
    public static void main(String[] args) {
        Runtime.getRuntime().addShutdownHook(new Thread(() -> System.out.println("hook ran")));
        System.out.println("main done");
    }
}
''', ["", ""]),
    "replace_system_out": (r'''
import java.io.*;
public class Main {
    public static void main(String[] args) {
        PrintStream orig = System.out;
        System.setOut(new PrintStream(new ByteArrayOutputStream()));
        System.out.println("hidden");
        System.setOut(orig);
        System.out.println("visible");
    }
}
''', ["", ""]),
    "big_output": (r'''
public class Main {
    public static void main(String[] args) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < 20000; i++) sb.append("0123456789");
        System.out.print(sb);
        System.out.println("tail");
    }
}
''', [""]),
    "unicode_io": (r'''
import java.util.*;
public class Main {
    public static void main(String[] args) {
        Scanner sc = new Scanner(System.in);
        String s = sc.hasNextLine() ? sc.nextLine() : "";
        System.out.println(new StringBuilder(s).reverse() + " " + s.length());
        System.out.printf("%.2f %s%n", 3.14159, java.util.Locale.getDefault());
    }
}
''', ["héllo 世界", "plain"]),
    "properties_changed": (r'''
public class Main {
    public static void main(String[] args) {
        String before = System.getProperty("judge.test");
        System.out.println("before=" + before);
        System.setProperty("judge.test", "set");
        java.util.Locale.setDefault(java.util.Locale.GERMANY);
        java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("Asia/Tokyo"));
        System.out.printf("%.1f%n", 2.5);
    }
}
''', ["", ""]),
    "out_of_memory_caught": (r'''
public class Main {
    public static void main(String[] args) {
        try { long[] a = new long[Integer.MAX_VALUE - 8]; System.out.println(a.length); }
        catch (OutOfMemoryError e) { System.out.println("oom caught"); }
    }
}
''', [""]),
    "println_stderr_order": (r'''
public class Main {
    public static void main(String[] args) {
        System.out.println("out1");
        System.err.println("err1");
        System.out.println("out2");
    }
}
''', [""]),
    "system_in_read": (r'''
public class Main {
    public static void main(String[] args) throws Exception {
        int c, n = 0;
        while ((c = System.in.read()) != -1) n += c;
        System.out.println(n + " " + System.in.available());
    }
}
''', ["abc", "", "z"]),
    "thread_name_group": (r'''
public class Main {
    public static void main(String[] args) {
        Thread t = Thread.currentThread();
        System.out.println(t.getName() + " " + t.getPriority() + " " + t.isDaemon());
    }
}
''', [""]),
    "default_uncaught_handler": (r'''
public class Main {
    public static void main(String[] args) {
        Thread.setDefaultUncaughtExceptionHandler((t, e) -> System.out.println("handler: " + e.getMessage()));
        throw new RuntimeException("custom");
    }
}
''', ["", ""]),
}

for lang, table, fname in (("py", PY, "prog.py"), ("java", JAVA, "Main.java")):
    for name, (src, inputs) in table.items():
        d = os.path.join(out, lang, name)
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, fname), "w", encoding="utf-8", newline="\n") as f:
            f.write(src.lstrip("\n"))
        for k, text in enumerate(inputs, 1):
            with open(os.path.join(d, "judge-input-%d" % k), "wb") as f:
                f.write(text.encode("utf-8"))
print("wrote", sum(len(t) for t in (PY, JAVA)), "programs")
