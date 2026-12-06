package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"judge-service-go/pkg/central/adapters"
	"judge-service-go/pkg/languages"
	"judge-service-go/pkg/models"
)

// The stdin path is what the public GO Judge public API surface runs on once
// submissions go through the queue, so any language /raw-run accepted today but
// the stdin registry lacks would be a silent regression for that caller. These
// seven had no stdin adapter at all, Java included — the second most used
// language in exams.
func TestEveryLanguageHasAStdinAdapter(t *testing.T) {
	for id := range languages.Languages {
		if _, ok := adapters.GetStdinAdapter(id); !ok {
			t.Errorf("language %q has no stdin adapter, so stdin-mode submissions in it fail", id)
		}
	}

	// Named explicitly so a future language added to only one of the two
	// registries is caught by name rather than by a count mismatch.
	for _, id := range []string{"java", "csharp", "typescript", "rust", "ruby", "php", "kotlin"} {
		if _, ok := adapters.GetStdinAdapter(id); !ok {
			t.Errorf("regression: %q lost its stdin adapter", id)
		}
	}
}

func TestStdinAdapterRegistryCoversNoUnknownLanguages(t *testing.T) {
	for id := range adapters.StdinAdapterRegistry {
		if languages.GetLanguage(id) == nil {
			t.Errorf("stdin adapter %q has no matching entry in languages.Languages", id)
		}
	}
}

// rawRunFilesAndCommands now delegates to the registry rather than keeping its
// own switch. This asserts the delegation really happened for every language —
// the two definitions drifting apart is the bug being prevented.
func TestRawRunDelegatesToStdinAdapters(t *testing.T) {
	for id := range languages.Languages {
		t.Run(id, func(t *testing.T) {
			lang := languages.GetLanguage(id)
			adapter, ok := adapters.GetStdinAdapter(id)
			if !ok {
				t.Fatalf("no stdin adapter for %q", id)
			}

			files, compileCmd, runCmd, err := rawRunFilesAndCommands(lang, "print(1)", t.TempDir())
			if err != nil {
				t.Fatalf("rawRunFilesAndCommands: %v", err)
			}

			if got, want := strings.Join(runCmd, " "), strings.Join(adapter.RunCommand(), " "); got != want {
				t.Errorf("run command drifted from adapter:\n raw-run: %s\n adapter: %s", got, want)
			}
			if got, want := strings.Join(compileCmd, " "), strings.Join(adapters.StdinCompileCommand(adapter), " "); got != want {
				t.Errorf("compile command drifted from adapter:\n raw-run: %s\n adapter: %s", got, want)
			}
			// One source file; C and C++ also get the force-included prelude.h (adapters/prelude.go).
			want := 1
			if id == "c" || id == "cpp" {
				want = 2
			}
			if len(files) != want || (want == 2 && files[1] != adapters.PreludeHeaderFile) {
				t.Errorf("expected the source file (and prelude.h for C/C++), got %v", files)
			}
		})
	}
}

func TestStdinAdapterWritesTheFileItRuns(t *testing.T) {
	for id, adapter := range adapters.StdinAdapterRegistry {
		t.Run(id, func(t *testing.T) {
			dir := t.TempDir()
			files, err := adapter.PrepareFiles(dir, "source body")
			if err != nil {
				t.Fatalf("PrepareFiles: %v", err)
			}
			// The source first; C and C++ also write prelude.h (adapters/prelude.go).
			if len(files) == 0 || len(files) > 2 || (len(files) == 2 && files[1] != adapters.PreludeHeaderFile) {
				t.Fatalf("expected the source file (and prelude.h for C/C++), got %v", files)
			}

			body, err := os.ReadFile(filepath.Join(dir, files[0]))
			if err != nil {
				t.Fatalf("source file not written where the run command expects it: %v", err)
			}
			if string(body) != "source body" {
				t.Errorf("source written as %q, want %q", body, "source body")
			}

			// A compiled language whose compile command is empty would silently skip
			// compiling and then try to execute a binary that was never built.
			if compiling, ok := adapter.(adapters.CompilingStdinLanguageAdapter); ok {
				if len(compiling.CompileCommand()) == 0 {
					t.Error("declares itself compiling but returns an empty compile command")
				}
			}
			if len(adapter.RunCommand()) == 0 {
				t.Error("empty run command")
			}
		})
	}
}

// languages.go documents why these exports exist: with the network disabled an
// unconfigured `go build` can try to reach the module proxy or check for a
// toolchain switch and hang for the whole sandbox timeout instead of failing
// fast. The stdin adapter was missing them, so this pins them.
func TestGoStdinCompileIsOfflineSafe(t *testing.T) {
	adapter, ok := adapters.GetStdinAdapter("go")
	if !ok {
		t.Fatal("no go stdin adapter")
	}
	cmd := strings.Join(adapters.StdinCompileCommand(adapter), " ")
	for _, flag := range []string{"GOPROXY=off", "GOSUMDB=off", "GOTOOLCHAIN=local", "GOFLAGS=-mod=mod"} {
		if !strings.Contains(cmd, flag) {
			t.Errorf("go compile command is missing %s, so an offline build can hang: %s", flag, cmd)
		}
	}
}

func TestCompiledStdinLanguagesOptimise(t *testing.T) {
	// C and C++ dominate exam submissions and previously compiled at the default
	// -O0 through the raw path, which was the single cheapest performance fix
	// available on that path.
	for _, id := range []string{"c", "cpp"} {
		adapter, ok := adapters.GetStdinAdapter(id)
		if !ok {
			t.Fatalf("no %s stdin adapter", id)
		}
		cmd := adapters.StdinCompileCommand(adapter)
		if !containsArg(cmd, "-O2") {
			t.Errorf("%s compiles without -O2: %v", id, cmd)
		}
	}

	// The JVM heap must follow the problem's memory limit (JUDGE_FIX_PLAN F3/F4), on
	// every path that runs Java or Kotlin.
	for _, id := range []string{"java", "kotlin"} {
		stdin, _ := adapters.GetStdinAdapter(id)
		fn, _ := adapters.GetAdapter(id)
		for name, cmd := range map[string][]string{"stdin": stdin.RunCommand(), "function": fn.RunCommand("")} {
			if !containsArg(cmd, "-XX:MaxRAMPercentage=75") {
				t.Errorf("%s %s run command does not size the heap from the limit: %v", id, name, cmd)
			}
		}
	}
	// Function mode: C at -O2.
	fnC, _ := adapters.GetAdapter("c")
	if !containsArg(fnC.(adapters.CompilingLanguageAdapter).CompileCommand(), "-O2") {
		t.Errorf("c function-mode compile is not -O2")
	}
	// Function-mode C++ and stdin mode must use the same language standard and optimization
	// flags: the image's precompiled <bits/stdc++.h> was built with them, and g++ silently
	// skips it otherwise (see adapters/cpp.go). Stdin mode may add -pipe, which does not
	// affect precompiled-header compatibility.
	fnCpp, _ := adapters.GetAdapter("cpp")
	stdinCpp, _ := adapters.GetStdinAdapter("cpp")
	// Stdin mode runs g++ through sh (it force-includes prelude.h only when needed, see
	// adapters/prelude.go), so compare the compiler flags rather than the whole command.
	fnFlags := strings.Join(fnCpp.(adapters.CompilingLanguageAdapter).CompileCommand(), " ")
	stdinFlags := strings.Join(stdinCpp.(interface{ CompileCommand() []string }).CompileCommand(), " ")
	// Function mode runs g++ through sh too (it links the prebuilt judge I/O object when the image
	// has a matching one). -D and -pipe do not affect the precompiled header.
	if !strings.Contains(fnFlags, "exec g++ -std=gnu++20 -O2 $LD -o ") || !strings.Contains(fnFlags, "exec g++ -std=gnu++20 -O2 $LD -DJUDGE_IO_PREBUILT -o ") ||
		!strings.Contains(stdinFlags, "g++ -pipe -std=gnu++20 -O2 ") ||
		gxxFlagRe.MatchString(strings.ReplaceAll(fnFlags, "-std=gnu++20 ", "")) || gxxFlagRe.MatchString(strings.ReplaceAll(stdinFlags, "-std=gnu++20 ", "")) {
		t.Errorf("cpp function-mode compile %q and stdin mode %q must both use C++20 and -O2", fnFlags, stdinFlags)
	}
}

// gxxFlagRe finds a -std= or -f... option on a g++ command line (not the shell's own [ -f ]).
var gxxFlagRe = regexp.MustCompile(`g\+\+[^\n]* (-std=|-f[a-z])`)

func containsArg(cmd []string, arg string) bool {
	for _, part := range cmd {
		if part == arg || strings.Contains(part, arg) {
			return true
		}
	}
	return false
}

func TestAdHocProblemIsStdinModeAndCarriesItsOwnTests(t *testing.T) {
	msg := models.SubmissionMessage{
		SchemaVersion: "1",
		SubmissionID:  "507f1f77bcf86cd799439011",
		Kind:          models.SubmissionKindAdHoc,
		ProblemType:   models.StdinProblem,
		Language:      "python",
		Code:          "print(input())",
		Tests:         []models.TestCase{{Input: []interface{}{"hi"}, Expected: "hi"}},
		TimeLimitMs:   4321,
		MemoryLimitMb: 123,
	}

	problem := adHocProblem(msg)

	if problem.EffectiveType() != models.StdinProblem {
		t.Errorf("type = %q, want stdin", problem.EffectiveType())
	}
	if len(problem.TestCases) != 1 || problem.TestCases[0].Expected != "hi" {
		t.Errorf("tests not carried over: %+v", problem.TestCases)
	}
	if problem.TimeLimitMs != 4321 || problem.MemoryLimitMb != 123 {
		t.Errorf("caller limits dropped: time=%d memory=%d", problem.TimeLimitMs, problem.MemoryLimitMb)
	}
	// ValidateBasic is what processSubmission runs next; an ad-hoc problem that
	// cannot pass it would be nacked as bad data.
	if err := problem.ValidateBasic(); err != nil {
		t.Errorf("ad-hoc problem fails ValidateBasic: %v", err)
	}
}

func TestAdHocProblemWithNoExpectedOutputIsValid(t *testing.T) {
	// The GO Judge surface has no expected output: the caller compares results
	// itself. Such a test case must validate, and be reported rather than judged.
	msg := models.SubmissionMessage{
		Kind:        models.SubmissionKindAdHoc,
		ProblemType: models.StdinProblem,
		Tests:       []models.TestCase{{Input: []interface{}{"5\n"}, Expected: nil}},
	}
	problem := adHocProblem(msg)
	if err := problem.ValidateBasic(); err != nil {
		t.Fatalf("a test with no expected output must be valid: %v", err)
	}
}

func TestStdinTestExpectedDistinguishesAbsentFromMalformed(t *testing.T) {
	cases := []struct {
		name     string
		expected interface{}
		wantText string
		wantHas  bool
		wantOk   bool
	}{
		{"present", "42\n", "42\n", true, true},
		{"absent means do not judge", nil, "", false, true},
		{"empty string is still an expectation", "", "", true, true},
		{"malformed is bad test data", 42, "", true, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			text, has, ok := stdinTestExpected(models.TestCase{Expected: tc.expected})
			if text != tc.wantText || has != tc.wantHas || ok != tc.wantOk {
				t.Errorf("got (%q, %v, %v), want (%q, %v, %v)",
					text, has, ok, tc.wantText, tc.wantHas, tc.wantOk)
			}
		})
	}
}

func TestSubmissionMessageValidateAdHocRules(t *testing.T) {
	base := func() models.SubmissionMessage {
		return models.SubmissionMessage{
			SchemaVersion: "1",
			SubmissionID:  "507f1f77bcf86cd799439011",
			Kind:          models.SubmissionKindAdHoc,
			ProblemType:   models.StdinProblem,
			Language:      "python",
			Code:          "print(1)",
			Tests:         []models.TestCase{{Input: []interface{}{""}, Expected: nil}},
		}
	}

	wellFormed := base()
	if err := wellFormed.Validate(); err != nil {
		t.Fatalf("a well-formed ad-hoc submission must validate: %v", err)
	}

	// An ad-hoc submission needs no functionName, which is what makes it able to
	// skip the wrapper entirely.
	t.Run("rejects a problemId", func(t *testing.T) {
		msg := base()
		msg.ProblemID = "507f1f77bcf86cd799439012"
		if err := msg.Validate(); err == nil {
			t.Error("an ad-hoc submission naming a problem is ambiguous and must be rejected")
		}
	})

	t.Run("rejects function mode", func(t *testing.T) {
		msg := base()
		msg.ProblemType = models.FunctionProblem
		if err := msg.Validate(); err == nil {
			t.Error("ad-hoc function-mode has no wrapper to generate and must be rejected")
		}
	})

	t.Run("rejects an empty test list", func(t *testing.T) {
		msg := base()
		msg.Tests = nil
		if err := msg.Validate(); err == nil {
			t.Error("an ad-hoc submission with no tests would execute nothing")
		}
	})

	// The guard that matters most: a normal submission that loses its problemId
	// must still fail rather than degrade into an unjudged ad-hoc run.
	t.Run("a non-ad-hoc submission still requires a problemId", func(t *testing.T) {
		msg := base()
		msg.Kind = ""
		msg.FunctionName = "solve"
		if err := msg.Validate(); err == nil {
			t.Error("a submission with no kind and no problemId must be rejected")
		}
	})
}

// JUDGE_FIX_PLAN F1: source is written exactly as submitted on every path.
func TestSourceIsNotUnescaped(t *testing.T) {
	bs := string(rune(92))
	src := "std::cout << \"x" + bs + "n\";"
	for _, msg := range []models.SubmissionMessage{
		{Kind: models.SubmissionKindAdHoc, Code: src},
		{Code: src}, // stored problem
	} {
		if got := stdinSourceFor(msg); got != src {
			t.Errorf("source was rewritten (kind %q): %q", msg.Kind, got)
		}
	}
}

func TestAdHocLimitsAreClampedToTheSameCeilingsAsRawRun(t *testing.T) {
	huge := models.SubmissionMessage{
		Kind: models.SubmissionKindAdHoc, ProblemType: models.StdinProblem,
		TimeLimitMs: 3_600_000, MemoryLimitMb: 100_000,
	}
	p := adHocProblem(huge)
	if p.TimeLimitMs != 60000 || p.MemoryLimitMb != 2048 {
		t.Errorf("limits not clamped: time=%d memory=%d", p.TimeLimitMs, p.MemoryLimitMb)
	}

	small := models.SubmissionMessage{
		Kind: models.SubmissionKindAdHoc, ProblemType: models.StdinProblem,
		TimeLimitMs: 2000, MemoryLimitMb: 128,
	}
	p = adHocProblem(small)
	if p.TimeLimitMs != 2000 || p.MemoryLimitMb != 128 {
		t.Errorf("a reasonable limit was altered: time=%d memory=%d", p.TimeLimitMs, p.MemoryLimitMb)
	}
}
