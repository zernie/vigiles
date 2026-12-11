/**
 * The composition root of the execution tier: `testbud test` writing
 * `.testbud/coverage.json` (cli.ts `recordRunCoverage`).
 *
 * Driven through the REAL built CLI, because the defect this file exists for was
 * not in the merge but in what the caller failed to TELL it. Reproduced
 * 2026-08-11 on the fixture below: a harness repointed from `.testbud/hooks/a.hook.mjs` to
 * `.testbud/hooks/b.hook.mjs` and re-run left records for both, and `testbud lint` then printed
 * "2 MEASURED BY A RUN" — execution-tier coverage for a hook nothing executes.
 * The record never expired either: freshness is keyed to the SURFACE's text, and
 * rewriting the test does not touch the hook.
 *
 * Deterministic, model-free, offline → the free unit tier, like scan-cli.test.ts.
 */
import { test, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

import { initGitRepo, makeTmpDir, cleanupTmpDir } from "./core/test-utils.js";

// __dirname is src/ when vitest resolves the .ts source → ".." is the repo root.
const CLI = resolve(import.meta.dirname, "..", "dist", "cli.js");
const RUN_HOOK = resolve(import.meta.dirname, "..", "dist", "run-hook.js");
const LOAD_HOOK = resolve(import.meta.dirname, "..", "dist", "load-hook.js");
const ASSERT = resolve(
  import.meta.dirname,
  "..",
  "dist",
  "entries/hook/testing.js",
);
const HOOK_ENTRY = resolve(
  import.meta.dirname,
  "..",
  "dist",
  "entries/hook.js",
);
const ROOT_ENTRY = resolve(
  import.meta.dirname,
  "..",
  "dist",
  "entries/index.js",
);

let dir: string;

/** A harness whose only act is running one of the fixture's hooks. */
function harnessExercising(hook: string): string {
  return (
    `import { runHook } from ${JSON.stringify(RUN_HOOK)};\n` +
    `const r = runHook("node ${hook}", { hook_event_name: "PreToolUse", ` +
    `tool_name: "Bash", tool_input: {} });\n` +
    `if (r.exitCode !== 0) process.exit(1);\n`
  );
}

function write(rel: string, body: string): void {
  const abs = join(dir, rel);
  mkdirSync(resolve(abs, ".."), { recursive: true });
  writeFileSync(abs, body);
}

/** Surface paths in the artifact, or `null` when no artifact was written. */
function recorded(): string[] | null {
  const file = join(dir, ".testbud", "coverage.json");
  if (!existsSync(file)) return null;
  const doc = JSON.parse(readFileSync(file, "utf-8")) as {
    runs: { path: string }[];
  };
  return doc.runs.map((r) => r.path).sort();
}

function testbudTest(...args: string[]): void {
  execFileSync("node", [CLI, "test", ...args], {
    cwd: dir,
    encoding: "utf-8",
    stdio: "pipe",
    timeout: 60000,
  });
}

/** `testbud lint`'s output. It exits non-zero on findings, which is not an error here. */
function testbudLint(): string {
  try {
    return execFileSync("node", [CLI, "lint"], {
      cwd: dir,
      encoding: "utf-8",
      stdio: "pipe",
      timeout: 60000,
    });
  } catch (e) {
    const r = e as { stdout?: string; stderr?: string };
    return `${r.stdout ?? ""}${r.stderr ?? ""}`;
  }
}

beforeEach(() => {
  dir = makeTmpDir("cli-cov-record");
  write(".testbud/hooks/a.hook.mjs", "process.exit(0);\n");
  write(".testbud/hooks/b.hook.mjs", "process.exit(0);\n");
  write(
    ".claude/settings.json",
    JSON.stringify({
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [
              {
                type: "command",
                command:
                  "node x hook-runtime run-program .testbud/hooks/a.hook.mjs",
              },
            ],
          },
          {
            matcher: "Edit",
            hooks: [
              {
                type: "command",
                command:
                  "node x hook-runtime run-program .testbud/hooks/b.hook.mjs",
              },
            ],
          },
        ],
      },
    }),
  );
});

afterEach(() => {
  cleanupTmpDir(dir);
});

test("a re-run that drops a surface withdraws the coverage it used to claim", () => {
  write("t.harness.mjs", harnessExercising(".testbud/hooks/a.hook.mjs"));
  testbudTest();
  assert.deepEqual(
    recorded(),
    [".testbud/hooks/a.hook.mjs"],
    "first run records what it ran",
  );

  write("t.harness.mjs", harnessExercising(".testbud/hooks/b.hook.mjs"));
  testbudTest();
  assert.deepEqual(
    recorded(),
    [".testbud/hooks/b.hook.mjs"],
    "the abandoned surface must not stay 'measured by a run'",
  );
});

test("…and a harness emptied of everything withdraws all of it", () => {
  // No new records at all, so nothing overwrites the old key: the case a merge
  // can never reach on its own, and the one an author reaches by deleting code.
  write("t.harness.mjs", harnessExercising(".testbud/hooks/a.hook.mjs"));
  testbudTest();
  write("t.harness.mjs", "// nothing left to run\n");
  testbudTest();
  assert.deepEqual(recorded(), []);
});

test("…but running ONE test by name leaves the other's records alone", () => {
  write("t.harness.mjs", harnessExercising(".testbud/hooks/a.hook.mjs"));
  write("u.harness.mjs", harnessExercising(".testbud/hooks/b.hook.mjs"));
  testbudTest();
  assert.deepEqual(recorded(), [
    ".testbud/hooks/a.hook.mjs",
    ".testbud/hooks/b.hook.mjs",
  ]);

  testbudTest("t.harness.mjs");
  assert.deepEqual(
    recorded(),
    [".testbud/hooks/a.hook.mjs", ".testbud/hooks/b.hook.mjs"],
    "naming one file must not erase the suite",
  );
});

test("…and the retraction survives being spelled `./t.harness.mjs`", () => {
  // 🔴 Measured 2026-08-12, the same fixture as the test above with ONE change:
  // the second run names the file with a `./`. That used to be a different key,
  // so nothing was withdrawn and `lint` printed "1 MEASURED BY A RUN" for a hook
  // an emptied harness no longer touches — with no expiry, since freshness is
  // keyed to the SURFACE's text and rewriting the test does not change it.
  write("t.harness.mjs", harnessExercising(".testbud/hooks/a.hook.mjs"));
  testbudTest();
  assert.deepEqual(recorded(), [".testbud/hooks/a.hook.mjs"]);

  write("t.harness.mjs", "// nothing left to run\n");
  testbudTest("./t.harness.mjs");
  assert.deepEqual(
    recorded(),
    [],
    "a spelling of the same file must retract the same record",
  );
});

test("…and being spelled as an ABSOLUTE path", () => {
  write("t.harness.mjs", harnessExercising(".testbud/hooks/a.hook.mjs"));
  testbudTest();
  write("t.harness.mjs", "// nothing left to run\n");
  testbudTest(join(dir, "t.harness.mjs"));
  assert.deepEqual(recorded(), []);
});

test("one script run under two spellings holds ONE record", () => {
  // The other half of the same split: without a canonical key the artifact grows
  // an entry per spelling, so `by` stops identifying the script that ran.
  write("t.harness.mjs", harnessExercising(".testbud/hooks/a.hook.mjs"));
  testbudTest("./t.harness.mjs");
  testbudTest();
  const file = join(dir, ".testbud", "coverage.json");
  const doc = JSON.parse(readFileSync(file, "utf-8")) as {
    runs: { path: string; by: string }[];
  };
  assert.equal(doc.runs.length, 1, JSON.stringify(doc.runs));
});

test("a DELETED harness stops granting coverage — the case no re-run can withdraw", () => {
  // 🔴 The retraction set is the scripts a run EXECUTED, so it can only ever
  // withdraw what `discoverScripts` still finds. Delete the harness and there is
  // no future `testbud test` that names it — while the record stays FRESH,
  // because freshness is keyed to the SURFACE's text and deleting the test does
  // not touch the hook. Permanent, unfalsifiable execution coverage.
  //
  // Driven through `lint` rather than `test`, because that is the whole point:
  // the record survives precisely when nobody re-runs the tier.
  write("t.harness.mjs", harnessExercising(".testbud/hooks/a.hook.mjs"));
  testbudTest();
  assert.deepEqual(
    recorded(),
    [".testbud/hooks/a.hook.mjs"],
    "precondition: a real record",
  );
  assert.match(
    testbudLint(),
    /1 MEASURED BY A RUN/,
    "precondition: lint reads the record as execution coverage",
  );

  // One change: the harness is gone. The artifact is untouched on purpose — the
  // rule is a read-time judgement about this checkout, not a rewrite.
  rmSync(join(dir, "t.harness.mjs"));
  assert.deepEqual(
    recorded(),
    [".testbud/hooks/a.hook.mjs"],
    "the record is still on disk",
  );
  const after = testbudLint();
  assert.doesNotMatch(
    after,
    /MEASURED BY A RUN/,
    "nothing in this tree executes the hook any more",
  );
  assert.match(after, /no test or eval/);
});

test("…and putting the harness back restores the credit, without re-running it", () => {
  // The QUIET half, and the property that makes this safe for a partial checkout:
  // nothing is deleted, so the answer follows the tree rather than outliving it.
  write("t.harness.mjs", harnessExercising(".testbud/hooks/a.hook.mjs"));
  testbudTest();
  const saved = readFileSync(join(dir, "t.harness.mjs"), "utf-8");
  rmSync(join(dir, "t.harness.mjs"));
  assert.doesNotMatch(testbudLint(), /MEASURED BY A RUN/);
  writeFileSync(join(dir, "t.harness.mjs"), saved);
  assert.match(testbudLint(), /1 MEASURED BY A RUN/);
});

// ─── the IN-PROCESS tier records too ──────────────────────────────────────────
//
// 🔴 The documented cheapest path — `loadHook(file)` + `assertHookDenies` —
// recorded a check and no SURFACE, so the child exited a non-vacuous pass with an
// empty `surfaces` list, `runsFromResults` discarded it, and a harness that
// really did execute a compiled hook produced NO execution record. Unlike every
// other coverage defect here that is a false NEGATIVE, so the fix's own risk runs
// the other way: recording a LOAD rather than a RUN. Both halves are driven end
// to end through the real CLI below.
test("a harness that EVALUATES a compiled hook in-process records it", () => {
  write(
    ".testbud/hooks/guard.hook.mjs",
    `import { experimental_defineHook, deny, allow } from ${JSON.stringify(HOOK_ENTRY)};\n` +
      `export default experimental_defineHook({ on: "PreToolUse", \n` +
      `  decide: (e) => e.command.runs("git push", { force: true }) ? deny("no") : allow() });\n`,
  );
  // The hook is wired into settings, so discovery sees it as a surface; the
  // harness never spawns anything — it loads the program and asserts in-process.
  write(
    ".claude/settings.json",
    JSON.stringify({
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [
              {
                type: "command",
                command:
                  "node x hook-runtime run-program .testbud/hooks/guard.hook.mjs",
              },
            ],
          },
        ],
      },
    }),
  );
  write(
    "t.harness.mjs",
    `import { experimental_loadHook as loadHook } from ${JSON.stringify(LOAD_HOOK)};\n` +
      `import { runHookProgram, experimental_decision } from ${JSON.stringify(ASSERT)};\n` +
      `import { assertChecks } from ${JSON.stringify(ROOT_ENTRY)};\n` +
      `const h = await loadHook(".testbud/hooks/guard.hook.mjs");\n` +
      `assertChecks(runHookProgram(h, { hook_event_name: "PreToolUse", tool_name: "Bash",\n` +
      `  tool_input: { command: "git push --force" } }), [experimental_decision("deny")]);\n`,
  );
  testbudTest();
  assert.deepEqual(
    recorded(),
    [".testbud/hooks/guard.hook.mjs"],
    "an in-process evaluation is an execution and must be recorded",
  );
});

test("…but a harness that only LOADS one records nothing", () => {
  // The half a careless fix breaks. Loading a hook to inspect its shape has not
  // run it, and recording that would be the empty-file-counts substitution the
  // execution tier exists to remove. Same fixture, one line shorter.
  write(
    ".testbud/hooks/guard.hook.mjs",
    `import { experimental_defineHook, deny, allow } from ${JSON.stringify(HOOK_ENTRY)};\n` +
      `export default experimental_defineHook({ on: "PreToolUse", \n` +
      `  decide: () => allow() });\n`,
  );
  write(
    "t.harness.mjs",
    `import { experimental_loadHook as loadHook } from ${JSON.stringify(LOAD_HOOK)};\n` +
      `import { runHook } from ${JSON.stringify(RUN_HOOK)};\n` +
      `const h = await loadHook(".testbud/hooks/guard.hook.mjs");\n` +
      `if (typeof h !== "object") process.exit(1);\n` +
      // Something else must run, or the script is vacuous and records nothing
      // for a different reason — this keeps the test about the LOAD.
      `runHook("node .testbud/hooks/a.hook.mjs", { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {} });\n`,
  );
  testbudTest();
  assert.deepEqual(
    recorded(),
    [".testbud/hooks/a.hook.mjs"],
    "the loaded-but-never-evaluated hook must not appear",
  );
});

test("a repo whose run exercises nothing still gets NO artifact", () => {
  // The invariant that survived the retraction change: absent artifact = today's
  // behaviour, exactly. Nothing to record and nothing to withdraw ⇒ no file, so
  // a fresh clone and somebody else's repo gain neither a file nor a nudge.
  write("t.harness.mjs", "// a unit test of a pure helper\n");
  testbudTest();
  assert.equal(recorded(), null);
});

// ─── discovery must use the harness this repo actually targets ─────────────────
//
// 🔴 Reproduced 2026-08-12. `resolveRecords` called `findUntestedSurfaces` with a
// path alone, so discovery fell back to the Claude Code layout whatever the repo
// was. Since resolution matches each probe against the DISCOVERED surfaces, the
// wrong layout does not error — it discovers a different set, and every probe that
// fails to match is silently dropped. `testbud lint` never had the bug: it threads
// `adapter.layout` into the same function.
//
// The direction demonstrated here is the observable one in the free tier: a repo
// that targets Codex must stop being credited for a `.claude/settings.json` hook,
// which is not a surface of its harness at all. (The mirror direction — a Codex
// skill earning execution coverage — is only reachable through a transcript, i.e.
// the model tier, since a skill probe comes from what FIRED, not from a command
// line. Hook discovery under the Codex layout is JSON-only and does not read
// `config.toml`: a separate, documented layout-port gap, not this fix.)
test("a repo that targets Codex is not credited for a Claude Code hook", () => {
  write("t.harness.mjs", harnessExercising(".testbud/hooks/a.hook.mjs"));
  testbudTest();
  assert.deepEqual(
    recorded(),
    [".testbud/hooks/a.hook.mjs"],
    "precondition: as a Claude Code repo, the run records the hook",
  );

  // One file turns it into a Codex repo. Nothing else changes.
  write(".codex/config.toml", "[mcp_servers]\n");
  write("t.harness.mjs", harnessExercising(".testbud/hooks/a.hook.mjs"));
  testbudTest();
  assert.deepEqual(
    recorded(),
    [],
    "the recorder must discover with the ACTIVE layout, not the default one",
  );
});

// 🔴 Reproduced 2026-08-12, the round after the layout fix above. `--harness=` is
// a SHARED flag (`cli-flag-check.ts`) and `resolveHarnessSelection` ranks it ABOVE
// config and auto-detection — but `resolveRecords` called `harnessLayoutFor(cwd,
// loadConfig())` and never handed it the flag, so the one input whose whole job is
// to override the other two was dropped exactly where the override matters. Same
// silent empty set as before: probes matched against another layout's surfaces
// resolve to nothing and are discarded, and nothing errors.
test("`--harness=` overrides an auto-detected Claude Code repo for the recorder too", () => {
  write("t.harness.mjs", harnessExercising(".testbud/hooks/a.hook.mjs"));
  testbudTest();
  assert.deepEqual(
    recorded(),
    [".testbud/hooks/a.hook.mjs"],
    "precondition: nothing on disk says Codex — this repo auto-detects as Claude Code",
  );

  // Same repo, same run, ONE flag. Under the Codex layout a `.claude/settings.json`
  // hook is not a surface at all, so the probe resolves to nothing and the record
  // is withdrawn.
  testbudTest("--harness=codex");
  assert.deepEqual(
    recorded(),
    [],
    "the flag outranks auto-detection, so discovery must run under the Codex layout",
  );
});

test("…and the flag is not assumed: the default and an explicit `claude-code` still record", () => {
  // The QUIET half. Without it, the check above passes on any change that merely
  // stops recording — a threading fix that mis-read the flag would look identical.
  write("t.harness.mjs", harnessExercising(".testbud/hooks/a.hook.mjs"));
  testbudTest();
  assert.deepEqual(
    recorded(),
    [".testbud/hooks/a.hook.mjs"],
    "no flag: unchanged behaviour",
  );

  testbudTest("--harness=claude-code");
  assert.deepEqual(
    recorded(),
    [".testbud/hooks/a.hook.mjs"],
    "naming the harness this repo already is must change nothing",
  );
});

/**
 * A COLOCATED HARNESS THAT RAN IS RECORDED — end to end, through the real CLI.
 *
 * 🔴 THIS IS THE ONLY TEST THAT PROVES `checks` REACHES THE ARTIFACT. The unit
 * tests in colocated-execution.test.ts hand-build `ScriptRunRecord`s, so every
 * one of them would still pass if `cli.ts` dropped the field between
 * `runScripts` and `runsFromResults` — the whole attribution is silently keyed on
 * a number that travels four hops, and the hops are what break.
 */
test("a colocated harness that reported checks is MEASURED BY A RUN", () => {
  write(
    ".claude/skills/arc/SKILL.md",
    "---\nname: arc\ndescription: does the arc\n---\nbody\n",
  );
  // Asserts through the counter, the way an ordinary harness does — no probe.
  write(
    ".claude/skills/arc/arc.harness.mjs",
    `import { recordCheck } from ${JSON.stringify(
      resolve(import.meta.dirname, "..", "dist", "check-count.js"),
    )};\nrecordCheck();\n`,
  );
  testbudTest();
  assert.ok(
    recorded()?.includes(".claude/skills/arc/SKILL.md"),
    "the run happened and the runner watched it — it must not be reported as a directory listing",
  );
  assert.match(testbudLint(), /MEASURED BY A RUN/);
});

test("…and an EMPTY colocated harness is not, though it also 'passes'", () => {
  // THE QUIET HALF, and the one that matters more. `touch` → runs → exits 0.
  // Without the reported-check bar this file would be promoted from "the file
  // EXISTS" to "MEASURED BY A RUN": the same emptiness wearing the stronger
  // label, which is worse than the hole being closed.
  write(".claude/skills/arc/SKILL.md", "---\nname: arc\n---\nbody\n");
  write(".claude/skills/arc/arc.harness.mjs", "");
  testbudTest();
  // `null` — no artifact at all — is the stronger outcome and the one observed:
  // a repo with nothing to record must not grow a `.testbud/coverage.json`. That
  // is the "absent artifact = today's behaviour, exactly" property.
  assert.deepEqual(
    recorded() ?? [],
    [],
    "an empty script cannot report a check, so it earns no execution record",
  );
  const out = testbudLint();
  assert.doesNotMatch(out, /MEASURED BY A RUN/);
  // …while colocation still credits it, exactly as before this tier existed.
  assert.match(out, /colocated/);
});

// ---------------------------------------------------------------------------
// The artifact stays out of git — the writer keeps `.testbud/.gitignore`, and
// the CLI says so when a repo committed one before that existed.
// ---------------------------------------------------------------------------

/** `testbud test`'s stderr (the tracked-file warning goes there). */
function testbudTestStderr(expectedStatus = 0): string {
  const r = spawnSync("node", [CLI, "test"], {
    cwd: dir,
    encoding: "utf-8",
    timeout: 60000,
  });
  assert.equal(r.status, expectedStatus, `${r.stdout}${r.stderr}`);
  return r.stderr;
}

/** What git would offer to commit under `.testbud/`. */
function gitStatusUnderTestbud(): string[] {
  return execFileSync(
    "git",
    ["status", "--porcelain", "--untracked-files=all"],
    {
      cwd: dir,
      encoding: "utf-8",
    },
  )
    .split("\n")
    .filter((l) => l.includes(".testbud/"));
}

test("the coverage artifact `testbud test` writes is invisible to git", () => {
  initGitRepo(dir);
  write("t.harness.mjs", harnessExercising(".testbud/hooks/a.hook.mjs"));
  const stderr = testbudTestStderr();
  assert.deepEqual(
    recorded(),
    [".testbud/hooks/a.hook.mjs"],
    "the artifact was written",
  );
  assert.deepEqual(gitStatusUnderTestbud(), []);
  assert.doesNotMatch(
    stderr,
    /tracked by git/,
    "nothing tracked, nothing said",
  );
});

test("…and the warning survives a run that finds no harness at all", () => {
  // Codex review on #274: the check sat after the zero-files early return, so a
  // repo whose harness was deleted kept its stale committed artifact in silence.
  initGitRepo(dir);
  write("t.harness.mjs", harnessExercising(".testbud/hooks/a.hook.mjs"));
  testbudTest();
  execFileSync("git", ["add", "-f", ".testbud/coverage.json"], { cwd: dir });
  rmSync(join(dir, "t.harness.mjs"));
  // A run that matches no file fails (#197); the warning is said first anyway.
  const stderr = testbudTestStderr(1);
  assert.match(stderr, /\.testbud\/coverage\.json is tracked by git/);
  assert.match(stderr, /NOTHING matched/);
});

test("a tracked ignore file this very run edits is reported on that run", () => {
  // Codex review on #275: the check ran before the writers, so the FIRST run —
  // the one that dirties the tracked file — said nothing.
  initGitRepo(dir);
  write(".testbud/.gitignore", "# our own rules\n");
  execFileSync("git", ["add", "-f", ".testbud/.gitignore"], { cwd: dir });
  execFileSync(
    "git",
    ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "own"],
    { cwd: dir },
  );
  write("t.harness.mjs", harnessExercising(".testbud/hooks/a.hook.mjs"));
  const stderr = testbudTestStderr();
  assert.match(stderr, /\.testbud\/\.gitignore is tracked by git/);
});

test("an ALREADY-tracked coverage.json gets one warning line on the next run", () => {
  initGitRepo(dir);
  write("t.harness.mjs", harnessExercising(".testbud/hooks/a.hook.mjs"));
  testbudTest();
  // A consumer committed it before testbud ignored it (or forced it past).
  execFileSync("git", ["add", "-f", ".testbud/coverage.json"], { cwd: dir });
  const stderr = testbudTestStderr();
  const lines = stderr.split("\n").filter((l) => /tracked by git/.test(l));
  assert.equal(lines.length, 1, stderr);
  assert.match(lines[0], /\.testbud\/coverage\.json is tracked by git/);
  assert.match(lines[0], /git rm -r --cached \.testbud\/coverage\.json/);
  // Reported, never acted on: the index is the owner's.
  assert.match(
    execFileSync("git", ["ls-files", ".testbud"], {
      cwd: dir,
      encoding: "utf-8",
    }),
    /coverage\.json/,
  );
});

// #281 (D5) — a NESTED bundle's surfaces are recorded, and read back, in the
// repo frame. On 2c0ada7 both halves missed: `resolveRecords` discovered the
// root bundle only, so a run that exercised `plugins/p/.testbud/hooks/n.hook.mjs` recorded
// nothing; and `lint` looked for the artifact in `plugins/p/.testbud/`, which
// nothing ever writes.
test("under bundles: all, a run over a NESTED bundle's hook is recorded and credited", () => {
  write(".testbudrc.json", JSON.stringify({ bundles: "all" }));
  write("plugins/p/.testbud/hooks/n.hook.mjs", "process.exit(0);\n");
  write(
    "plugins/p/.claude-plugin/plugin.json",
    JSON.stringify({
      name: "p",
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [
              {
                type: "command",
                command:
                  "node x hook-runtime run-program .testbud/hooks/n.hook.mjs",
              },
            ],
          },
        ],
      },
    }),
  );
  // Precondition: before any run, lint names the nested hook, in the repo frame.
  assert.match(
    testbudLint(),
    /hook plugins\/p\/\.testbud\/hooks\/n\.hook\.mjs — add e\.g\./,
  );

  write(
    "t.harness.mjs",
    harnessExercising("plugins/p/.testbud/hooks/n.hook.mjs"),
  );
  testbudTest();
  assert.deepEqual(recorded(), ["plugins/p/.testbud/hooks/n.hook.mjs"]);
  assert.doesNotMatch(
    testbudLint(),
    /hook plugins\/p\/\.testbud\/hooks\/n\.hook\.mjs — add e\.g\./,
    "the record must be READ back for the nested bundle too",
  );
});
