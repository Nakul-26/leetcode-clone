package adapters

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// Lines of student code before line 1 of their own source, as the compiler will number them.
func linesBefore(t *testing.T, out, code string) int {
	t.Helper()
	i := strings.Index(out, code)
	if i < 0 {
		t.Fatalf("student code not found unchanged in:\n%s", out)
	}
	return strings.Count(out[:i], "\n")
}

func TestCPreludeAddsWhatIsUsed(t *testing.T) {
	code := "#include <stdio.h>\nint main() {\n    char s[100];\n    fgets(s, sizeof s, stdin);\n    printf(\"%zu %c\\n\", strlen(s), toupper(s[0]));\n}\n"
	src, header := WithPrelude("c", code)
	if src != code {
		t.Errorf("C source must be compiled exactly as written")
	}
	// stdio.h is already included, so only the two missing headers.
	if header != "#include <string.h>\n#include <ctype.h>\n" {
		t.Errorf("header = %q", header)
	}
}

func TestCPreludeLeavesTheStudentsOwnFunctionAlone(t *testing.T) {
	// "Write your own strlen" is a common exam question; <string.h> would make it a conflicting declaration.
	code := "#include <stdio.h>\nint strlen(char *s) {\n    int n = 0;\n    while (s[n]) n++;\n    return n;\n}\nint main() { printf(\"%d\\n\", strlen(\"abc\")); }\n"
	if src, header := WithPrelude("c", code); src != code || header != "" {
		t.Errorf("nothing must be added, got header %q", header)
	}
}

func TestCPreludeIgnoresNamesInStringsAndComments(t *testing.T) {
	code := "#include <stdio.h>\n// strlen( is not used here\nint main() { printf(\"sqrt(4)\\n\"); }\n"
	if src, header := WithPrelude("c", code); src != code || header != "" {
		t.Errorf("nothing must be added, got header %q", header)
	}
}

func TestCppPreludeAddsContainersAndAlgorithms(t *testing.T) {
	code := "#include <iostream>\nusing namespace std;\nint main() {\n    int n; cin >> n;\n    vector<int> a(n);\n    for (auto &x : a) cin >> x;\n    sort(a.begin(), a.end(), greater<int>());\n    cout << a[0] << endl;\n}\n"
	src, header := WithPrelude("cpp", code)
	// iostream is already included, so only what's missing.
	if src != code || header != "#include <vector>\n#include <algorithm>\n#include <functional>\n" {
		t.Errorf("header = %q", header)
	}
}

func TestCppPreludeKeepsBitsStdcAndOwnNames(t *testing.T) {
	bits := "#include <bits/stdc++.h>\nusing namespace std;\nint main() { vector<int> v; sort(v.begin(), v.end()); }\n"
	if _, out := WithPrelude("cpp", bits); out != "" {
		t.Errorf("bits/stdc++.h covers everything; got:\n%s", out)
	}
	// A variable named count is not std::count; pulling in <algorithm> could make it ambiguous.
	own := "#include <iostream>\nusing namespace std;\nint count = 0;\nint main() { count++; cout << count; }\n"
	if _, out := WithPrelude("cpp", own); out != "" {
		t.Errorf("a variable named count must not add <algorithm>; got:\n%s", out)
	}
	member := "#include <iostream>\n#include <set>\nusing namespace std;\nint main() { set<int> s; cout << s.count(1); }\n"
	if _, out := WithPrelude("cpp", member); out != "" {
		t.Errorf("s.count( is a member call, not std::count; got:\n%s", out)
	}
}

func TestCppStdinCompileUsesPipeWithFullHeaderFlags(t *testing.T) {
	for _, flag := range []string{"g++ -pipe", "-std=gnu++20", "-O2", "-o main main.cpp", forceIncludeIfNeeded} {
		if !strings.Contains(cppStdinCompile, flag) {
			t.Errorf("C++ stdin compile command %q is missing %q", cppStdinCompile, flag)
		}
	}
}

func TestCppHeaderUnitIsOffByDefault(t *testing.T) {
	t.Setenv("JUDGE_CPP_HEADER_UNIT", "")
	if got := cppStdinCompileScript(); got != cppStdinCompile {
		t.Errorf("default stdin compile must be unchanged, got %q", got)
	}
	if got := (compiledStdinAdapter{compileFn: func() []string { return []string{"x"} }}).CompileCommand(); len(got) != 1 {
		t.Errorf("compileFn not used: %v", got)
	}
	script := (CppAdapter{}).CompileCommand()[2]
	if strings.Contains(script, "fmodules-ts") || strings.Contains(script, "MOD") {
		t.Errorf("function-mode compile must not mention modules when off:\n%s", script)
	}
}

func TestCppHeaderUnitScriptsWhenOn(t *testing.T) {
	t.Setenv("JUDGE_CPP_HEADER_UNIT", "true")
	stdin := cppStdinCompileScript()
	for _, want := range []string{
		"-fmodules-ts -fmodule-mapper=" + cppModuleMap, cppModuleCMI, "exec g++ -pipe -std=gnu++20 -O2 $LD $MOD ",
		forceIncludeIfNeeded, "-o main main.cpp", "[ ! -s prelude.h ]", "(define|undef)",
	} {
		if !strings.Contains(stdin, want) {
			t.Errorf("stdin script is missing %q:\n%s", want, stdin)
		}
	}
	fn := (CppAdapter{}).CompileCommand()[2]
	if strings.Count(fn, "-O2 $LD $MOD") != 2 {
		t.Errorf("both function-mode g++ lines need $MOD:\n%s", fn)
	}
	if !strings.Contains(fn, `"$src"; then MOD=`) {
		t.Errorf("the probe must read the source file:\n%s", fn)
	}
}

// The probe's awk decides, per source, whether the header unit may be used. This runs the
// real awk (skipped where there is none) on the cases the corpus run found to differ.
func TestCppHeaderUnitProbeDecision(t *testing.T) {
	if _, err := exec.LookPath("sh"); err != nil {
		t.Skip("no sh")
	}
	if _, err := exec.LookPath("awk"); err != nil {
		t.Skip("no awk")
	}
	cases := []struct {
		name, src string
		want      bool
	}{
		{"plain", "#include <bits/stdc++.h>\nint main(){}\n", true},
		{"pragmas first", "#pragma GCC optimize(\"O3\")\n#pragma GCC target(\"avx2\")\n#include <bits/stdc++.h>\n", true},
		{"macro after", "#include <bits/stdc++.h>\n#define ll long long\n", true},
		{"other include first", "#include <iostream>\n#include <bits/stdc++.h>\n", true},
		{"spaced", "  #  include  <bits/stdc++.h>\n", true},
		{"define int first", "#define int long long\n#include <bits/stdc++.h>\n", false},
		{"protected public", "#define protected public\n#include <bits/stdc++.h>\n", false},
		{"glibcxx debug", "# define _GLIBCXX_DEBUG\n#include <bits/stdc++.h>\n", false},
		{"undef first", "#undef NDEBUG\n#include <bits/stdc++.h>\n", false},
		{"no bits header", "#include <iostream>\nint main(){}\n", false},
		{"quoted include", "#include \"bits/stdc++.h\"\n", false},
	}
	dir := t.TempDir()
	for _, c := range cases {
		file := filepath.Join(dir, "main.cpp")
		if err := os.WriteFile(file, []byte(c.src), 0o644); err != nil {
			t.Fatal(err)
		}
		// Only the awk line of the probe, with the image-file tests replaced by true.
		probe := strings.ReplaceAll(cppHeaderUnitProbe("'"+file+"'", ""), "[ -f "+cppModuleMap+" ] && [ -f "+cppModuleCMI+" ]", "true")
		out, err := exec.Command("sh", "-c", probe+`echo "$MOD"`).Output()
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if got := strings.Contains(string(out), "-fmodules-ts"); got != c.want {
			t.Errorf("%s: header unit used = %v, want %v (probe output %q)", c.name, got, c.want, out)
		}
	}
}

func TestJavaPreludeJoinsImportsOntoLineOne(t *testing.T) {
	code := "public class Main {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n        List<Integer> a = new ArrayList<>();\n        System.out.println(new BigInteger(\"1\"));\n    }\n}\n"
	out := javaSource(code)
	if !strings.HasPrefix(out, "import java.util.*; import java.math.*; public class Main {") {
		t.Errorf("imports must be joined onto line 1, got:\n%s", out)
	}
	if strings.Count(out, "\n") != strings.Count(code, "\n") {
		t.Errorf("line count changed")
	}
}

func TestJavaPreludeSpecificImportDoesNotCoverThePackage(t *testing.T) {
	code := "import java.util.Scanner;\npublic class Main {\n    public static void main(String[] a) {\n        ArrayList<Integer> x = new ArrayList<>();\n    }\n}\n"
	if out := javaSource(code); !strings.HasPrefix(out, "import java.util.*; import java.util.Scanner;") {
		t.Errorf("got:\n%s", out)
	}
}

func TestJavaPreludeRunsAnyPublicClassWithMain(t *testing.T) {
	code := "import java.util.*;\n\npublic class Solution {\n    public static void main(String[] args) {\n        System.out.println(6);\n    }\n}\n"
	out := javaSource(code)
	if !strings.Contains(out, "\nclass Solution {\n") || strings.Contains(out, "public class Solution") {
		t.Errorf("Solution must become package-private, got:\n%s", out)
	}
	if !strings.HasSuffix(out, "class Main { public static void main(String[] args) throws Exception { Solution.main(args); } }\n") {
		t.Errorf("a Main that calls Solution.main must be appended, got:\n%s", out)
	}
	if linesBefore(t, out, "class Solution {") != linesBefore(t, code, "public class Solution {") {
		t.Errorf("the class must stay on the same line")
	}
}

func TestJavaPreludeLeavesMainAndPackagesAlone(t *testing.T) {
	main := "import java.util.*;\npublic class Main {\n    public static void main(String[] a) { new Scanner(System.in); }\n}\n"
	if out := javaSource(main); out != main {
		t.Errorf("got:\n%s", out)
	}
	pkg := "package app;\npublic class Solution { public static void main(String[] a) { new Scanner(System.in); } }\n"
	if out := javaSource(pkg); out != pkg {
		t.Errorf("imports can't go before a package line; got:\n%s", out)
	}
}

func TestCsharpPreludeAddsUsings(t *testing.T) {
	code := "class Program {\n    static void Main() {\n        var xs = new List<int> { 3, 1 };\n        Console.WriteLine(xs.Max());\n    }\n}\n"
	out := csharpSource(code)
	if !strings.HasPrefix(out, "using System; using System.Collections.Generic; using System.Linq; class Program {") {
		t.Errorf("got:\n%s", out)
	}
	directive := "#nullable enable\nclass P { static void Main() { Console.WriteLine(1); } }\n"
	if out := csharpSource(directive); out != directive {
		t.Errorf("nothing can be joined onto a preprocessor line; got:\n%s", out)
	}
}

func TestPreludeOnlyForCompiledLanguagesItKnows(t *testing.T) {
	for _, lang := range []string{"python", "javascript", "go", "kotlin", "rust"} {
		code := "print(sqrt(4))\n"
		if src, header := WithPrelude(lang, code); src != code || header != "" {
			t.Errorf("%s: code must be unchanged", lang)
		}
	}
}

func javaSource(code string) string   { src, _ := WithPrelude("java", code); return src }
func csharpSource(code string) string { src, _ := WithPrelude("csharp", code); return src }

// Both C++ compile scripts must pass the gold flag only through the probe, so an image without
// gold still compiles with the default linker.
func TestCppGoldLinkerIsProbed(t *testing.T) {
	for name, script := range map[string]string{
		"stdin":    cppStdinCompileScript(),
		"function": strings.Join(CppAdapter{}.CompileCommand(), "\n"),
	} {
		if !strings.Contains(script, `if [ -x /usr/bin/ld.gold ]; then LD="-fuse-ld=gold"; fi`) {
			t.Errorf("%s compile has no gold probe:\n%s", name, script)
		}
		if strings.Contains(strings.ReplaceAll(script, `LD="-fuse-ld=gold"`, ""), "-fuse-ld") {
			t.Errorf("%s compile hard-codes a linker flag:\n%s", name, script)
		}
		if !strings.Contains(script, "$LD") {
			t.Errorf("%s compile never uses $LD:\n%s", name, script)
		}
	}
}

// The one-JVM Java runner is off by default, and when on it falls through to the per-case script
// in an image without the launcher.
func TestJavaOneJVMRunnerScript(t *testing.T) {
	base := "BASE-SCRIPT"
	t.Setenv("JUDGE_JAVA_ONE_JVM", "")
	if got := StdinRunnerScript("java", base); got != base {
		t.Errorf("off by default: got %q", got)
	}
	t.Setenv("JUDGE_JAVA_ONE_JVM", "true")
	if got := StdinRunnerScript("python", base); got != base {
		t.Errorf("only Java uses it: got %q", got)
	}
	got := StdinRunnerScript("java", base)
	for _, want := range []string{"JudgeRunner.class", "exec java", `JudgeRunner "$1" "$2" "$3" "$4" Main`, "-XX:+UseSerialGC", "--add-opens java.base/java.lang=ALL-UNNAMED"} {
		if !strings.Contains(got, want) {
			t.Errorf("script is missing %q:\n%s", want, got)
		}
	}
	if !strings.HasSuffix(got, "\nfi\n"+base) {
		t.Errorf("must fall through to the per-case script when the launcher is missing:\n%s", got)
	}
	if strings.Contains(got, "SharedArchiveFile") {
		t.Errorf("the run archive needs a classpath starting with gson.jar and ., which the launcher's is not")
	}
}

// The Python fork launcher is off by default, only takes the plain "python <script>" run
// command, and falls through to the per-case script in an image without the launcher.
func TestPythonForkRunnerScript(t *testing.T) {
	base := "BASE-SCRIPT"
	t.Setenv("JUDGE_PY_FORK", "")
	if got := StdinRunnerScript("python", base); got != base {
		t.Errorf("off by default: got %q", got)
	}
	t.Setenv("JUDGE_PY_FORK", "true")
	if got := StdinRunnerScript("javascript", base); got != base {
		t.Errorf("only Python uses it: got %q", got)
	}
	got := StdinRunnerScript("python", base)
	for _, want := range []string{pyRunner, `[ "$5" = python ]`, `"$1" "$2" "$3" "$4" "$6"`, "exec python"} {
		if !strings.Contains(got, want) {
			t.Errorf("script is missing %q:\n%s", want, got)
		}
	}
	if !strings.HasSuffix(got, "\nfi\n"+base) {
		t.Errorf("must fall through to the per-case script when the launcher is missing:\n%s", got)
	}
	// The stdin adapter's run command must still be "python /app/solution.py": $5 and $6 above.
	adapter, _ := GetStdinAdapter("python")
	if cmd := adapter.RunCommand(); len(cmd) != 2 || cmd[0] != "python" || cmd[1] != "/app/solution.py" {
		t.Errorf("python run command changed to %v; update the launcher script", cmd)
	}
}
