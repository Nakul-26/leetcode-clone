#!/usr/bin/env node
// Repeatable smoke and load test for the public judge API (/api/codeAssess).
//
//   npm run loadtest -- smoke            one run per language, checks the output is right
//   npm run loadtest -- quick            python + cpp at 1 and 10 concurrent, 20 s each (~2 min)
//   npm run loadtest -- full             python, cpp, java at 1/10/20/40 concurrent, 45 s each (~13 min)
//   npm run loadtest -- full --langs=python,go --levels=5,50 --seconds=30
//   npm run loadtest -- full --langs=cpp --same-code   every request sends identical code
//   npm run loadtest -- mixed --levels=40,80 --raw      concurrent Python, C++ and Java
//
// Each request's program ends with a unique comment, so a judge with a compile cache
// (JUDGE_COMPILE_CACHE_MB) still compiles every one: the numbers stay a measure of real
// compiles. --same-code leaves the comment out, to measure the cache-hit case on purpose.
//
// Reads LOADTEST_KEY (and optionally LOADTEST_BASE) from loadtest/.env or the environment.
// Every run is saved to loadtest/results/ and compared with the previous run of the same
// profile, so before/after numbers for a change are one command each. Closed loop: each
// "concurrent" worker sends a request, waits for its result, then sends the next, so
// throughput at a level is what the judge sustains with that many requests in flight.
// No dependencies: Node 18+ (global fetch).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const RESULTS = process.env.LOADTEST_RESULTS_DIR || path.join(DIR, "results");

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}
loadEnvFile(path.join(DIR, ".env"));

// Each program reads one number and prints twice it, so every result can be checked.
const PROGRAMS = {
  python: { id: 71, src: "n = int(input())\nprint(n * 2)\n" },
  javascript: { id: 63, src: "const n = Number(require('fs').readFileSync(0, 'utf8').trim());\nconsole.log(n * 2);\n" },
  typescript: { id: 74, src: "import { readFileSync } from 'fs';\nconst n: number = Number(readFileSync(0, 'utf8').trim());\nconsole.log(n * 2);\n" },
  java: { id: 62, src: "import java.util.*;\npublic class Main {\n  public static void main(String[] a) {\n    long n = new Scanner(System.in).nextLong();\n    System.out.println(n * 2);\n  }\n}\n" },
  c: { id: 50, src: "#include <stdio.h>\nint main(void) { long long n; scanf(\"%lld\", &n); printf(\"%lld\\n\", n * 2); return 0; }\n" },
  cpp: { id: 54, src: "#include <bits/stdc++.h>\nint main() { long long n; std::cin >> n; std::cout << n * 2 << \"\\n\"; }\n" },
  go: { id: 60, src: "package main\nimport \"fmt\"\nfunc main() { var n int64; fmt.Scan(&n); fmt.Println(n * 2) }\n" },
  rust: { id: 73, src: "use std::io::Read;\nfn main() { let mut s = String::new(); std::io::stdin().read_to_string(&mut s).unwrap(); let n: i64 = s.trim().parse().unwrap(); println!(\"{}\", n * 2); }\n" },
  ruby: { id: 72, src: "n = gets.to_i\nputs n * 2\n" },
  php: { id: 68, src: "<?php\n$n = (int) trim(fgets(STDIN));\necho $n * 2, \"\\n\";\n" },
  kotlin: { id: 78, src: "fun main() { val n = readLine()!!.trim().toLong(); println(n * 2) }\n" },
  csharp: { id: 51, src: "using System;\nclass Program { static void Main() { long n = long.Parse(Console.ReadLine().Trim()); Console.WriteLine(n * 2); } }\n" }
};

const PROFILES = {
  smoke: { langs: Object.keys(PROGRAMS), levels: [1], seconds: 0 },
  quick: { langs: ["python", "cpp"], levels: [1, 10], seconds: 20 },
  full: { langs: ["python", "cpp", "java"], levels: [1, 10, 20, 40], seconds: 45 },
  mixed: { langs: ["python", "cpp", "java"], levels: [40, 80], seconds: 45 }
};

const args = process.argv.slice(2);
const profileName = args.find((a) => !a.startsWith("--")) || "smoke";
const base = PROFILES[profileName];
if (!base) {
  console.error(`Unknown profile "${profileName}". Use one of: ${Object.keys(PROFILES).join(", ")}`);
  process.exit(2);
}
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const SAME_CODE = args.includes("--same-code");
const RAW = args.includes("--raw");
const config = {
  profile: profileName,
  langs: flag("langs")?.split(",") || base.langs,
  levels: flag("levels")?.split(",").map(Number) || base.levels,
  seconds: Number(flag("seconds") ?? base.seconds),
  sameCode: SAME_CODE,
  ...(flag("label") ? { label: flag("label") } : {})
};
const unknown = config.langs.filter((l) => !PROGRAMS[l]);
if (unknown.length) {
  console.error(`Unknown language(s): ${unknown.join(", ")}. Known: ${Object.keys(PROGRAMS).join(", ")}`);
  process.exit(2);
}
if (profileName === "mixed" &&
    (config.langs.length < 2 || new Set(config.langs).size !== config.langs.length ||
     config.levels.some((level) => !Number.isInteger(level) || level < config.langs.length))) {
  console.error("Mixed traffic requires at least two distinct languages and one worker per language.");
  process.exit(2);
}

const BASE = (process.env.LOADTEST_BASE || "https://assess.fortifyhub.net/api/codeAssess").replace(/\/$/, "");
const KEY = process.env.LOADTEST_KEY;
if (!KEY) {
  console.error("LOADTEST_KEY is not set. Create a key on the API Keys page (System > API Keys, scope codeassess)\n" +
    "and save it in loadtest/.env as LOADTEST_KEY=ak_... (see loadtest/README.md).");
  process.exit(2);
}
const HEADERS = { "Content-Type": "application/json", "x-rapidapi-key": KEY };
const b64 = (s) => Buffer.from(s).toString("base64");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A comment that makes the source unique, in the language's own comment syntax.
const HASH_COMMENT = new Set(["python", "ruby"]);
function uniqueSource(lang, src) {
  if (SAME_CODE) return src;
  const tag = `loadtest ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return src + (HASH_COMMENT.has(lang) ? `# ${tag}
` : `// ${tag}
`);
}

// One request: submit with wait=true, poll if the judge has not finished within the wait.
async function runOnce(lang) {
  const program = PROGRAMS[lang];
  const n = Math.floor(Math.random() * 1e6);
  const t0 = Date.now();
  const signal = AbortSignal.timeout(60_000);
  try {
    let res = await fetch(`${BASE}/submissions?base64_encoded=true&wait=true`, {
      method: "POST",
      headers: HEADERS,
      signal,
      body: JSON.stringify({ language_id: program.id, source_code: b64(uniqueSource(lang, program.src)), stdin: b64(`${n}\n`) })
    });
    if (res.status === 401) throw Object.assign(new Error("401 Unauthorized: the key is wrong, revoked or lacks the codeassess scope"), { fatal: true });
    if (res.status === 429) return { ok: false, ms: Date.now() - t0, why: "429 rate limited" };
    let body = await res.json();
    while (body?.status?.id === 1 || body?.status?.id === 2) {
      await sleep(500);
      res = await fetch(`${BASE}/submissions/${body.token}?base64_encoded=true`, { headers: HEADERS, signal });
      body = await res.json();
    }
    const decode = (v) => (v ? Buffer.from(v, "base64").toString() : "");
    const out = decode(body.stdout).trim();
    const ok = body?.status?.id === 3 && out === String(n * 2);
    const why = ok ? "" : `${body?.status?.description || `HTTP ${res.status}`}${out ? ` (stdout "${out.slice(0, 40)}")` : ""}${body.compile_output ? `: ${decode(body.compile_output).slice(0, 200)}` : ""}${body.stderr ? `: ${decode(body.stderr).slice(0, 200)}` : ""}`;
    return { ok, ms: Date.now() - t0, why };
  } catch (err) {
    if (err.fatal) throw err;
    return { ok: false, ms: Date.now() - t0, why: err.message };
  }
}

const pct = (sorted, q) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : null);

function summarize(lang, concurrency, wall, results) {
  const ms = results.filter((r) => r.ok).map((r) => r.ms).sort((a, b) => a - b);
  const errors = {};
  for (const r of results.filter((x) => !x.ok)) errors[r.why] = (errors[r.why] || 0) + 1;
  return {
    lang, concurrency, requests: results.length, ok: ms.length, failed: results.length - ms.length,
    perMin: Math.round((ms.length / wall) * 60), p50: pct(ms, 0.5), p95: pct(ms, 0.95), max: ms.at(-1) ?? null, errors
  };
}

async function step(langs, concurrency, seconds) {
  const workerLangs = Array.from({ length: concurrency }, (_, i) => langs[i % langs.length]);
  const results = Object.fromEntries(langs.map((lang) => [lang, []]));
  const start = Date.now();
  const end = start + seconds * 1000;
  await Promise.all(workerLangs.map(async (lang) => {
    do results[lang].push(await runOnce(lang));
    while (Date.now() < end);
  }));
  const elapsedMs = Date.now() - start;
  const wall = elapsedMs / 1000;
  const summary = langs.length === 1
    ? summarize(langs[0], concurrency, wall, results[langs[0]])
    : {
        ...summarize("mixed", concurrency, wall, Object.values(results).flat()),
        languages: langs.map((lang) =>
          summarize(lang, workerLangs.filter((workerLang) => workerLang === lang).length, wall, results[lang]))
      };
  return { ...summary, elapsedMs, ...(RAW ? { samples: results } : {}) };
}

// Only compare equal measurement windows and source-reuse modes.
function previousRun(config, base) {
  if (!fs.existsSync(RESULTS)) return null;
  const files = fs.readdirSync(RESULTS).filter((f) => f.endsWith(`-${config.profile}.json`)).sort().reverse();
  for (const f of files) {
    const run = JSON.parse(fs.readFileSync(path.join(RESULTS, f), "utf8"));
    if (run.base === base && run.seconds === config.seconds && Boolean(run.sameCode) === config.sameCode &&
        run.levels.some((level) => config.levels.includes(level)) &&
        (config.profile === "mixed"
          ? run.langs.join(",") === config.langs.join(",")
          : run.langs.some((lang) => config.langs.includes(lang)))) return run;
  }
  return null;
}

const delta = (now, before) => {
  if (now == null || before == null || before === 0) return "";
  const d = Math.round(((now - before) / before) * 100);
  return ` (${d >= 0 ? "+" : ""}${d}%)`;
};

const prev = previousRun(config, BASE);
console.log(`${config.profile}: ${config.langs.join(", ")} at ${config.levels.join("/")} concurrent` +
  `${config.seconds ? `, ${config.seconds} s each` : ""} against ${BASE}`);
if (prev) console.log(`comparing with the previous ${config.profile} run (${prev.startedAt}${prev.label ? ` / ${prev.label}` : ""})`);

const startedAt = new Date().toISOString();
const steps = [];
try {
  const workloads = profileName === "mixed" ? [config.langs] : config.langs.map((lang) => [lang]);
  for (const langs of workloads) {
    for (const level of config.levels) {
      const s = await step(langs, level, config.seconds);
      steps.push(s);
      const before = prev?.steps.find((p) => p.lang === s.lang && p.concurrency === s.concurrency);
      const line = config.seconds === 0
        ? `${s.lang.padEnd(11)} ${s.failed ? "FAIL" : "ok  "} ${String(s.p50 ?? "-").padStart(6)} ms${delta(s.p50, before?.p50)}`
        : `${s.lang.padEnd(11)} x${String(s.concurrency).padEnd(3)} ${String(s.perMin).padStart(6)}/min${delta(s.perMin, before?.perMin)}` +
          `  p50 ${s.p50 ?? "-"} ms${delta(s.p50, before?.p50)}  p95 ${s.p95 ?? "-"} ms${delta(s.p95, before?.p95)}  ok ${s.ok}/${s.requests}`;
      console.log(line);
      for (const [why, count] of Object.entries(s.errors)) console.log(`    ${count} x ${why}`);
      for (const language of s.languages ?? []) {
        const prior = before?.languages?.find((result) => result.lang === language.lang);
        console.log(`  ${language.lang} x${language.concurrency}: ${language.perMin}/min${delta(language.perMin, prior?.perMin)}` +
          `  p50 ${language.p50 ?? "-"} ms${delta(language.p50, prior?.p50)}  p95 ${language.p95 ?? "-"} ms${delta(language.p95, prior?.p95)}  ok ${language.ok}/${language.requests}`);
      }
      if (config.seconds) await sleep(5000);
    }
  }
} catch (err) {
  console.error(`\nStopped: ${err.message}`);
  steps.length = 0;
}

// exitCode, not process.exit(): exiting while fetch sockets are still open trips a libuv
// assertion on Windows, which exits 127 instead of the real code.
if (steps.length === 0) {
  process.exitCode = 1;
} else {
  fs.mkdirSync(RESULTS, { recursive: true });
  const file = path.join(RESULTS, `${startedAt.replace(/[:.]/g, "-")}-${config.profile}.json`);
  fs.writeFileSync(file, JSON.stringify({ startedAt, base: BASE, ...config, steps }, null, 2));
  const failed = steps.reduce((sum, s) => sum + s.failed, 0);
  console.log(`\n${failed ? `${failed} failed request(s)` : "no failures"}; saved ${path.relative(process.cwd(), file)}`);
  process.exitCode = failed ? 1 : 0;
}
