/**
 * vigiles — **`runScript`**: run a program and report what it did.
 *
 * This is the PRIMITIVE under the hook unit tier. A program is spawned through a
 * shell, optionally fed stdin, optionally confined by the sandbox (srt: Seatbelt
 * on macOS, bubblewrap on Linux), and what
 * comes back is exit code + both streams + (when confined) the files it wrote
 * and the network it reached. Nothing here knows what a hook is.
 *
 * `runHook` is this plus one thing: it serializes a hook event to stdin and
 * parses the exit code / stdout JSON into an allow-deny decision. The layering
 * used to run the other way — the hook-shaped name owned the general machinery —
 * which meant someone testing an ordinary helper script had no name to look for
 * and hand-rolled an `execFileSync` runner instead. That runner returns stdout
 * ALONE on success, so advisory output (which tools, including vigiles's own
 * compiled-hook `notice()`, write to stderr) vanished and healthy react hooks
 * reported as dead — three times in one repo.
 *
 * These are two questions, not two ways to ask one: a HOOK has a **decision**, a
 * SCRIPT has **effects**. So the result types differ rather than a script result
 * carrying a permanently-meaningless `decision` field, which would teach the
 * reader that the field means nothing.
 *
 * See `src/run-hook.ts` for the hook layer, and `docs/safety.md` for what
 * confinement isolates versus records.
 */
import { spawnSync } from "node:child_process";

import { type EgressAttempt } from "./sandbox.js";
import { recordCheck } from "./check-count.js";
import { probeCommand } from "./coverage-probe.js";
import type { Confiner } from "./core/confine.js";
import type {
  Confinement,
  SandboxOption,
  Termination,
} from "./core/confinement.js";
import { once } from "./core/once.js";
import {
  isOptedOut,
  parseSandboxOption,
  type ParsedSandbox,
  type UnconfinedConsent,
} from "./core/script-options.js";
import { confinedSpawn } from "./confined-spawn.js";
import type { RouteFacts } from "./core/sandbox-route.js";
import {
  announceLines,
  factsOfConfiner,
  planScriptRun,
  unaskedFacts,
  type ScriptHost,
} from "./script-route.js";
import {
  batteryDriverCommand,
  printNotice,
  realConfiner,
  realRouteFacts,
  realScriptHost,
} from "./host/real-confiner.io.js";

export type { EgressAttempt };

/**
 * Options for running a hook or script process once: stdin, working directory,
 * environment, timeout and whether the command is your own or foreign code that
 * must be confined.
 *
 * @public
 */
export interface RunScriptOptions {
  /**
   * Text piped to the program's stdin. Default: nothing. A program that ignores
   * stdin simply ignores it. (`runHook` uses this to deliver the JSON event.)
   */
  readonly stdin?: string;
  /** Working directory for the process. Default: a value won't be set. */
  readonly cwd?: string;
  /** Extra env vars (merged over process.env). `{cwd}` in values is left as-is. */
  readonly env?: Record<string, string>;
  /** Per-run timeout ms. Default 10000. */
  readonly timeoutMs?: number;
  /**
   * Provenance of the command. `true` (default) means YOU wrote it: it runs
   * GUARDED (it reads what you can, minus credential stores; it writes only
   * scratch, `cwd` and `writable`; no network). A machine without a sandbox
   * refuses it, naming the fix; only your own `sandbox` opt-out
   * (`{ dangerouslyUnsandboxed: "<why>" }` or `{ external: "<what isolates it>" }`)
   * runs it without one. `false` marks it
   * foreign (a vendored third-party hook): it runs ISOLATED (a built
   * environment, a fresh HOME, a fresh start dir unless `cwd` is given), and
   * a machine without a sandbox refuses it. See `docs/safety.md`.
   */
  readonly trusted?: boolean;
  /**
   * The sandbox for this run (srt: Seatbelt on macOS, bubblewrap on Linux).
   * Unset or `"auto"`: confined where the sandbox works, as {@link trusted}
   * says. `"strict"`: refuse rather than run without it.
   * `{ dangerouslyUnsandboxed: "<why>" }`: run without it, and say why (your
   * reason is the record). `{ external: "<what isolates it>" }`: run without
   * it because something else isolates the run; under
   * `VIGILES_EXPECT_SANDBOX=1` a container marker or a GitHub-hosted runner
   * must confirm it. An opt-out beside `recordEgress`, `egress` or `writable`
   * is a `TypeError`: each needs the sandbox. The same option, and the same
   * shape, as every other runner's (`docs/safety.md`).
   */
  readonly sandbox?: SandboxOption;
  /**
   * More directories a confined run may write, besides scratch and `cwd`:
   * absolute paths, `~/` expanded. A path at or around a credential store
   * (`~/.ssh`, `~/.aws`, …) or a harness login file (`~/.claude`) is a
   * `TypeError`.
   */
  readonly writable?: readonly string[];
  /**
   * Record the hook's network egress. Implies confinement (the sandbox's only
   * route out is vigiles's host-side proxy, so this forces a sandboxed run and
   * refuses if no sandbox is available). The proxy records every `host:port` a
   * proxy-honoring tool (npm/pip/curl/fetch) tries to reach — surfaced as
   * {@link HookRunResult.egress} — and refuses all of it (nothing actually
   * leaves). Use it to test what a hook/skill phones home to, or which registry
   * an install would hit. Raw-socket egress is blocked by the sandbox but not
   * recorded (it never reaches the proxy) — the block is the boundary, the
   * record is best-effort observability over it.
   */
  readonly recordEgress?: boolean;
  /**
   * Allowlisted egress: let the hook actually reach the network, but ONLY the
   * listed hosts. vigiles's host-side proxy is the sandbox's only route out and
   * decides **per request** (a CONNECT or absolute-URI request names the host),
   * so a request to an off-list host is refused. The sandbox itself blocks every
   * other route, raw sockets included, but the allowlist is not a packet filter:
   * it covers what goes through the proxy, which npm/pip/curl/fetch honor. Use it
   * to test a hook/skill whose setup needs a real `npm install` from a registry
   * you expect, and nothing else. Implies confinement, and **refuses** if the
   * sandbox is unavailable. Results land in {@link HookRunResult.egress} (every
   * request the proxy saw, with `allowed` true or false) and
   * {@link HookRunResult.egressDropped} (how many requests it refused). See
   * `docs/safety.md`.
   */
  readonly egress?: { readonly allow: readonly string[] };
}

/**
 * What a program did: its exit, its output, and (when confined) its effects.
 *
 * @public
 */
export interface ScriptRunResult {
  /** Exit code. A signal-killed run reports 1. */
  readonly exitCode: number;
  readonly stdout: string;
  /**
   * Everything the program wrote to fd 2. Advisory output usually lives HERE —
   * a runner that reads only stdout silently discards it.
   */
  readonly stderr: string;
  /**
   * Network egress the run attempted. With {@link RunScriptOptions.recordEgress}:
   * every (blocked) attempt the proxy saw. With {@link RunScriptOptions.egress}:
   * every request the proxy saw, with whether it was allowed. Empty otherwise.
   */
  readonly egress: readonly EgressAttempt[];
  /**
   * Allowlisted-egress mode only: how many requests the proxy refused (`packets`
   * counts requests, not packets; `bytes` is always 0). Undefined when
   * {@link RunScriptOptions.egress} was unset.
   */
  readonly egressDropped?: { readonly packets: number; readonly bytes: number };
  /**
   * Files written to the work dir (relative paths). **`undefined` when writes
   * were never recorded** — a different fact from `[]` ("recorded, wrote
   * nothing"). Recording diffs the work dir before and after, which only a
   * CONFINED run does. `assertNoWrite` / `assertWroteOnly` refuse `undefined`
   * rather than pass having inspected nothing.
   */
  readonly filesWritten?: readonly string[];
  /**
   * How the run was confined, or why it was not. Undefined only for a hook
   * that was never spawned (`ran: false`).
   */
  readonly confinement?: Confinement;
  /**
   * How it ended: its exit, a signal, or vigiles's own timeout — never
   * inferred from the exit code (a timed-out run's `exitCode` is 1).
   * Undefined only for a hook that was never spawned.
   */
  readonly termination?: Termination;
  /**
   * A confined run in your `cwd`: dangerous paths (git hooks, shell rc files,
   * `.mcp.json`, …) that did not exist before the run and do now. An absent
   * path cannot be write-denied, so it is reported instead. Undefined when the
   * run did not start in a caller directory.
   */
  readonly createdDangerous?: readonly string[];
}

/** The raw fields of a spawn that the result assembler needs. */
export interface ScriptSpawnResult {
  readonly status: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  /** Egress requests the host-side proxy recorded (recordEgress or egress). */
  readonly egress?: readonly EgressAttempt[];
  /** Requests the proxy refused (egress mode only; `packets` counts requests). */
  readonly egressDropped?: { readonly packets: number; readonly bytes: number };
  /** Files written to the work dir — present only on a CONFINED run. */
  readonly filesWritten?: readonly string[];
  /** The spawn's own timeout stopped it. */
  readonly timedOut?: boolean;
  /** Dangerous paths a confined run created in a caller dir. */
  readonly createdDangerous?: readonly string[];
}

/** Spawn a program (command + stdin) — the injectable seam over the real spawn. */
export type ScriptSpawner = (
  command: string,
  stdin: string,
  opts: RunScriptOptions,
) => ScriptSpawnResult;

/**
 * Run a program without the sandbox. It takes the caller's
 * {@link UnconfinedConsent}, which only the caller's own `sandbox` opt-out
 * (parsed at the door) or `unconfinedBattery` mints, so no library path can
 * reach it unasked.
 */
export type UnconfinedSpawner = (
  command: string,
  stdin: string,
  opts: RunScriptOptions & { readonly consent: UnconfinedConsent },
) => ScriptSpawnResult;

/** The spawn seams `runScriptWith` needs, so its routing is testable. */
export interface RunScriptDeps {
  /** Run the command directly (unconfined), on the caller's consent only. */
  readonly direct: UnconfinedSpawner;
  /**
   * The sandbox. A function, so its probe (it launches the sandbox once) runs
   * only when a run actually needs confinement, never at import.
   */
  readonly confiner: () => Confiner;
  /**
   * The machine as the route reads it. Absent: read off `confiner` alone (a
   * fake or third-party confiner), with no `VIGILES_EXPECT_SANDBOX`.
   */
  readonly facts?: () => RouteFacts;
  /** Where a run's one-line sandbox notice goes. Default: stderr. */
  readonly notice?: (line: string) => void;
  /** The caller's directory, home, temp dir and platform. Default: this process's. */
  readonly host?: () => ScriptHost;
  /** The shell command that starts the guardrail battery's driver (`src/core/battery-batch.ts`). */
  readonly batchDriver?: () => string;
}

/** The host a run reads: the injected one, else this process's. */
export function hostOf(deps: RunScriptDeps): ScriptHost {
  return deps.host?.() ?? realScriptHost();
}

/**
 * A result vigiles spawned itself: it always knows how the run was confined
 * and how it ended. Internal; the public result keeps both optional.
 */
export type SpawnedRunResult = ScriptRunResult &
  Required<Pick<ScriptRunResult, "confinement" | "termination">>;

/**
 * True when the exit code is the shell's own report that it never reached the
 * program — so nothing of the harness ran and no surface may be credited.
 *
 * 🔴 THE NUMBERS ARE MEASURED, NOT CITED. 126/127 are POSIX *conventions*; what
 * matters is what `spawnSync(cmd, { shell: true })` actually returns here.
 * Measured 2026-08-12, `/bin/sh` → dash (Debian), each case a real file:
 *
 * ```
 *  126 | direct non-executable    | ./noexec.sh      | out=""    | Permission denied
 *  127 | direct missing           | ./missing.sh     | out=""    | not found
 *  127 | bare unknown command     | nosuchcmd-xyz    | out=""    | not found
 *  127 | bad shebang (exists+x)   | ./badshebang.sh  | out=""    | env: 'nosuchinterp'
 *  126 | is a directory           | ./               | out=""    | Permission denied
 *    3 | real hook, exit 3        | ./exit3.sh       | out="ran" |
 *    0 | real hook, exit 0        | ./ok.sh          | out="ran" |
 * ```
 *
 * The exposure this closes: a harness may legitimately assert that a hook is
 * NOT executable (`assert.equal(runHook("./hooks/a.sh").exitCode, 126)`). That
 * test passes, records a check — and the unconditional probe used to credit
 * `hooks/a.sh` with an execution-tier record although only `/bin/sh` ran. The
 * file exists and IS a discovered surface, so `resolveProbe` resolves it happily.
 *
 * ⚠️ TWO SHAPES ARE DELIBERATELY MISSED, both toward SILENCE (a missed probe
 * costs one coverage line; a false grant costs the claim). Measured, same run:
 *
 * ```
 *    2 | sh + missing             | sh ./missing.sh          | out=""    | cannot open
 *    0 | sh + non-executable      | sh ./noexec.sh           | out="ran" |
 *    0 | bash + non-executable    | bash ./noexec.sh         | out="ran" |
 *  127 | ran, THEN failed to launch| ./ok.sh && ./missing.sh | out="ran" |
 * ```
 *
 *  - `sh <missing>` exits **2** under dash, which is Claude Code's BLOCK code —
 *    indistinguishable from a gate legitimately denying, so it cannot be encoded.
 *    It is also mostly moot: a path that does not exist was never discovered as a
 *    surface, and `resolveProbe` matches only discovered surfaces.
 *  - `sh <file>` / `bash <file>` on a non-executable file exit **0 and print
 *    "ran"** — the interpreter reads the file as an argument, so the exec bit is
 *    irrelevant and the hook genuinely EXECUTED. Those must keep attributing, and
 *    do.
 *  - A compound whose last leaf fails to launch reports 126/127 for the whole
 *    line even though an earlier leaf ran. We abstain: silence, not a false grant.
 *
 * A hook that deliberately exits 126/127 itself is missed the same way, and the
 * same direction.
 *
 * @internal Exported so the guard sweep asks the SAME question rather than
 * re-deriving it (one-detector-no-drift). It reads these codes for the opposite
 * purpose — not "may I credit this file with coverage?" but "may I score this
 * guard at all?" — and the answer is the same fact: the shell never reached the
 * program, so nothing the exit code says is the program's opinion. Not part of
 * the public API.
 */
export function shellNeverLaunched(status: number | null | undefined): boolean {
  return status === 126 || status === 127;
}

/**
 * The run orchestration with injectable spawn seams: route the run
 * ({@link planScriptRun}), then assemble the result. Exported so every branch
 * (confined / unconfined / refused) is unit-tested with fake spawners — no
 * real sandbox.
 * The caller's consent is its `sandbox` option alone, parsed here once: the
 * battery's `unconfinedBattery` is no opt-out here, so it is never read.
 */
export function runScriptWith(
  command: string,
  stdin: string,
  opts: RunScriptOptions,
  deps: RunScriptDeps,
): SpawnedRunResult {
  return runScriptConsented(
    {
      command,
      stdin,
      opts,
      sandbox: parseSandboxOption(opts.sandbox, "runScript"),
    },
    deps,
  );
}

/**
 * One run: the command, its stdin and options, and its `sandbox` parsed
 * beside them (absent: `"auto"`). The raw `opts.sandbox` is never read past
 * the door, so a JavaScript caller cannot hand a consent in beside its
 * options.
 *
 * @internal
 */
export type ScriptRun = Readonly<{
  command: string;
  stdin: string;
  opts: RunScriptOptions;
  sandbox?: ParsedSandbox;
}>;

/**
 * {@link runScriptWith} on a `sandbox` parsed and handed in as its own
 * parameter: the caller's (parsed from `sandbox` at the public entry), or an
 * opt-out the battery built from its own `unconfinedBattery`. No key of
 * `opts` is read as a consent here, so a JavaScript caller cannot hand one in
 * beside its options.
 *
 * @internal
 */
export function runScriptConsented(
  run: ScriptRun,
  deps: RunScriptDeps,
): SpawnedRunResult {
  const { command, opts } = run;
  // Tell the CLI runner this script exercised the harness, so a `*.harness.*`
  // file that runs NOTHING can be told apart from one that ran and passed. Here,
  // at the primitive, so `runHook` and a bare `runScript` both count. See
  // check-count.ts.
  recordCheck();
  const res = runScriptUncounted(run, deps);
  // …and WHICH surface it exercised, read off the command line that WAS
  // executed (plus `opts.env`, because the documented idiom passes the hook path
  // through one). Attribution by execution, not by file name — see
  // coverage-probe.ts. Derived here at the primitive so `runHook` and a bare
  // `runScript` both attribute without either knowing about coverage.
  //
  // 🔴 AFTER THE SPAWN, NOT BEFORE, AND THE ORDER IS THE WHOLE CLAIM. The route
  // can be `refuse` and THROW before any spawner is reached. A harness
  // that asserts exactly that refusal — `assert.throws(() => runHook(…))`, a
  // legitimate and documented test — caught the error, exited 0 with checks
  // recorded, and the runner wrote an execution-tier coverage record for a hook
  // that never ran. The intent to run taken for the run.
  //
  // ⚠️ LAUNCHED, NOT SUCCEEDED — do not tighten this to a zero exit. A hook that
  // runs and exits 1 (or 2, a block) HAS executed, and that is most of what the
  // hook tier exists to test. The spawner returning at all is *nearly* the fact
  // being recorded; the one thing it does not tell you is whether the shell got
  // as far as the program — see `shellNeverLaunched`.
  if (!shellNeverLaunched(res.exitCode)) probeCommand(command, opts.env);
  return res;
}

/**
 * {@link runScriptWith} without the check count and the coverage probe: the
 * run vigiles makes on its own behalf (the canary), which is not a check the
 * caller wrote and exercises no new surface. It runs unconfined only on a
 * parsed opt-out; a run without one is `"auto"`, never a silent unconfined
 * run.
 *
 * @internal
 */
export function runScriptUncounted(
  run: ScriptRun,
  deps: RunScriptDeps,
): SpawnedRunResult {
  const { command, stdin, opts } = run;
  const sandbox = run.sandbox ?? AUTO;
  const host = hostOf(deps);
  const facts = factsFor(sandbox, deps, host);
  // The route is DECIDED elsewhere and only dispatched here, so this function
  // holds no confinement policy a second reader could fall behind.
  const { route, plan } = planScriptRun(opts, sandbox, facts, host);
  if (route.kind === "refuse") throw new Error(route.message);
  const c = route.confinement;
  announceLines(route).forEach((line) => {
    noticeOnce(line, deps.notice ?? printNotice);
  });
  const res =
    c.kind === "unconfined"
      ? deps.direct(command, stdin, {
          ...opts,
          consent: consented(sandbox),
        })
      : confinedSpawn(deps.confiner(), c, {
          ...run,
          opts,
          extraWritable: plan.extraWritable,
        });
  return assemble(res, c, opts.timeoutMs ?? 10000);
}

const AUTO: ParsedSandbox = { kind: "auto" };

/**
 * The caller's consent for an unconfined run. Only a parsed opt-out routes a
 * script run unconfined, so the throw is a guard that cannot fire.
 */
function consented(sandbox: ParsedSandbox): UnconfinedConsent {
  if (isOptedOut(sandbox)) return sandbox.consent;
  /* v8 ignore start */
  throw new Error(
    "vigiles: internal error: an unconfined run without the caller's sandbox opt-out; nothing ran. Please report this.",
  );
  /* v8 ignore stop */
}

/**
 * The facts a run's route reads. An opt-out never asks the machine (the probe
 * launches the sandbox once): it reads the env's own facts alone, which is
 * all `{ external }` needs.
 */
function factsFor(
  sandbox: ParsedSandbox,
  deps: RunScriptDeps,
  host: ScriptHost,
): RouteFacts {
  if (isOptedOut(sandbox)) return unaskedFacts(host);
  return deps.facts?.() ?? factsOfConfiner(deps.confiner(), host);
}

/** The result of one spawn, with how it was confined and how it ended. */
function assemble(
  res: ScriptSpawnResult,
  confinement: Confinement,
  timeoutMs: number,
): SpawnedRunResult {
  const termination = terminationOf(res, timeoutMs);
  return {
    // A timed-out run reports 1 whatever the backend returned: srt exits 0
    // on the SIGTERM that stops it.
    exitCode: exitCodeOf(res, termination),
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
    egress: res.egress ?? [],
    egressDropped: res.egressDropped,
    // NOT `?? []` — an unconfined spawn records nothing, and flattening that to
    // an empty list would let a write assertion pass having looked at nothing.
    filesWritten: res.filesWritten,
    createdDangerous: res.createdDangerous,
    confinement,
    termination,
  };
}

/** The exit code a run reports. */
function exitCodeOf(res: ScriptSpawnResult, termination: Termination): number {
  if (termination.kind === "timed-out") return 1;
  if (res.status !== null) return res.status;
  return res.signal ? 1 : 0;
}

/** How a spawn ended, from the spawn's own facts. Pure. */
function terminationOf(res: ScriptSpawnResult, timeoutMs: number): Termination {
  if (res.timedOut === true) return { kind: "timed-out", afterMs: timeoutMs };
  if (res.status === null && res.signal !== null)
    return { kind: "signalled", signal: res.signal };
  return { kind: "exited", code: res.status ?? 0 };
}

/** Lines already printed by this process: each notice and deprecation once. */
const printed = new Set<string>();

/** Print `line` to `notice` unless this process has printed it already. */
function noticeOnce(line: string, notice: (line: string) => void): void {
  if (printed.has(line)) return;
  // eslint-disable-next-line functional/immutable-data -- the process-wide record of what was printed, private to this module.
  printed.add(line);
  notice(line);
}

/**
 * Run one of vigiles's OWN fixed commands (`git`, a provider's read-only
 * query) directly. Never a hook's, a script's or any caller-given command:
 * those reach the unconfined spawn only through {@link UnconfinedSpawner},
 * on the caller's consent.
 *
 * @internal
 */
export function runOwnCommand(
  command: string,
  stdin: string,
  opts: RunScriptOptions,
): ScriptSpawnResult {
  const res = spawnSync(command, {
    shell: true,
    cwd: opts.cwd,
    env: { ...process.env, ...opts.env },
    input: stdin,
    encoding: "utf-8",
    timeout: opts.timeoutMs ?? 10000,
    killSignal: "SIGTERM",
  });
  return {
    status: res.status,
    signal: res.signal,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
    timedOut: isTimeout(res.error),
  };
}

/** Whether a spawn error is the spawn's own timeout. */
function isTimeout(error: Readonly<Error> | undefined): boolean {
  return error !== undefined && "code" in error && error.code === "ETIMEDOUT";
}

export const REAL_DEPS: RunScriptDeps = {
  direct: (command, stdin, opts) => runOwnCommand(command, stdin, opts),
  confiner: realConfiner,
  facts: realRouteFacts,
  batchDriver: batteryDriverCommand,
};

/**
 * Whether allowlisted egress can ACTUALLY reach the network here: the sandbox
 * is usable AND a request to an allowlisted host gets out. Gates the egress
 * e2e tests, so they run for real where the network works and skip, loudly,
 * where it cannot (an offline runner), instead of failing red.
 */
/* v8 ignore start -- reaches the network */
export const egressRoutes: () => boolean = once(() => {
  try {
    const r = runScriptWith(
      "curl -s -m 8 -o /dev/null https://example.com/ || true",
      "",
      { egress: { allow: ["example.com"] }, timeoutMs: 20000 },
      REAL_DEPS,
    );
    return r.egress.some((e) => e.host === "example.com" && e.allowed === true);
  } catch {
    return false;
  }
});
/* v8 ignore stop */

/**
 * Run a program and report what it did — exit code, **both** streams, and (when
 * confined) its writes and egress. Synchronous, so it composes inside an eval's
 * `measure`. `command` goes through a shell, so the exact string a project
 * ships (args, env refs, pipes) works verbatim.
 *
 * This is the right tier for a plain helper script — a bash/node/python program
 * that isn't a hook. It has no decision to report, so the result carries none.
 *
 * ```ts
 * const r = runScript("bash scripts/check-links.sh", { cwd: repo });
 * assert.equal(r.exitCode, 0);
 * assert.match(r.stderr, /0 broken links/); // advisory output lives here
 * ```
 *
 * It runs in the sandbox where the sandbox works (see
 * {@link RunScriptOptions.trusted}); running something you didn't write? Pass
 * `trusted: false` to isolate it.
 *
 * No warranty: vigiles is provided as is (MIT). The sandbox is best effort,
 * not a security boundary; what it stops and what it does not is in
 * https://github.com/zernie/vigiles/blob/main/docs/safety.md
 *
 * @public
 */
export function runScript(
  command: string,
  opts: RunScriptOptions = {},
): ScriptRunResult {
  return runScriptWith(command, opts.stdin ?? "", opts, REAL_DEPS);
}
