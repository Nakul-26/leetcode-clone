import java.io.ByteArrayInputStream;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileDescriptor;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.io.PrintStream;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.Permission;
import java.util.Base64;
import java.util.Locale;
import java.util.Properties;
import java.util.TimeZone;

/**
 * Runs a stdin submission's test cases one after another in a single JVM, so the JVM start-up
 * (about 100 ms) is paid once per submission instead of once per case.
 *
 * It speaks the protocol of stdinRunnerScript (stdin_runner.go): arguments are the first and
 * last test number, the stdout and stderr caps in bytes, then the main class. The input of test
 * k is the file judge-input-k in the working directory. After each case one line goes to the
 * real stderr, {"test":n,"exit":code,"out":base64,"err":base64}, n counted from 1 within this
 * run, as the script prints it. A first line {"ready":true} tells the judge start-up is over.
 *
 * Each case gets what a separate "java Main < input" would give it: a class loader of its own
 * (so static fields start fresh), System.in/out/err on the case's input and capture buffers, a
 * thread group (non-daemon threads are waited for, leftovers are stopped), the exit code the
 * launcher would report (1 for an uncaught exception, n for System.exit(n), 141 once the output
 * cap is passed, as the script's SIGPIPE gave), and the default locale, time zone and system
 * properties restored. A process that dies (halt of the JVM, out of memory kill, time limit)
 * ends the run and the judge starts a new one after that test.
 */
public final class JudgeRunner {
    /** Thrown by System.exit and by writes past the output cap; an Error so student catch (Exception) misses it. */
    static final class Exit extends Error {
        final int status;

        Exit(int status) {
            super(null, null, false, false);
            this.status = status;
        }
    }

    /** Keeps up to cap bytes; past that the writing program is ended, as SIGPIPE ended it behind head -c. */
    static final class Capped extends OutputStream {
        private final int cap;
        private final boolean endProgram;
        private byte[] buf = new byte[512];
        private int len;

        Capped(int cap, boolean endProgram) {
            this.cap = cap;
            this.endProgram = endProgram;
        }

        @Override
        public synchronized void write(int b) {
            if (len >= cap) {
                over();
                return;
            }
            ensure(1);
            buf[len++] = (byte) b;
        }

        @Override
        public synchronized void write(byte[] b, int off, int n) {
            int room = cap - len;
            if (room <= 0) {
                over();
                return;
            }
            int take = Math.min(room, n);
            ensure(take);
            System.arraycopy(b, off, buf, len, take);
            len += take;
            if (take < n) {
                over();
            }
        }

        private void over() {
            if (endProgram) {
                throw new Exit(141);
            }
        }

        private void ensure(int more) {
            if (len + more > buf.length) {
                buf = java.util.Arrays.copyOf(buf, Math.max(buf.length * 2, len + more));
            }
        }

        synchronized byte[] bytes() {
            return java.util.Arrays.copyOf(buf, len);
        }
    }

    /** Turns System.exit and Runtime.halt into an Exit error and remembers the status. */
    static final class NoExit extends SecurityManager {
        @Override
        public void checkExit(int status) {
            synchronized (LOCK) {
                if (exitStatus < 0) {
                    exitStatus = status & 0xFF;
                }
                LOCK.notifyAll();
            }
            throw new Exit(status & 0xFF);
        }

        @Override
        public void checkPermission(Permission perm) {
        }

        @Override
        public void checkPermission(Permission perm, Object context) {
        }
    }

    private static final Object LOCK = new Object();
    private static volatile int exitStatus = -1; // set by System.exit in the current case
    private static boolean mainDone;
    private static int mainStatus;

    public static void main(String[] args) throws Exception {
        int first = Integer.parseInt(args[0]);
        int last = Integer.parseInt(args[1]);
        int outCap = Integer.parseInt(args[2]);
        int errCap = Integer.parseInt(args[3]);
        String mainClass = args[4];

        PrintStream realErr = new PrintStream(new FileOutputStream(FileDescriptor.err), true, "UTF-8");
        PrintStream realOut = System.out;
        java.io.InputStream realIn = System.in;
        System.setSecurityManager(new NoExit());
        realErr.print("{\"ready\":true}\n");
        realErr.flush();

        URL dir = new File(".").getAbsoluteFile().toURI().toURL();
        Locale locale = Locale.getDefault();
        TimeZone zone = TimeZone.getDefault();
        Properties props = (Properties) System.getProperties().clone();
        for (int k = first; k <= last; k++) {
            byte[] input;
            try {
                input = Files.readAllBytes(new File("judge-input-" + k).toPath());
            } catch (IOException e) {
                input = new byte[0];
            }
            Capped out = new Capped(outCap, true);
            Capped err = new Capped(errCap, false);
            PrintStream caseOut = new PrintStream(out, true);
            PrintStream caseErr = new PrintStream(err, true);
            System.setIn(new BufferedInputStream(new ByteArrayInputStream(input)));
            System.setOut(caseOut);
            System.setErr(caseErr);
            int code;
            try {
                code = runCase(dir, mainClass, caseErr);
            } finally {
                caseOut.flush();
                caseErr.flush();
                System.setOut(realOut);
                System.setErr(realErr);
                System.setIn(realIn);
                Locale.setDefault(locale);
                TimeZone.setDefault(zone);
                System.setProperties((Properties) props.clone());
                Thread.setDefaultUncaughtExceptionHandler(null);
            }
            Base64.Encoder b64 = Base64.getEncoder();
            realErr.print("{\"test\":" + (k - first + 1) + ",\"exit\":" + code + ",\"out\":\""
                    + b64.encodeToString(out.bytes()) + "\",\"err\":\"" + b64.encodeToString(err.bytes()) + "\"}\n");
            realErr.flush();
        }
        // Leftovers of a case must not keep the JVM up, and halt needs the exit guard gone.
        System.setSecurityManager(null);
        Runtime.getRuntime().halt(0);
    }

    /** Runs one case and returns the exit code a separate JVM would have had. */
    private static int runCase(URL dir, String mainClass, PrintStream caseErr) {
        synchronized (LOCK) {
            exitStatus = -1;
            mainDone = false;
            mainStatus = 0;
        }
        ThreadGroup group = new ThreadGroup("judge-case");
        URLClassLoader loader = new URLClassLoader(new URL[] {dir}, ClassLoader.getSystemClassLoader());
        Thread t = new Thread(group, () -> {
            int status = 0;
            try {
                Method m;
                try {
                    Class<?> c = Class.forName(mainClass, true, loader);
                    m = c.getDeclaredMethod("main", String[].class);
                    if (!Modifier.isStatic(m.getModifiers())) {
                        throw new NoSuchMethodException();
                    }
                    m.setAccessible(true);
                } catch (ClassNotFoundException | LinkageError e) {
                    caseErr.print("Error: Could not find or load main class " + mainClass + "\n");
                    finish(1);
                    return;
                } catch (NoSuchMethodException e) {
                    caseErr.print("Error: Main method not found in class " + mainClass
                            + ", please define the main method as:\n   public static void main(String[] args)\n");
                    finish(1);
                    return;
                }
                try {
                    m.invoke(null, (Object) new String[0]);
                } catch (InvocationTargetException e) {
                    Throwable cause = e.getCause();
                    if (cause instanceof Exit) {
                        status = ((Exit) cause).status;
                    } else {
                        trim(cause);
                        caseErr.print("Exception in thread \"main\" ");
                        cause.printStackTrace(caseErr);
                        status = 1;
                    }
                } catch (IllegalAccessException e) {
                    caseErr.print("Error: " + e + "\n");
                    status = 1;
                }
            } catch (Exit e) {
                status = e.status;
            }
            finish(status);
        }, "main");
        t.start();
        synchronized (LOCK) {
            try {
                while (!mainDone && exitStatus < 0) {
                    LOCK.wait();
                }
                // main returned: the JVM would now wait for the program's other non-daemon threads.
                while (exitStatus < 0 && nonDaemonAlive(group, t)) {
                    LOCK.wait(5);
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        int code = exitStatus >= 0 ? exitStatus : mainStatus;
        stopAll(group);
        try {
            loader.close();
        } catch (IOException ignored) {
            // the loader is dropped either way
        }
        return code;
    }

    private static void finish(int status) {
        synchronized (LOCK) {
            mainStatus = status;
            mainDone = true;
            LOCK.notifyAll();
        }
    }

    private static boolean nonDaemonAlive(ThreadGroup group, Thread mainThread) {
        Thread[] ts = new Thread[group.activeCount() + 8];
        int n = group.enumerate(ts, true);
        for (int i = 0; i < n; i++) {
            if (ts[i] != mainThread && ts[i].isAlive() && !ts[i].isDaemon()) {
                return true;
            }
        }
        return false;
    }

    @SuppressWarnings("deprecation")
    private static void stopAll(ThreadGroup group) {
        Thread[] ts = new Thread[group.activeCount() + 8];
        int n = group.enumerate(ts, true);
        for (int i = 0; i < n; i++) {
            if (ts[i].isAlive() && ts[i] != Thread.currentThread()) {
                try {
                    ts[i].stop();
                } catch (Throwable ignored) {
                    // a thread that cannot be stopped is left behind
                }
            }
        }
    }

    /** Drops the launcher's own frames (reflection and this class) from the end of a stack trace. */
    private static void trim(Throwable t) {
        for (Throwable c = t; c != null; c = c.getCause()) {
            StackTraceElement[] st = c.getStackTrace();
            int end = st.length;
            for (int i = 0; i < st.length; i++) {
                String cn = st[i].getClassName();
                if (cn.startsWith("jdk.internal.reflect.") || cn.startsWith("java.lang.reflect.") || cn.equals("JudgeRunner")
                        || cn.startsWith("JudgeRunner$")) {
                    end = i;
                    break;
                }
            }
            if (end < st.length) {
                c.setStackTrace(java.util.Arrays.copyOf(st, end));
            }
        }
    }
}
