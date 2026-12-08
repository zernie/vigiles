/**
 * Tests for `runScript` (src/run-script.ts) — the general program runner that
 * `runHook` specializes.
 *
 * Two properties matter here and nowhere else:
 *
 *  1. **Both streams come back.** The bug that motivated the split: a hand-rolled
 *     `execFileSync` runner returns stdout ALONE on success, so advisory output
 *     (which tools, including vigiles's own compiled-hook `notice()`, write to
 *     stderr) silently disappears and a healthy react hook reports as dead.
 *  2. **A script result has no decision.** A HOOK has a decision; a SCRIPT has
 *     effects. Carrying an always-meaningless `decision` field would teach the
 *     reader the field means nothing, so the type must not have one.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { registeredHarnessSecrets } from "./adapter-registry.js";

import { runScript, runScriptWith, type RunScriptDeps } from "./run-script.js";
import { planScriptRun, type RouteOptions } from "./script-route.js";
import { parseSandboxOption } from "./core/script-options.js";
import type { Confiner } from "./core/confine.js";
import type { Confinement } from "./core/confinement.js";
import type { RouteFacts } from "./core/sandbox-route.js";
import { hostSandbox } from "./host/sandbox-availability.io.js";
import { runHook } from "./run-hook.js";
import { check, assertChecks } from "./check.js";

// The v50 throwing forms, as the checks that replaced them.
const assertNoWrite = (
  r: { readonly filesWritten?: readonly string[] },
  pattern: string | RegExp,
): void => {
  assertChecks(r, [check.writes({ none: [pattern] })]);
};

/** A temp dir holding one script file. */
function scriptDir(name: string, body: string): string {
  const dir = mkdtempSync(join(tmpdir(), "vigiles-runscript-"));
  writeFileSync(join(dir, name), body);
  return dir;
}

test("runs a plain program and returns exit code plus BOTH streams", () => {
  const dir = scriptDir(
    "check.sh",
    'echo "scanning..."\necho "0 broken links" >&2\nexit 0\n',
  );
  const r = runScript("bash check.sh", { cwd: dir });
  assert.equal(r.exitCode, 0);
  assert.equal(r.stdout, "scanning...\n");
  // The load-bearing one: an execFileSync-shaped runner drops exactly this.
  assert.equal(r.stderr, "0 broken links\n");
});

test("a script result carries NO decision — a script has effects, not a verdict", () => {
  const dir = scriptDir("ok.sh", "exit 0\n");
  const r: object = runScript("bash ok.sh", { cwd: dir });
  // These belong to the hook layer. Their absence is the point of the split:
  // a field that is always meaningless is worse than no field.
  assert.equal("decision" in r, false, "no decision on a script result");
  assert.equal("blocked" in r, false, "no blocked on a script result");
  assert.equal("json" in r, false, "no parsed hook JSON on a script result");
});

test("a non-zero exit is a RESULT, not an exception, and keeps both streams", () => {
  const dir = scriptDir("fail.sh", 'echo "partial"\necho "boom" >&2\nexit 3\n');
  const r = runScript("bash fail.sh", { cwd: dir });
  assert.equal(r.exitCode, 3);
  assert.equal(r.stdout, "partial\n");
  assert.equal(r.stderr, "boom\n");
});

test("stdin is optional, and delivered when given", () => {
  const dir = scriptDir("cat.sh", "cat\n");
  // No stdin: the program sees an empty stream and does not hang.
  assert.equal(runScript("bash cat.sh", { cwd: dir }).stdout, "");
  // With stdin: delivered verbatim.
  const r = runScript("bash cat.sh", { cwd: dir, stdin: "hello payload" });
  assert.equal(r.stdout, "hello payload");
});

test("env and cwd reach the program", () => {
  const dir = scriptDir("env.sh", 'echo "$GREETING at $(basename "$PWD")"\n');
  const r = runScript("bash env.sh", { cwd: dir, env: { GREETING: "hi" } });
  assert.match(r.stdout, /^hi at vigiles-runscript-/);
});

test("an unconfined run leaves filesWritten UNDEFINED, and write assertions refuse it", () => {
  // The script really does write. Recording writes requires confinement, so an
  // unconfined run knows nothing — and must say so rather than report a clean
  // bill of health.
  const dir = scriptDir("w.sh", "echo hi > made-a-file.txt\n");
  const r = runScript("bash w.sh", {
    cwd: dir,
    sandbox: { dangerouslyUnsandboxed: "this test is about an unconfined run" },
  });
  assert.equal(r.exitCode, 0);
  assert.ok(existsSync(join(dir, "made-a-file.txt")), "it really wrote");
  assert.equal(r.filesWritten, undefined, "unconfined records nothing");
  assert.throws(() => {
    assertNoWrite(r, "made-a-file.txt");
  }, /never recorded/i);
});

test.skipIf(hostSandbox().kind !== "usable")(
  "by default your own run is confined in its cwd and records its writes",
  () => {
    const dir = scriptDir("w.sh", "echo hi > made-a-file.txt\n");
    const r = runScript("bash w.sh", { cwd: dir });
    assert.equal(r.confinement?.kind, "confined");
    // Guards: the default run records writes, so write checks look at something.
    assert.deepEqual(r.filesWritten, ["made-a-file.txt"]);
  },
);

test("egress defaults to an empty record rather than undefined", () => {
  const dir = scriptDir("ok.sh", "exit 0\n");
  assert.deepEqual([...runScript("bash ok.sh", { cwd: dir }).egress], []);
});

test("runHook is runScript plus the hook protocol — same effects, plus a decision", () => {
  // Source-compatibility: the hook layer still delivers the event as JSON on
  // stdin and still reports a decision, while inheriting the script fields.
  const dir = scriptDir(
    "hook.sh",
    // Echo back the event it was handed, and deny.
    'cat > event.json\necho "guard ran" >&2\nexit 2\n',
  );
  // Unconfined: this hook denies everything, so in the sandbox its deny of
  // the canary would make the run inconclusive (and overwrite event.json).
  const r = runHook(
    "bash hook.sh",
    { hook_event_name: "PreToolUse", tool_name: "Bash" },
    {
      cwd: dir,
      sandbox: {
        dangerouslyUnsandboxed: "a deny-all hook, read for its protocol",
      },
    },
  );
  assert.equal(r.blocked, true, "exit 2 is a block");
  assert.equal(r.stderr, "guard ran\n", "script fields are inherited");
  const delivered: unknown = JSON.parse(
    readFileSync(join(dir, "event.json"), "utf-8"),
  );
  assert.deepEqual(delivered, {
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
  });
});

// ---------------------------------------------------------------------------
// planScriptRun — the ONE confinement decision (Codex round 2, P1).
//
// The pre-flight in `experimental_runPluginGuards` must know where a run
// starts and which environment it gets BEFORE it runs anything. It used to
// answer with its own copy of the mode expression, and the copy did not know
// `recordEgress` confines. These pin the decision itself, so a future option
// that selects confinement cannot be added in one reader and missed in the
// other.
// ---------------------------------------------------------------------------

/** This process, as the route reads it. */
const HOST = {
  platform: process.platform,
  cwd: process.cwd(),
  home: homedir(),
  tmp: tmpdir(),
  credentialFiles: registeredHarnessSecrets(),
  env: { expectSandbox: false, githubHosted: false, inContainer: false },
};

/** A route's options with the caller's raw `sandbox`, as a door receives them. */
type PlanInput = RouteOptions & { readonly sandbox?: unknown };

/** Plan a run the way a door does: parse `sandbox` once, then route. */
function plan(
  input: PlanInput,
  f: RouteFacts,
): ReturnType<typeof planScriptRun> {
  const { sandbox, ...opts } = input;
  return planScriptRun(opts, parseSandboxOption(sandbox, "runScript"), f, HOST);
}

const facts = (over: Partial<RouteFacts> = {}): RouteFacts => ({
  availability: { kind: "usable" },
  platform: "linux",
  release: { os: "linux", distro: "debian", root: false },
  expectSandbox: false,
  githubHosted: false,
  inContainer: false,
  ...over,
});
const unusableFacts = (over: Partial<RouteFacts> = {}): RouteFacts =>
  facts({
    availability: {
      kind: "unusable",
      missing: [{ kind: "probe-failed", detail: "NO-SANDBOX" }],
    },
    ...over,
  });

/** The confinement a route runs with, or the refusal's message. */
function routeOf(opts: PlanInput, f: RouteFacts): Confinement | string {
  const { route } = plan(opts, f);
  return route.kind === "run" ? route.confinement : route.message;
}

test("your own code runs GUARDED by default: inherited env, start dir read-only", () => {
  assert.deepEqual(routeOf({}, facts()), {
    kind: "confined",
    profile: "guarded",
    env: "inherited",
    writable: { kind: "scratch-only", startDir: process.cwd() },
    network: { kind: "none" },
    processes: "contained",
  });
  // Guards: a cwd is the caller's dir, writable.
  const inCwd = routeOf({ cwd: "/w" }, facts());
  assert.deepEqual(
    typeof inCwd === "object" && inCwd.kind === "confined"
      ? inCwd.writable
      : inCwd,
    { kind: "caller-dir", dir: "/w" },
  );
});

test("recordEgress and egress confine with a BUILT env — the term the second copy missed", () => {
  const rec = routeOf({ recordEgress: true }, facts());
  assert.equal(typeof rec === "object" && rec.kind, "confined");
  assert.deepEqual(
    typeof rec === "object" && rec.kind === "confined"
      ? [rec.env, rec.network]
      : rec,
    ["built", { kind: "record" }],
  );
  const allow = routeOf({ egress: { allow: ["x"] } }, facts());
  assert.deepEqual(
    typeof allow === "object" && allow.kind === "confined"
      ? allow.network
      : allow,
    { kind: "allow", hosts: ["x"] },
  );
});

test("foreign code runs ISOLATED in a fresh dir", () => {
  const r = routeOf({ trusted: false }, facts());
  assert.deepEqual(
    typeof r === "object" && r.kind === "confined"
      ? [r.profile, r.env, r.writable]
      : r,
    ["isolated", "built", { kind: "fresh" }],
  );
});

test("without a sandbox every run refuses, your own code included", () => {
  for (const opts of [
    {},
    { trusted: false },
    { recordEgress: true },
    { egress: { allow: ["x"] } },
    { sandbox: "strict" as const },
  ]) {
    // Guards: a refusal names why the sandbox is missing.
    const refused = routeOf(opts, unusableFacts());
    assert.match(typeof refused === "string" ? refused : "", /NO-SANDBOX/);
  }
});

test("VIGILES_EXPECT_SANDBOX turns an unconfined own run into a refusal, never an opt-out", () => {
  // Guards: the promise refuses the run the machine would have let through.
  assert.equal(
    typeof routeOf({}, unusableFacts({ expectSandbox: true })),
    "string",
  );
  assert.deepEqual(
    routeOf(
      { sandbox: { dangerouslyUnsandboxed: "why" } },
      unusableFacts({ expectSandbox: true }),
    ),
    { kind: "unconfined", why: { kind: "opted-out", reason: "why" } },
  );
});

test("an opt-out beside writable is a TypeError, never a silently dropped list", () => {
  for (const sandbox of [
    { dangerouslyUnsandboxed: "x" },
    { external: "the CI container" },
  ])
    // Guards: an unconfined run has no write list to extend, so the pair is refused.
    assert.throws(() => plan({ writable: ["/opt/out"], sandbox }, facts()), {
      name: "TypeError",
      message: /writable/,
    });
});

test("an opt-out beside recordEgress or egress is a TypeError", () => {
  for (const opts of [
    { recordEgress: true, sandbox: { external: "the CI container" } },
    { recordEgress: true, sandbox: { dangerouslyUnsandboxed: "x" } },
    { egress: { allow: ["x"] }, sandbox: { dangerouslyUnsandboxed: "x" } },
  ])
    // Guards: both need the sandbox's proxy, so the pair means nothing.
    assert.throws(() => plan(opts, facts()), TypeError);
});

test("writable: absolute and outside credential stores, ~ expanded", () => {
  assert.deepEqual(
    plan({ writable: ["~/build", "/opt/out"] }, facts()).plan.extraWritable,
    [join(homedir(), "build"), "/opt/out"],
  );
  assert.throws(
    () => plan({ writable: ["rel/dir"] }, facts()),
    /not an absolute path/,
  );
  for (const w of ["~/.ssh", "~/.aws/sub", "~"])
    // Guards: a credential store stays unwritable, entered from inside or above.
    assert.throws(() => plan({ writable: [w] }, facts()), /credential store/);
});

test("writable: every registered harness's login file and its folder are refused", () => {
  const declared = registeredHarnessSecrets();
  // Guards: the check has something to check (a harness declares its login).
  assert.ok(declared.length > 0);
  for (const file of declared) {
    const folder = dirname(file) === "." ? file : dirname(file);
    for (const w of [`~/${file}`, `~/${folder}`])
      // Guards: a login file or the folder holding it is never made writable,
      // and the line says why and what to do instead.
      assert.throws(
        () => plan({ writable: [w] }, facts()),
        /credential store or login .*denies reading it.*Fix: give a directory outside it/,
      );
  }
});

/** Fake deps: a direct spawner and a fake sandbox, counted. */
function fakeDeps(sandbox: "usable" | "unusable" | "never-launched"): {
  readonly deps: RunScriptDeps;
  readonly probes: () => number;
} {
  let probes = 0;
  const confiner: Confiner =
    sandbox === "unusable"
      ? { kind: "unusable", reason: "NO-SANDBOX" }
      : {
          kind: "usable",
          name: "fake",
          runSync: (req) =>
            sandbox === "never-launched"
              ? { launched: false, stderr: "srt: could not start" }
              : {
                  launched: true,
                  status: 0,
                  signal: null,
                  stdout: `confined:${req.network.kind}`,
                  stderr: "",
                  filesWritten: [],
                  createdDangerous: [],
                  timedOut: false,
                  egress: [
                    { host: "a", port: 443, ts: 1, allowed: true },
                    { host: "b", port: 443, ts: 2, allowed: false },
                  ],
                },
          run: () => Promise.reject(new Error("unused")),
        };
  const deps: RunScriptDeps = {
    direct: () => ({ status: 0, signal: null, stdout: "direct", stderr: "" }),
    confiner: () => {
      probes += 1;
      return confiner;
    },
  };
  return { deps, probes: () => probes };
}

test("runScriptWith runs an untrusted command in the sandbox", () => {
  const { deps } = fakeDeps("usable");
  const r = runScriptWith("x", "", { trusted: false }, deps);
  assert.equal(r.stdout, "confined:none");
  assert.deepEqual(r.filesWritten, []);
  assert.equal(r.egressDropped, undefined);
});

test("an allowlist run reports what the proxy refused as dropped", () => {
  const { deps } = fakeDeps("usable");
  const r = runScriptWith("x", "", { egress: { allow: ["a"] } }, deps);
  assert.equal(r.stdout, "confined:allow");
  // Guards: refused requests are counted, and named in `egress` with allowed: false.
  assert.deepEqual(r.egressDropped, { packets: 1, bytes: 0 });
  assert.deepEqual(
    r.egress.map((e) => [e.host, e.allowed]),
    [
      ["a", true],
      ["b", false],
    ],
  );
});

test("your own run is confined where the sandbox works, and says how", () => {
  const { deps } = fakeDeps("usable");
  const r = runScriptWith("x", "", {}, deps);
  assert.equal(r.stdout, "confined:none");
  assert.equal(r.confinement?.kind, "confined");
  assert.deepEqual(r.termination, { kind: "exited", code: 0 });
  // Guards: createdDangerous belongs to a caller dir only.
  assert.equal(r.createdDangerous, undefined);
  assert.deepEqual(
    runScriptWith("x", "", { cwd: tmpdir() }, deps).createdDangerous,
    [],
  );
});

test("an opt-out never probes the sandbox", () => {
  const { deps, probes } = fakeDeps("usable");
  const r = runScriptWith(
    "x",
    "",
    { sandbox: { dangerouslyUnsandboxed: "a test" } },
    deps,
  );
  assert.equal(r.stdout, "direct");
  assert.equal(probes(), 0);
});

test("without a sandbox your own run refuses, names the opt-out, and spawns nothing", () => {
  const unusable: Confiner = { kind: "unusable", reason: "NO-SANDBOX-PROBE" };
  let spawned = 0;
  const deps: RunScriptDeps = {
    ...fakeDeps("usable").deps,
    direct: () => {
      spawned += 1;
      return { status: 0, signal: null, stdout: "", stderr: "" };
    },
    confiner: () => unusable,
  };
  // Guards: the refusal names the missing piece and the caller's way out.
  assert.throws(() => runScriptWith("x", "", {}, deps), /NO-SANDBOX-PROBE/);
  assert.throws(() => runScriptWith("x", "", {}, deps), /sandbox: \{ off/);
  // Guards: no unconfined run happened for want of a sandbox.
  assert.equal(spawned, 0);
});

test("sandbox: false runs direct with one deprecation line per process", () => {
  const lines: string[] = [];
  const deps: RunScriptDeps = {
    ...fakeDeps("usable").deps,
    notice: (l) => lines.push(l),
  };
  runScriptWith(
    "x",
    "",
    { sandbox: { dangerouslyUnsandboxed: "a test fixture we wrote" } },
    deps,
  );
  runScriptWith(
    "x",
    "",
    { sandbox: { dangerouslyUnsandboxed: "a test fixture we wrote" } },
    deps,
  );
  // Guards: the line is printed, and printed once.
  assert.equal(lines.filter((l) => /deprecated/.test(l)).length, 1);
});

test("a timeout is a termination of its own, and exit code 1", () => {
  const deps: RunScriptDeps = {
    ...fakeDeps("usable").deps,
    direct: () => ({
      status: null,
      signal: "SIGTERM",
      stdout: "",
      stderr: "",
      timedOut: true,
    }),
  };
  const r = runScriptWith(
    "x",
    "",
    { sandbox: { dangerouslyUnsandboxed: "t" }, timeoutMs: 50 },
    deps,
  );
  assert.equal(r.exitCode, 1);
  // Guards: never inferred from the exit code.
  assert.deepEqual(r.termination, { kind: "timed-out", afterMs: 50 });
  const killed = runScriptWith(
    "x",
    "",
    { sandbox: { dangerouslyUnsandboxed: "t" } },
    {
      ...deps,
      direct: () => ({
        status: null,
        signal: "SIGKILL",
        stdout: "",
        stderr: "",
      }),
    },
  );
  assert.deepEqual(killed.termination, {
    kind: "signalled",
    signal: "SIGKILL",
  });
});

test("an unusable sandbox refuses an untrusted run", () => {
  const { deps } = fakeDeps("unusable");
  assert.throws(
    () => runScriptWith("x", "", { trusted: false }, deps),
    /NO-SANDBOX/,
  );
});

test("the battery's unconfinedBattery is no opt-out for runScript", () => {
  const { deps } = fakeDeps("unusable");
  // Guards: `runScript` declares no `unconfinedBattery`; an untyped caller who
  // passes it is refused like any run with no sandbox, never run direct.
  assert.throws(
    () =>
      Reflect.apply(runScriptWith, undefined, [
        "x",
        "",
        { unconfinedBattery: { reason: "a CI VM" } },
        deps,
      ]),
    /NO-SANDBOX/,
  );
});

test("a sandbox that never launches throws, never reads as the command's exit", () => {
  // Guards: srt's own exit 1 is not a hook that exited 1.
  const { deps } = fakeDeps("never-launched");
  assert.throws(
    () => runScriptWith("x", "", { trusted: false }, deps),
    /failed before the command ran: srt: could not start/,
  );
});

test("a sandbox that goes away between the route and the run throws its reason", () => {
  // `runScriptWith` asks the confiner once to route and again to run; the
  // second answer is the one the run gets.
  const usable = fakeDeps("usable").deps.confiner();
  const answers: readonly Confiner[] = [
    usable,
    { kind: "unusable", reason: "SANDBOX-GONE" },
  ];
  let asked = 0;
  const deps: RunScriptDeps = {
    direct: () => ({ status: 0, signal: null, stdout: "direct", stderr: "" }),
    confiner: () => answers[Math.min(asked++, 1)] ?? usable,
  };
  // Guards: a sandbox lost after routing never falls through to a direct run.
  assert.throws(
    () => runScriptWith("x", "", { trusted: false }, deps),
    /SANDBOX-GONE/,
  );
});

test.skipIf(hostSandbox().kind !== "usable")(
  "the real sandbox confines a run, records its writes and clears the env",
  () => {
    process.env.VIG_FAKE_SECRET = "leaked";
    try {
      const cwd = mkdtempSync(join(tmpdir(), "vigiles-srt-run-"));
      const r = runScript(
        'echo hi > a.txt; printf "[%s]" "$VIG_FAKE_SECRET"; exit 4',
        { trusted: false, cwd },
      );
      assert.equal(r.exitCode, 4);
      // Guards: a host secret never reaches the confined command.
      assert.equal(r.stdout, "[]");
      // Guards: a confined run records its writes, so write checks look at something.
      assert.deepEqual(r.filesWritten, ["a.txt"]);
    } finally {
      delete process.env.VIG_FAKE_SECRET;
    }
  },
);

test("a raw consent key from an untyped caller never opts out, and never beats strict", () => {
  const { deps } = fakeDeps("usable");
  const promised: RunScriptDeps = {
    ...deps,
    facts: () => facts({ expectSandbox: true }),
  };
  // What a JavaScript caller can pass: a key that is no option of runScript.
  const smuggled = [
    { timeoutMs: 10000, consent: "x" },
    { sandbox: "strict", consent: "x" },
    { timeoutMs: 10000, consent: "" },
  ] as const;
  for (const opts of smuggled) {
    // Guards: only the caller's own sandbox: { off } leaves the sandbox; a
    // `consent` key is not an option, so the run stays confined.
    assert.equal(
      runScriptWith("x", "", opts, promised).confinement?.kind,
      "confined",
    );
  }
});

test("an empty opt-out reason is refused, not taken as consent", () => {
  const { deps } = fakeDeps("usable");
  for (const off of ["", "   "]) {
    // Guards: an opt-out must state its reason; a blank one is a TypeError
    // before anything runs.
    assert.throws(
      () =>
        runScriptWith(
          "x",
          "",
          { sandbox: { dangerouslyUnsandboxed: off } },
          deps,
        ),
      TypeError,
    );
  }
});
