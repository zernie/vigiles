/**
 * testbud — run harness-test / eval script files via the CLI.
 *
 * `testbud test` and `testbud eval` discover `*.harness.*` / `*.eval.*`
 * scripts and run each as a child `node` process, so the two-tier
 * harness-testing API (`src/harness-test.ts`, `src/eval.ts`) works as a CI
 * command, not just `node x.mjs`. Scripts may be authored in **JavaScript**
 * (`.mjs` / `.cjs` / `.js`) **or TypeScript** (`.ts` / `.mts` / `.cts`) — a TS
 * script is run through `tsx` when installed, else Node's built-in type
 * stripping (Node >= 22.6). The scripts import from the built `dist/`, so they
 * also run standalone — the CLI just discovers, runs, and aggregates exit codes.
 */
import { RUNNABLE_EXTS, testGlob, type TestTier } from "../../source-kinds.js";
import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { globSync } from "glob";
import {
  CHECK_COUNT_ENV,
  parseCheckReport,
  ungatedField,
  type CheckReport,
  type SurfaceProbe,
} from "../../check-count.js";

/**
 * The outcome of running one script.
 *
 * `"vacuous"` — the script exited 0 and reported that it made ZERO checks. It
 * neither passed nor failed: nothing was verified. See {@link statusFor}.
 */
export type ScriptStatus = "pass" | "skip" | "fail" | "vacuous";

export interface ScriptRunResult {
  readonly file: string;
  readonly code: number;
  readonly status: ScriptStatus;
  /**
   * How many checks the script reported making, or `undefined` when it reported
   * nothing at all — a script that never imports `testbud` has no way to
   * report, and that silence is NOT a claim about it. `0` is a claim: the script
   * loaded the library and used none of it.
   */
  readonly checks?: number;
  /**
   * The surfaces this script was seen to exercise — derived by the tiers from the
   * command they ran and the transcripts they got back, never declared by the
   * author (see `coverage-probe.ts`). Feeds `.testbud/coverage.json`, which lets
   * coverage answer "tested?" by EXECUTION instead of by file name.
   *
   * Absent for a script that reported nothing, and empty for one that reported a
   * count but exercised no identifiable surface — a unit test of a pure helper,
   * say. Neither is a finding.
   */
  readonly surfaces?: readonly SurfaceProbe[];
  /**
   * An eval file that declared no `assert` (vigiles#422): it ran and measured,
   * and nothing in it could fail. Its status stays `pass` — exit code, coverage
   * and `--json` are unchanged — but the summary prints it as "measured, not
   * gated" and leaves it out of the pass tally.
   */
  readonly ungated?: true;
}

/**
 * Exit code a harness/eval script uses to report itself SKIPPED (e.g. the
 * deterministic tier when `claude` isn't installed) — the autotools convention.
 * The runner surfaces it as a loud `⊘ SKIPPED` instead of a silent `✓`, and a
 * skip never fails the run. Scripts call `skip()` (testbud) to emit it.
 */
export const SKIP_EXIT_CODE = 77;

/**
 * What the runner's load hook saw of one script (`harness-resolve-hooks.mts`).
 *
 * `marked` — the hook saw the script's module as an ES module and planted a
 * marker import at the top of it. `linked` — that marker evaluated, which ESM
 * only does once the WHOLE import graph was found, parsed and linked.
 */
export interface LoadEvidence {
  readonly marked: boolean;
  readonly linked: boolean;
}

/**
 * Classify one script's run from its exit code, its reported check count and
 * what the load hook saw.
 *
 * 🔴 THE FOURTH STATE, AND WHY. Exit codes answer "did it fail?", never "did it
 * do anything?". Measured 2026-08-08: a file whose whole body is
 * `export default { "never runs": () => assert.equal(1, 2) }` imports fine,
 * exits 0, and printed `✓ … 1 passed` — a false assertion, never called,
 * reported as a pass. A consumer repo hit exactly that and now hand-copies a
 * warning into every new harness header, because the runner could not enforce
 * it: eight harnesses resting on a comment.
 *
 * So a run that ends clean having recorded ZERO checks is `"vacuous"` — its own
 * visible state, not folded into `passed`, the same way a skip is not.
 *
 * NOT A FAILURE, deliberately. Harnesses in the wild predate the counter, and a
 * tool that turned CI red on the release that taught it a new word would be
 * punishing people for upgrading. It is loud and it is not fatal.
 *
 * AND SILENCE IS NOT ZERO. `checks === undefined` means the script never
 * reported — it may not import `testbud` at all — so it stays a plain
 * `pass`, exactly as before. Only a script that loaded the library and used
 * none of it says zero. This is the `undefined`-vs-`[]` distinction
 * `assertNoWrite` already draws: "nobody looked" must not read as "nothing
 * happened".
 *
 * 🔴 DID IT LOAD? A non-zero exit from a script whose module was marked and
 * never linked is did-not-load: `"skip"` with the loader's exit code, which
 * keeps its coverage (`fail` RETRACTS it, see `runsFromResults`). A module that
 * never linked executed no assertion — the same "did not run" as a missing
 * `claude`, arriving through a different door. MEASURED, twice on 2026-08-20: a
 * container restore left an old `node_modules`, every harness in a consumer repo
 * died on `Named export 'recordCheck' not found`, and its ledger fell from 48
 * records to 34 and from 47 to 33 for surfaces nothing had touched. The run is
 * still red: `cli-main.ts` fails on any skip the author did not declare.
 *
 * This used to be decided by grepping the child's OUTPUT for loader phrases,
 * and that was wrong in the dangerous direction (#243): a harness that printed
 * a hook transcript containing "Cannot find module", then failed an assertion,
 * was read as did-not-load and kept its coverage. Output is no longer an input.
 * Anything without a marker (CommonJS, an entry the hook never saw) can never
 * claim did-not-load — it is a `fail`, the side that retracts rather than hides.
 * A syntax error in the script itself also never links, so it too is
 * did-not-load; that is the owner's call, not an accident.
 */
export function statusFor(
  code: number,
  checks: number | undefined,
  load?: LoadEvidence,
): ScriptStatus {
  if (code === SKIP_EXIT_CODE) return "skip";
  if (code !== 0) {
    // A reported count is written by an exit handler that exists only once the
    // module ran (`check-count.ts`), so it overrules a missing marker file.
    const neverLinked =
      load?.marked === true && !load.linked && checks === undefined;
    return neverLinked ? "skip" : "fail";
  }
  return checks === 0 ? "vacuous" : "pass";
}

/**
 * Did this script fail to LOAD — as opposed to declaring a skip (exit 77)?
 * The one predicate behind both the CLI's "never ran" failure and `--min`.
 *
 * Deliberately NOT a fifth `ScriptStatus`: coverage retraction reads the status
 * as a bare string (`coverage-artifact.ts`), so a new member would start
 * retracting silently with no type error.
 */
export function loadFailed(r: ScriptRunResult): boolean {
  return r.status === "skip" && r.code !== SKIP_EXIT_CODE;
}

/**
 * Filename extensions accepted for harness/eval scripts (JS and TS). The table
 * lives in `source-kinds.ts`; this re-export keeps the runner's name for it.
 */
export const SCRIPT_EXTS = RUNNABLE_EXTS;

/** The glob that discovers one tier's scripts, derived from the same table as everything else that names a test. */
export function scriptGlob(kind: TestTier): string {
  return testGlob(kind);
}

const TS_EXT = /\.(?:m|c)?ts$/;

// The capability probe lives in `src/ts-runner-caps.ts` so the SUGGESTER
// (`testFileExt`, harness-agnostic) can ask the same question this runner
// answers. It used to recommend `.ts` from a `tsconfig.json` alone, on a Node 20
// box with no `tsx` — a file `interpreterArgs` then refused to run. Re-exported
// here so every existing importer of `run-scripts.js` is unchanged.
export {
  detectNodeCaps,
  canRunTypeScript,
  type NodeCaps,
} from "../../ts-runner-caps.js";
import { detectNodeCaps } from "../../ts-runner-caps.js";
import type { NodeCaps } from "../../ts-runner-caps.js";
import { makeTmpDir } from "../../core/tmp-root.js";
import { withIgnored, type GlobIgnore } from "../../core/glob-ignore.js";

/**
 * The `node` argv (after the binary) to run a single script. Plain JS runs
 * directly; a TypeScript script picks `tsx` when available, else Node's native
 * type stripping. Throws a clear, actionable error when neither is available.
 * Pure — exported for testing.
 *
 * `entry` interposes a program that takes the script as its ARGUMENT instead of
 * running the script as the program. `testbud eval` passes one: an eval file
 * describes its eval rather than running it (see `src/eval-define.ts`), so
 * something has to import the description and execute what it declares. Harness
 * scripts pass nothing and are launched exactly as before.
 *
 * 🔴 The disjunction below is `canRunTypeScript` — keep them together. When they
 * drifted, the tool recommended a `.ts` file and then refused to run it.
 */
export function interpreterArgs(
  file: string,
  caps: NodeCaps,
  entry?: string,
): string[] {
  // The TS flags are chosen from FILE's extension even when `entry` runs — a
  // JavaScript entry importing a `.ts` eval still needs the loader installed.
  const tail = entry === undefined ? [file] : [entry, file];
  if (!TS_EXT.test(file)) return tail;
  if (caps.tsx) return ["--import", "tsx", ...tail];
  if (caps.stripTypes) return ["--experimental-strip-types", ...tail];
  throw new Error(
    `Cannot run TypeScript test script "${file}": install tsx ` +
      `(npm i -D tsx) or use Node >= 22.6, or author it as a .mjs file.`,
  );
}

/**
 * Expand the given path/glob patterns into concrete script files. A pattern
 * that is an existing file passes through unchanged; anything else is treated
 * as a glob. Falls back to `defaultGlob` when no patterns are given. Results
 * are deduped and sorted. `ignore` is the repo's `ExcludeSet.globIgnore`
 * (src/exclude.ts — the floor plus `.testbudrc.json#exclude`, correct from any
 * `cwd`; a plain list is relative to `cwd`), REQUIRED so a
 * vendored corpus's own `*.harness.mjs` cannot be discovered and run as ours
 * (#192). A path given explicitly in `patterns` is still run.
 */
export function discoverScripts(
  patterns: readonly string[],
  defaultGlob: string,
  cwd: string,
  ignore: GlobIgnore,
): string[] {
  const globs = patterns.length > 0 ? patterns : [defaultGlob];
  const found = new Set<string>();
  for (const p of globs) {
    // 🔴 `isFile`, not `existsSync`: a DIRECTORY exists too. `testbud test .`
    // therefore passed `.` through as a script, `spawn("node", ["."])` died with
    // Node's `ERR_UNSUPPORTED_DIR_IMPORT` stack, and the classifier downstream
    // read that stack as "did not load" — a crash reported as a skip, exit 0.
    // A directory now contributes no files, so the caller's own loud
    // nothing-matched path owns the message (see `cli-main.ts`).
    if (statSync(resolve(cwd, p), { throwIfNoEntry: false })?.isFile()) {
      found.add(p);
      continue;
    }
    // 🔴 `dot: true`, because the harness for a Claude Code harness lives in `.claude/`.
    // Without it, `testbud test` and `testbud eval` print "no files found" in a repository
    // that has them, and `Tested` then measures visibility rather than coverage — the author
    // reads "you have no tests" when the honest reading is "I looked in the wrong place".
    // Observed 2026-08-07 on a repo with two harnesses under `.claude/`, both invisible; it
    // stayed hidden because that repo's CI happened to pass explicit paths.
    //
    // This codebase already fixed the same defect elsewhere and missed it here:
    // `test-coverage.ts` and `cli.ts` both pass `dot: true` with comments saying why, and
    // `test-coverage.test.ts` records "glob without `dot:true` never found it and the surface
    // looked untested". Coverage learned it; the runner did not.
    // 🔴 `nodir: true` for the same reason as the `isFile` guard above, and the
    // guard alone was NOT enough — caught by its own test. A pattern that names
    // an existing directory (`sub`, `.`) skips the fast path and then comes back
    // out of the globber, because a directory matches a glob perfectly well.
    // Asked of the globber rather than filtered afterwards: it already knows.
    for (const m of globSync(p, {
      cwd,
      ignore: withIgnored([], ignore),
      dot: true,
      nodir: true,
      // `glob` defaults this to TRUE on macOS and Windows, which made
      // `a.hook.HARNESS.mjs` a test there and nothing on Linux. The kind of a
      // name is decided case-sensitively (`source-kinds.ts`); the glob agrees.
      nocase: false,
    })) {
      found.add(m);
    }
  }
  return [...found].sort();
}

/**
 * What a script left behind, or `undefined` if it left nothing (it never
 * imported `testbud`, or died before its exit handler). The parse itself
 * lives beside the writer in `check-count.ts` so the two cannot drift; anything
 * malformed is treated as no report — a corrupt scratch file must not invent a
 * verdict.
 */
function readCheckReport(path: string): CheckReport | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return parseCheckReport(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * What the load hook left behind for one child. A missing or malformed
 * `seenFile` means the hook never saw the script, so `marked` is false and the
 * run can never be read as did-not-load.
 */
function readLoadEvidence(seenFile: string, loadedFile: string): LoadEvidence {
  return { marked: readMarked(seenFile), linked: existsSync(loadedFile) };
}

function readMarked(seenFile: string): boolean {
  try {
    const seen = JSON.parse(readFileSync(seenFile, "utf8")) as {
      marked?: unknown;
    };
    return seen.marked === true;
  } catch {
    return false;
  }
}

/** Extra wiring for {@link runScripts}. */
export interface RunScriptsOptions {
  /**
   * How many scripts may run at once. Omitted → decided from `entry`: `test`
   * fans out across the cores, `eval` stays at 1. See {@link runScripts}.
   */
  readonly concurrency?: number;
  /**
   * A program to run INSTEAD of each script, with the script's path as its one
   * argument. `testbud eval` passes `dist/eval-entry.js`; `testbud test` passes
   * nothing. See {@link interpreterArgs}.
   */
  readonly entry?: string;
  /**
   * Where each child's buffered output goes. Default: stdout. `testbud test
   * --json` sends it to stderr so stdout carries the JSON document and nothing else.
   */
  readonly echo?: (output: string) => void;
}

/**
 * Run each script as `node <file>` (or `node <entry> <file>`, see
 * {@link RunScriptsOptions}), inheriting stdio so the script's own report
 * streams to the console. `env` is merged over `process.env` for every child
 * (e.g. `TESTBUD_TRIALS`). Returns the per-file exit codes + check counts.
 *
 * Each child is handed its OWN scratch path in `TESTBUD_CHECK_COUNT_ENV`, which
 * `testbud` writes its check count to on exit — the channel that makes
 * "ran nothing" distinguishable from "ran and passed" (see check-count.ts). It
 * has to be a file: stdio is inherited so the script's report streams live,
 * which leaves no stream to parse.
 *
 * The same channel carries WHICH SURFACES the script exercised, so the caller can
 * record them (`.testbud/coverage.json`) and coverage can answer "tested?" from
 * execution rather than from a matching file name.
 */
export async function runScripts(
  files: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = {},
  opts: RunScriptsOptions = {},
): Promise<ScriptRunResult[]> {
  const caps = detectNodeCaps(cwd);
  const echo =
    opts.echo ??
    ((output: string): void => {
      process.stdout.write(output);
    });
  // TODO(#745): countDir is not removed on SIGINT.
  const countDir = makeTmpDir("checks");

  // 🔴 THE DEFAULT IS DECIDED BY `entry`, NOT BY A FLAG, because the two commands
  // that share this runner have OPPOSITE right answers and the caller already
  // distinguishes them:
  //
  //   `test` passes no entry — every script is a `*.harness.*` file, which is free
  //   and deterministic BY CONSTRUCTION (the harness tier drives the agent CLI
  //   against a mock model with no API key, and anything that spends money lives
  //   behind `testbud/eval` with a `paid_` prefix). Nothing here can bill, so the
  //   only reason to serialize was that we always had.
  //
  //   `eval` passes an entry — every script spends real model quota. Running those
  //   N-at-a-time multiplies spend and collides with rate limits, so it stays at 1.
  //
  // Measured motivation: 48 harness files in one consumer repo took 1m48s in CI as
  // a strict queue, on a runner with cores sitting idle.
  const parallel = Math.max(
    1,
    opts.concurrency ?? (opts.entry ? 1 : Math.min(8, availableParallelism())),
  );

  // Output is BUFFERED per child and printed when that child exits, rather than
  // inherited. This is the real cost of concurrency and the reason it was not
  // free: with `stdio: "inherit"` two children write to the same terminal at once
  // and 48 reports shred into each other. Buffering keeps each report whole and
  // attributable; what it gives up is live streaming, which only matters when one
  // script is slow AND alone — i.e. exactly the `eval` case, where parallel is 1
  // and the buffer is flushed as soon as the single child ends anyway.
  const runOne = (file: string, i: number): Promise<ScriptRunResult> =>
    new Promise((resolveRun) => {
      let argv: string[];
      try {
        argv = interpreterArgs(file, caps, opts.entry);
      } catch (e) {
        console.error(`✗ ${file}: ${(e as Error).message}`);
        resolveRun({ file, code: 1, status: "fail" });
        return;
      }
      const countFile = join(countDir, `${String(i)}.count`);
      const seenFile = join(countDir, `${String(i)}.seen`);
      const loadedFile = join(countDir, `${String(i)}.loaded`);
      // Resolve a harness's bare `testbud` import from the CLI's OWN install, so
      // running the gate does not require installing the package into the
      // project — which, in a repo that already has a package.json, drags in the
      // entire dependency tree (measured at 840 packages against testbud' 42,
      // #184). Only rescues that specifier, and only after normal resolution
      // fails, so a locally installed copy still wins.
      const selfRoot = resolve(import.meta.dirname, "..", "..", "..");
      const hook = pathToFileURL(
        join(selfRoot, "dist", "harness-resolve-hooks.mjs"),
      ).href;
      // 🔴 OUR HOOK IS REGISTERED BEFORE `--import tsx`, and the order is
      // load-bearing. Hooks chain last-in-first-out, so this makes tsx the
      // OUTER hook: it transpiles the source we already marked, and its source
      // map describes that source. The other order was measured wrong: tsx
      // emits each module on ONE line with an inline map, a prefix added after
      // it shifts every generated column, and a stack frame on line 2 was
      // reported on line 3 (Node 20.20 and 22.22). The format we see from the
      // inner position is the same (`module` in a `type: module` scope,
      // `commonjs` otherwise — also measured).
      const probe = {
        entryURL: scriptURL(cwd, file),
        loadedFile,
        seenFile,
      };
      const child = spawn(
        "node",
        ["--import", hookImport(hook, probe), ...argv],
        {
          cwd,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...process.env,
            ...env,
            TESTBUD_SELF_ROOT: selfRoot,
            [CHECK_COUNT_ENV]: countFile,
          },
        },
      );
      const chunks: Buffer[] = [];
      child.stdout.on("data", (c: Buffer) => chunks.push(c));
      child.stderr.on("data", (c: Buffer) => chunks.push(c));
      const finish = (code: number): void => {
        const output = Buffer.concat(chunks).toString("utf8");
        echo(output);
        const report = readCheckReport(countFile);
        resolveRun({
          file,
          code,
          status: statusFor(
            code,
            report?.checks,
            readLoadEvidence(seenFile, loadedFile),
          ),
          checks: report?.checks,
          ...(report ? { surfaces: report.surfaces } : {}),
          ...ungatedField(report?.ungated),
        });
      };
      // `error` fires when the process could not be spawned at all; without this
      // the promise would never settle and the whole run would hang silently —
      // which is worse than any failure it could report.
      child.on("error", (e) => {
        chunks.push(Buffer.from(`✗ ${file}: ${e.message}\n`));
        finish(1);
      });
      child.on("close", (code) => {
        finish(code ?? 1);
      });
    });

  try {
    // Results are stored BY INDEX so the reported order is the discovery order,
    // whatever order the children happen to finish in. A run whose output reorders
    // itself between invocations reads as flaky even when every result is stable.
    const results: ScriptRunResult[] = new Array<ScriptRunResult>(files.length);
    let next = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const i = next++;
        if (i >= files.length) return;
        results[i] = await runOne(files[i], i);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(parallel, files.length) }, () => {
        return worker();
      }),
    );
    return results;
  } finally {
    rmSync(countDir, { recursive: true, force: true });
  }
}

/**
 * Whether any script FAILED. Neither a skip nor a vacuous run counts: the first
 * declined to run, the second ran and verified nothing, and neither is evidence
 * that anything is broken. Both are visible in the summary instead.
 */
export function anyFailed(results: readonly ScriptRunResult[]): boolean {
  return results.some((r) => r.status === "fail");
}

/**
 * What a `test`/`eval` invocation should do about actually RUNNING the discovered
 * scripts:
 * - `run`     — proceed.
 * - `confirm` — interactive human, no explicit intent: ask before firing `count`.
 * - `refuse`  — headless, no explicit intent: don't silently fire the whole tree.
 */
export type RunScriptsDecision =
  | { readonly kind: "run" }
  | { readonly kind: "confirm"; readonly count: number }
  | { readonly kind: "refuse"; readonly count: number };

export interface RunScriptsEnv {
  /** `test` is free/deterministic → always runs. `eval` spends model quota. */
  readonly kind: "test" | "eval";
  /** The user named explicit target files/globs (positional args) — clear intent. */
  readonly explicitTargets: boolean;
  /** How many script files the discovery matched. */
  readonly matchedCount: number;
  /** A human at a terminal who can answer + wait. */
  readonly isTTY: boolean;
  /** `--all` — opt in to running the whole discovered set without a prompt. */
  readonly all: boolean;
  /** `--yes` / `--no-interactive` — agent/CI mode: never prompt. */
  readonly yes: boolean;
  /**
   * `--check` — VERIFY committed eval locks rather than measure. `decideLock`
   * in check mode returns only `replay` (the recorded report, no model call) or
   * `stale` (a failure), NEVER `run` — so this path cannot spend quota, and the
   * quota consent below must not stand in its way.
   *
   * Measured 2026-09-09: the CI `eval-check` step had never once executed. With
   * no lock committed anywhere, `eval --check` short-circuited on
   * `anyLocksCommitted` and returned "skip"; the first repo to commit a lock got
   * past that early return, reached this gate, and was refused exit 2. A gate
   * that is green because it never runs is the failure this repo keeps naming.
   */
  readonly lockCheck: boolean;
}

/**
 * Consent gate for a bare (no-target) `testbud eval`. `eval` runs the REAL model
 * on your subscription, and a no-target run discovers every `*.eval.*` over the
 * whole tree — so a repo with many evals fires them all and spends quota. Mirrors
 * `audit`'s read-vs-run consent (`decideExecute`): a paid, side-effecting verb
 * never fans out over an unbounded glob without either an explicit target, an
 * `--all` opt-in, or an interactive yes. `test` is free + deterministic, so it
 * always runs. Total + pure, first match wins; the IO (prompt/refuse) lives in the
 * CLI.
 */
export function decideRunScripts(o: RunScriptsEnv): RunScriptsDecision {
  if (o.kind === "test") return { kind: "run" };
  if (o.explicitTargets) return { kind: "run" };
  if (o.all || o.yes) return { kind: "run" };
  // Verifying a lock is not spending quota — see `lockCheck`.
  if (o.lockCheck) return { kind: "run" };
  // A bounded no-target run (0 = no-op, 1 = a single obviously-intended eval) is
  // not the footgun; the footgun is fanning out over the whole tree.
  if (o.matchedCount <= 1) return { kind: "run" };
  if (!o.isTTY) return { kind: "refuse", count: o.matchedCount };
  return { kind: "confirm", count: o.matchedCount };
}

const MARK: Record<ScriptStatus, string> = {
  pass: "✓",
  skip: "⊘",
  fail: "✗",
  vacuous: "∅",
};

/**
 * What a file counts as in the summary: its status, except that a clean run of
 * an eval with no `assert` is `ungated` — measured, and nothing could fail it.
 */
type SummaryKind = ScriptStatus | "ungated";

const summaryKind = (r: ScriptRunResult): SummaryKind =>
  r.status === "pass" && r.ungated === true ? "ungated" : r.status;

/** One file's line: its mark, its name, and why when it did not pass. */
const LINE: Readonly<Record<SummaryKind, (r: ScriptRunResult) => string>> = {
  pass: (r) => `  ${MARK.pass} ${r.file}`,
  ungated: (r) => `  ◦ ${r.file} — measured, not gated (no \`assert\`)`,
  skip: (r) => `  ${MARK.skip} ${r.file} — SKIPPED`,
  fail: (r) => `  ${MARK.fail} ${r.file} (exit ${String(r.code)})`,
  vacuous: (r) =>
    `  ${MARK.vacuous} ${r.file} — 0 CHECKS (it ran clean and verified nothing)`,
};

/** The tally, in print order; `passed` is always shown, the rest when non-zero. */
const TALLY: readonly (readonly [SummaryKind, string])[] = [
  ["pass", "passed"],
  ["ungated", "measured but not gated"],
  ["skip", "skipped"],
  ["vacuous", "with 0 checks"],
  ["fail", "failed"],
];

// Name the remedy where it's read, once. For ∅ the usual cause is a file that
// DEFINES tests and never calls them, and the usual second cause is a harness
// asserting some other way, which the runner cannot see.
const NOTE: Readonly<Partial<Record<SummaryKind, string>>> = {
  ungated:
    `  ◦ = the eval declares no \`assert\`, so no rate can fail it. Gate it, e.g. ` +
    `\`assert: (report) => assertRates(report, { min: 0.8 })\` from testbud/eval.`,
  vacuous:
    `  ∅ = the file loaded testbud and used none of it. Either nothing ran ` +
    `(an exported test object nobody calls), or it asserts another way — in which ` +
    `case call recordCheck() from testbud so those count.`,
};

/** One line per file + an explicit pass/ungated/skip/vacuous/fail tally. Skips,
 * ungated evals and vacuous runs are SHOWN, never folded into "passed" — a
 * `⊘ SKIPPED` is loud, not a silent green, and so is a file that verified
 * nothing or an eval that gated nothing. */
export function formatScriptSummary(
  results: readonly ScriptRunResult[],
): string {
  const count = (k: SummaryKind): number =>
    results.filter((r) => summaryKind(r) === k).length;
  const shown = TALLY.filter(([k]) => k === "pass" || count(k) > 0);
  const tally = shown.map(([k, word]) => `${String(count(k))} ${word}`);
  const notes = shown.flatMap(([k]) => {
    const note = NOTE[k];
    return note === undefined ? [] : [note];
  });
  return [
    ...results.map((r) => LINE[summaryKind(r)](r)),
    `\n${tally.join(", ")}.`,
    ...notes,
  ].join("\n");
}

/**
 * One file's outcome in `testbud test --json`. Five values where the runner has
 * four statuses: a declared skip (exit 77) and a script that never LOADED share
 * the `"skip"` status (neither retracts coverage), but only the first keeps the
 * run green, so a machine reader gets them as separate facts instead of
 * re-deriving the exit-code rule.
 */
export type ScriptOutcome = "pass" | "fail" | "vacuous" | "skip" | "not-loaded";

/** The `testbud test --json` document. `schemaVersion` bumps on any breaking change. */
export interface ScriptRunJson {
  readonly schemaVersion: 1;
  readonly kind: "test";
  readonly summary: Readonly<Record<ScriptOutcome, number>>;
  readonly files: readonly {
    readonly file: string;
    readonly outcome: ScriptOutcome;
    readonly exitCode: number;
    /** `null` when the script reported no count (it may not import testbud); `0` is a claim. */
    readonly checks: number | null;
  }[];
}

function outcomeOf(r: ScriptRunResult): ScriptOutcome {
  return loadFailed(r) ? "not-loaded" : r.status;
}

/** Build the `--json` document from the run's results: pure, the CLI only prints it. */
export function scriptRunJson(
  results: readonly ScriptRunResult[],
): ScriptRunJson {
  const files = results.map((r) => ({
    file: r.file,
    outcome: outcomeOf(r),
    exitCode: r.code,
    checks: r.checks ?? null,
  }));
  const count = (o: ScriptOutcome): number =>
    files.filter((f) => f.outcome === o).length;
  return {
    schemaVersion: 1,
    kind: "test",
    summary: {
      pass: count("pass"),
      fail: count("fail"),
      vacuous: count("vacuous"),
      skip: count("skip"),
      "not-loaded": count("not-loaded"),
    },
    files,
  };
}

/**
 * A `--import` argument that registers the harness hooks without a temp file:
 * a data: URL calling `module.register`. Inline because writing a shim into the
 * user's tree to run their tests would be a side effect the runner has no
 * business having. The per-child probe rides in `data`, not the environment,
 * so a process the script spawns does not inherit it.
 */
function hookImport(hookHref: string, probe: object): string {
  const src = `import {register} from "node:module";register(${JSON.stringify(hookHref)},{data:${JSON.stringify(probe)}});`;
  return `data:text/javascript,${encodeURIComponent(src)}`;
}

/**
 * The URL Node will load the SCRIPT under — for `eval` too, where the process
 * entry is `eval-entry.js` and the script is what it imports. ESM resolution
 * realpaths file URLs, so a symlinked path must be realpathed here or the hook
 * would never recognise it (which is safe — no marker, no did-not-load claim —
 * but blind).
 */
function scriptURL(cwd: string, file: string): string {
  const abs = resolve(cwd, file);
  try {
    return pathToFileURL(realpathSync(abs)).href;
  } catch {
    return pathToFileURL(abs).href;
  }
}
