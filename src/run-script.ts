/**
 * vigiles — **`runScript`**: run a program and report what it did.
 *
 * This is the PRIMITIVE under the hook unit tier. A program is spawned through a
 * shell, optionally fed stdin, optionally confined under bubblewrap, and what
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
 * See `src/run-hook.ts` for the hook layer, and `docs/sandboxing.md` for what
 * confinement isolates versus records.
 */
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";

import {
  decideSandbox,
  type SandboxMode,
  type EgressAttempt,
} from "./sandbox.js";
import { recordCheck } from "./check-count.js";
import { probeCommand } from "./coverage-probe.js";
import type { ConfineNetwork, Confiner } from "./core/confine.js";
import { once } from "./core/once.js";
import { makeTmpDir } from "./core/tmp-root.js";
import { startEgressProxySync } from "./host/egress-proxy.io.js";
import { hostSrtDeps, srtConfiner } from "./host/srt-confiner.io.js";
import { SRT_PACKAGE, srtAvailability } from "./host/srt.io.js";

export type { EgressAttempt };

/** @public */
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
   * Provenance of the hook command. `true` (default) means YOU authored it — the
   * usual case at this tier, a command written inline in the test — so it runs
   * directly. `false` marks it foreign (a vendored third-party hook script),
   * which makes confinement the DEFAULT: with no explicit `sandbox`, an untrusted
   * hook behaves as `sandbox: "auto"` — confined under bubblewrap, or refused if
   * none is available — so foreign code is never run unconfined by accident. This
   * mirrors the harness tier, where trust follows `plugin`/`pluginDir`
   * provenance (`specTrusted` in `src/sandbox.ts`); the unit tier takes a raw
   * command string with no provenance signal, so you declare it here.
   *
   * Why this is opt-in (untrusted) and not always-on: the sandbox isn't always
   * available (Linux + working userns only — forcing it would *refuse* a hook you
   * wrote on macOS/hardened CI), it's deliberately hostile (no egress,
   * `--clearenv`, empty HOME, read-only fs — a false failure for trusted code that
   * needs the network or an env var), trust follows provenance (you already
   * vouched for inline code), and direct exec is ms vs. the confined path's
   * setup+spawn. See `docs/sandboxing.md` ("Why confinement is opt-in"). Use
   * `sandbox: "strict"` to force confinement even on trusted code.
   */
  readonly trusted?: boolean;
  /**
   * Confine the hook under bubblewrap (Linux). When unset, the mode follows
   * {@link RunHookOptions.trusted}: a trusted hook runs directly (`false`), an
   * untrusted one is confined-or-refused (`"auto"`). Set it explicitly to
   * override: `"auto"`/`"strict"` force confinement (a no-egress namespace with a
   * cleared environment — your `opts.env` is added back — or a **refusal** if no
   * bwrap is available), and `false` is the opt-out that runs even untrusted code
   * unconfined. macOS/Windows have no bwrap, so `"auto"`/`"strict"` throw there —
   * see `src/sandbox.ts`.
   */
  readonly sandbox?: SandboxMode;
  /**
   * Record the hook's network egress. Implies confinement (the recorder lives in
   * the sandbox netns, so this forces a sandboxed run and refuses if no sandbox is
   * available). A recording proxy on loopback captures every `host:port` a
   * proxy-honoring tool (npm/pip/curl/fetch) tries to reach — surfaced as
   * {@link HookRunResult.egress} — while the netns still **blocks** it (nothing
   * actually leaves). Use it to test what a hook/skill phones home to, or which
   * registry an install would hit. Raw-socket egress is blocked but not recorded
   * (it never reaches the proxy) — the block is the boundary, the record is
   * best-effort observability over it.
   */
  readonly recordEgress?: boolean;
  /**
   * Allowlisted egress: let the hook actually reach the network, but ONLY the
   * listed hosts, with the boundary at the **packet layer** (an `nft` allowlist
   * inside the sandbox netns, fed by `slirp4netns`) — so a raw socket to an
   * off-list host is dropped too, which a `recordEgress`/`HTTP_PROXY` allowlist
   * cannot guarantee. Use it to test a hook/skill whose setup needs a real
   * `npm install` from a registry you expect, and nothing else. Implies
   * confinement (it needs the netns), and **refuses** if bubblewrap + slirp4netns
   * + nft aren't available. The hosts are resolved to IPs at launch; results land
   * in {@link HookRunResult.egress} (the allowlisted hosts that were reached, with
   * `allowed: true`) and {@link HookRunResult.egressDropped} (how much off-list
   * traffic was blocked). See `docs/sandboxing.md`.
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
   * the allowlisted hosts actually reached, with packet counts. Empty otherwise.
   */
  readonly egress: readonly EgressAttempt[];
  /**
   * Allowlisted-egress mode only: aggregate off-allowlist traffic the packet
   * wall dropped. Undefined when {@link RunScriptOptions.egress} was unset.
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
}

/** The raw fields of a spawn that the result assembler needs. */
export interface ScriptSpawnResult {
  readonly status: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  /** Egress attempts captured by the in-sandbox recorder (recordEgress only). */
  readonly egress?: readonly EgressAttempt[];
  /** Off-allowlist traffic the packet-layer wall dropped (egress mode only). */
  readonly egressDropped?: { readonly packets: number; readonly bytes: number };
  /** Files written to the work dir — present only on a CONFINED run. */
  readonly filesWritten?: readonly string[];
}

/** Spawn a program (command + stdin) — the injectable seam over the real spawn. */
export type ScriptSpawner = (
  command: string,
  stdin: string,
  opts: RunScriptOptions,
) => ScriptSpawnResult;

/** The spawn seams `runScriptWith` needs, so its routing is testable. */
export interface RunScriptDeps {
  /** Run the command directly (unconfined). */
  readonly direct: ScriptSpawner;
  /**
   * The sandbox. A function, so its probe (it launches the sandbox once) runs
   * only when a run actually needs confinement, never at import.
   */
  readonly confiner: () => Confiner;
}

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
 * The run orchestration with injectable spawn seams: pick direct vs. confined
 * via the safe-by-default policy (`decideSandbox`), then assemble the result.
 * Exported so all three branches (direct / sandbox / refuse) are unit-tested
 * with fake spawners — no real bwrap.
 */
export function runScriptWith(
  command: string,
  stdin: string,
  opts: RunScriptOptions,
  deps: RunScriptDeps,
): ScriptRunResult {
  // Tell the CLI runner this script exercised the harness, so a `*.harness.*`
  // file that runs NOTHING can be told apart from one that ran and passed. Here,
  // at the primitive, so `runHook` and a bare `runScript` both count. See
  // check-count.ts.
  recordCheck();
  // The route is DECIDED elsewhere (`routeScriptRun`) and only dispatched here,
  // so this function holds no confinement policy a second reader could fall
  // behind — see the type's header for the sweep that fell behind it.
  const route = routeScriptRun(opts, deps.confiner);
  if (route.kind === "refuse") throw new Error(route.reason);
  const res =
    route.kind === "direct"
      ? deps.direct(command, stdin, opts)
      : confinedSpawn(deps.confiner(), route.network, { command, stdin, opts });
  // …and WHICH surface it exercised, read off the command line that WAS
  // executed (plus `opts.env`, because the documented idiom passes the hook path
  // through one). Attribution by execution, not by file name — see
  // coverage-probe.ts. Derived here at the primitive so `runHook` and a bare
  // `runScript` both attribute without either knowing about coverage.
  //
  // 🔴 AFTER THE SPAWN, NOT BEFORE, AND THE ORDER IS THE WHOLE CLAIM. The route
  // above can be `refuse` and THROW before any spawner is reached: the allowlist
  // sandbox is missing, or confinement was required and bwrap is absent. A
  // harness that asserts exactly
  // that refusal — `assert.throws(() => runHook(untrusted…))`, a legitimate and
  // documented test — caught the error, exited 0 with checks recorded, and the
  // runner wrote an execution-tier coverage record for a hook that never ran.
  // Same substitution as a `fail`/`vacuous` run writing a record, reached one
  // layer down: the intent to run taken for the run.
  //
  // ⚠️ LAUNCHED, NOT SUCCEEDED — do not tighten this to a zero exit. A hook that
  // runs and exits 1 (or 2, a block) HAS executed, and that is most of what the
  // hook tier exists to test. The spawner returning at all is *nearly* the fact
  // being recorded; the one thing it does not tell you is whether the shell got
  // as far as the program — see `shellNeverLaunched`.
  if (!shellNeverLaunched(res.status)) probeCommand(command, opts.env);
  return {
    exitCode: res.status ?? (res.signal ? 1 : 0),
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
    egress: res.egress ?? [],
    egressDropped: res.egressDropped,
    // NOT `?? []` — an unconfined spawn records nothing, and flattening that to
    // an empty list would let a write assertion pass having looked at nothing.
    filesWritten: res.filesWritten,
  };
}

/**
 * Which way to start a script this run gets — or the refusal.
 *
 * 🔴 THE ONE PLACE THAT DECIDES, because a SECOND place that decided the same
 * thing got it wrong. `experimental_runPluginGuards` must know whether a run
 * will be confined BEFORE it runs anything: a confined run starts with a
 * cleared environment, so it pre-flights differently. It once answered with
 * its own copy of the mode expression, and the copy did not know that
 * `recordEgress` confines. Returning the ROUTE, not a boolean, is what makes
 * that unrepeatable: the runner dispatches on it and the pre-flight asks the
 * same function. A refusal counts as non-direct: the run it declined to make
 * unconfined is the confined one.
 *
 * Every confined run is the same backend; what differs is its network, so
 * the route carries the network, not a backend name.
 */
export type ScriptRunRoute =
  | { readonly kind: "direct" }
  | { readonly kind: "confined"; readonly network: ConfineNetwork }
  | { readonly kind: "refuse"; readonly reason: string };

/** Whether the sandbox can run here: all the router needs to know of it. */
export type ConfinerAvailability =
  | { readonly kind: "usable" }
  | { readonly kind: "unusable"; readonly reason: string };

/** What a confined run may reach, from the options. */
function networkFor(
  opts: Pick<RunScriptOptions, "egress" | "recordEgress">,
): ConfineNetwork {
  if (opts.egress) return { kind: "allow", hosts: [...opts.egress.allow] };
  return opts.recordEgress ? { kind: "record" } : { kind: "none" };
}

/**
 * The sandbox mode the options ask for. An allowlist cannot run unconfined,
 * so it always confines; `recordEgress` needs the proxy, so it confines unless
 * the caller opts out; an untrusted command confines by default.
 */
function modeFor(
  opts: Pick<
    RunScriptOptions,
    "egress" | "sandbox" | "trusted" | "recordEgress"
  >,
): SandboxMode {
  if (opts.egress) return "strict";
  return (
    opts.sandbox ??
    (opts.trusted === false || opts.recordEgress ? "auto" : false)
  );
}

/**
 * Whether a run with these options leaves the host: confined, or refused
 * because it would have to be. Never asks the sandbox, so it costs nothing.
 */
export function willConfine(
  opts: Pick<
    RunScriptOptions,
    "egress" | "sandbox" | "trusted" | "recordEgress"
  >,
): boolean {
  return modeFor(opts) !== false;
}

/**
 * What a run with these options will do. `confiner` is asked only when the
 * run would confine, so a trusted run never pays the sandbox's probe.
 */
export function routeScriptRun(
  opts: Pick<
    RunScriptOptions,
    "egress" | "sandbox" | "trusted" | "recordEgress"
  >,
  confiner: () =>
    | Pick<Confiner, "kind">
    | Extract<Confiner, { kind: "unusable" }>,
): ScriptRunRoute {
  const mode = modeFor(opts);
  // The trust fed to decideSandbox stays `false` at this tier: a raw command
  // has no provenance, so an explicit "auto"/"strict" is a request to confine.
  if (mode === false) return { kind: "direct" };
  const c = confiner();
  const decision = decideSandbox({
    trusted: false,
    mode,
    available: c.kind === "usable",
  });
  switch (decision.action) {
    case "direct":
      return { kind: "direct" };
    case "sandbox":
      return { kind: "confined", network: networkFor(opts) };
    case "throw":
      return { kind: "refuse", reason: refusal(c) };
  }
}

/** Why there is no sandbox, and the two ways forward. */
function refusal(
  c: Pick<Confiner, "kind"> | { readonly reason: string },
): string {
  const why = "reason" in c ? c.reason : "it is unavailable";
  return (
    "refusing to execute untrusted code without a sandbox: vigiles confines " +
    `with ${SRT_PACKAGE}, and ${why}. Install what it names, or pass ` +
    "sandbox: false to run unconfined if you trust this code"
  );
}

function directSpawn(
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
  });
  return {
    status: res.status,
    signal: res.signal,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

/** One confined run's command, input and options. */
interface ConfinedRun {
  readonly command: string;
  readonly stdin: string;
  readonly opts: RunScriptOptions;
}

/**
 * Run a command in the sandbox. A failure of the sandbox itself (the command
 * never ran) throws: it is not the command's result, and must not be scored as
 * a hook exiting 1 or recorded as coverage.
 */
function confinedSpawn(
  confiner: Confiner,
  network: ConfineNetwork,
  run: ConfinedRun,
): ScriptSpawnResult {
  // The router returns "confined" only for a usable sandbox.
  if (confiner.kind === "unusable") throw new Error(confiner.reason);
  const scratch =
    run.opts.cwd === undefined ? makeTmpDir("hook-work") : undefined;
  try {
    const r = confiner.runSync({
      command: run.command,
      stdin: run.stdin,
      cwd: run.opts.cwd ?? scratch ?? "",
      env: run.opts.env ?? {},
      network,
      timeoutMs: run.opts.timeoutMs ?? 10000,
    });
    if (!r.launched)
      throw new Error(
        `the sandbox failed before the command ran: ${r.stderr.trim()}`,
      );
    return {
      status: r.status,
      signal: r.signal,
      stdout: r.stdout,
      stderr: r.stderr,
      filesWritten: r.filesWritten,
      egress: r.egress,
      egressDropped:
        network.kind === "allow" ? refusedCount(r.egress) : undefined,
    };
  } finally {
    if (scratch !== undefined)
      rmSync(scratch, { recursive: true, force: true });
  }
}

/** Allowlist mode: how many requests the proxy refused. */
function refusedCount(egress: readonly EgressAttempt[]): {
  readonly packets: number;
  readonly bytes: number;
} {
  return {
    packets: egress.filter((e) => e.allowed === false).length,
    bytes: 0,
  };
}

/* v8 ignore start -- the real machine: its probe launches the sandbox */
function realConfiner(): Confiner {
  const a = srtAvailability();
  if (a.kind === "unusable") return a;
  return srtConfiner({
    cli: a.cli,
    ...hostSrtDeps(),
    // TODO(#908): deny each harness adapter's own credential files.
    harnessSecrets: [],
    startProxy: startEgressProxySync,
  });
}
/* v8 ignore stop */

export const REAL_DEPS: RunScriptDeps = {
  direct: directSpawn,
  confiner: realConfiner,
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
 * Running something you didn't write? Pass `trusted: false` (or `sandbox:
 * "auto"`) to confine it — which is also what records `filesWritten`.
 *
 * @public
 */
export function runScript(
  command: string,
  opts: RunScriptOptions = {},
): ScriptRunResult {
  return runScriptWith(command, opts.stdin ?? "", opts, REAL_DEPS);
}
