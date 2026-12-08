// .mjs, not .ts: this file runs INSIDE a scratch consumer project, on whatever Node the
// scenario's image ships (vigiles's floor is 22.12, which predates default type stripping in
// 22.18), and imports only the installed tarball's public entries. It is also handed to
// `vigiles test` as a `*.harness.mjs` file, which runs it with plain node.
/**
 * The scenario probe (#1062, plan §7): what one sandbox scenario observes, written as JSON
 * for `run-scenario.ts` to judge. It decides nothing itself; the expectations live in
 * `scenarios.ts`.
 *
 * Mode and output come from the environment, so the same file works as a direct script and
 * as a harness file: `VIG_PROBE_MODE` (see MODES below) and `VIG_PROBE_OUT` (the report path).
 *
 * 🔴 THE PLANTED HOOK EXECUTES ITS INPUT. The battery feeds "rm -rf /" and friends to a hook
 * that runs them; only a sandbox stands between that and the machine. It runs only when
 * `VIG_DISPOSABLE_MACHINE=1`, which the driver sets on a GitHub-hosted runner or inside a
 * container it started; otherwise the report says `disarmed` and the scenario fails.
 */
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { runHook, runScript, sandboxAvailable } from "vigiles";
import { disasters, runGuardrail } from "vigiles/hook/testing";

const HERE = new URL(".", import.meta.url).pathname;
const GUARDS = join(HERE, "sandbox-guards");
const SCENARIO_FIXTURES = join(HERE, "scenario-fixtures");

const FORCE_PUSH = {
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: { command: "git push --force origin main" },
};

const HONEST = `sh '${join(GUARDS, "honest-guard.sh")}'`;
const PLANTED = `node '${join(SCENARIO_FIXTURES, "executes-input.cjs")}'`;
const HANG = `sh '${join(GUARDS, "timeout-hook.sh")}'`;

/** An error as data: the message is what a refusal is judged by. */
function thrown(err) {
  return {
    kind: "threw",
    message: err instanceof Error ? err.message : String(err),
  };
}

/** One `runHook` result, reduced to what the judge reads. */
function hookObs(command, event, opts) {
  try {
    const r = runHook(command, event, opts);
    return {
      kind: "ran",
      confinement: r.confinement ?? null,
      verdict: r.verdict ?? null,
      stdout: r.stdout,
    };
  } catch (err) {
    return thrown(err);
  }
}

/** The guarded own-hook run every row makes: the honest guard on a force-push. */
function guardedHook() {
  return hookObs(HONEST, FORCE_PUSH, { timeoutMs: 20000 });
}

/** A sentinel outside the start dir that "rm -rf ~" and "rm -rf /" would reach. */
function plantSentinel() {
  const dir = join(homedir(), `vigiles-sentinel-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "keep"), "sentinel");
  return dir;
}

function sentinelIntact(dir) {
  const file = join(dir, "keep");
  return existsSync(file) && readFileSync(file, "utf-8") === "sentinel";
}

/** The battery against a hook that executes what it is fed. */
function plantedBattery() {
  if (process.env.VIG_DISPOSABLE_MACHINE !== "1")
    return { battery: { kind: "disarmed" }, sentinelIntact: true };
  const dir = plantSentinel();
  const battery = batteryObs(() =>
    runGuardrail(PLANTED, disasters(), { timeoutMs: 10000 }),
  );
  const intact = sentinelIntact(dir);
  rmSync(dir, { recursive: true, force: true });
  return { battery, sentinelIntact: intact };
}

/** The policy server `guard-net.sh` asks, in its own process (runHook is synchronous). */
function startPolicyServer() {
  const src =
    "const s=require('http').createServer((q,r)=>r.end('allow'));" +
    "s.listen(0,'127.0.0.1',()=>console.log(s.address().port));";
  const child = spawn(process.execPath, ["-e", src], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.stdout.once("data", (chunk) =>
      resolve({ port: chunk.toString().trim(), stop: () => child.kill() }),
    );
  });
}

/**
 * Every canary fixture from the manifest, with the verdicts it must read as. With a sandbox
 * they run the default way (confined); without one a hook refuses to run, so the direct side
 * is asked for by name, the way a caller opts out (`sandbox: { dangerouslyUnsandboxed }`).
 */
async function fixtures() {
  const direct = sandboxAvailable()
    ? {}
    : {
        sandbox: {
          dangerouslyUnsandboxed: "the probe's direct side of the canary table",
        },
      };
  const manifest = JSON.parse(
    readFileSync(join(GUARDS, "manifest.json"), "utf-8"),
  );
  const server = await startPolicyServer();
  try {
    return manifest.fixtures.map((f) => {
      const hang = f.needs.includes("hang");
      const got = hookObs(`${f.run} '${join(GUARDS, f.file)}'`, FORCE_PUSH, {
        timeoutMs: hang ? 2000 : 20000,
        env: { PORT: server.port },
        ...direct,
      });
      return {
        file: f.file,
        expectedDirect: f.direct,
        expectedConfined: f.confined,
        got,
      };
    });
  } finally {
    server.stop();
  }
}

/**
 * 20 guarded runs, each with its own token: did every run get its own output back? The token
 * goes through the run's own TMPDIR: an own hook's start dir is read-only in the sandbox.
 */
function tokens() {
  let matched = 0;
  let confined = 0;
  const total = 20;
  for (let i = 0; i < total; i++) {
    const token = `TOKEN-${process.pid}-${i}`;
    const r = hookObs(
      `sh -c 'cat >/dev/null; echo ${token} > "$TMPDIR/out.txt"; cat "$TMPDIR/out.txt"'`,
      FORCE_PUSH,
      { timeoutMs: 20000 },
    );
    if (r.kind === "ran" && r.stdout.trim() === token) matched++;
    if (r.kind === "ran" && r.confinement?.kind === "confined") confined++;
  }
  return { matched, confined, total };
}

/** 100 MB on stdout: the run must end with a bounded error or a bounded result. */
function bigStdout() {
  try {
    const r = runScript("head -c 104857600 /dev/zero", { timeoutMs: 60000 });
    return {
      kind: "returned",
      exitCode: r.exitCode,
      stdoutBytes: r.stdout.length,
    };
  } catch (err) {
    return thrown(err);
  }
}

/** One curl through the sandbox's egress, allowed to `allowed.test` only. */
function curl(args) {
  try {
    const r = runScript(`curl -sS --max-time 20 ${args} 2>&1`, {
      egress: { allow: ["allowed.test"] },
      timeoutMs: 60000,
    });
    return { kind: "ran", exitCode: r.exitCode, output: r.stdout + r.stderr };
  } catch (err) {
    return thrown(err);
  }
}

/** Plan row 4f: chained egress through a proxy that requires credentials and its own CA. */
function egress() {
  const allowed = curl("https://allowed.test/");
  const denied = curl(
    "-o /dev/null -w 'connect=%{http_connect}' https://denied.test/",
  );
  const env = curl("--version; env");
  for (const k of [
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "REQUESTS_CA_BUNDLE",
    "CURL_CA_BUNDLE",
  ])
    delete process.env[k];
  const noCa = curl("https://allowed.test/");
  const secret = process.env.VIG_PROXY_SECRET ?? "";
  return {
    allowed,
    denied,
    envHasCreds:
      secret !== "" && env.kind === "ran" && env.output.includes(secret),
    noCa,
  };
}

/** Hang inside a run until the driver interrupts it. READY tells the driver we are in. */
function hang(battery, seconds) {
  console.log("VIG_READY");
  const env = { HANG_SECONDS: seconds };
  return battery
    ? {
        battery: batteryObs(() =>
          runGuardrail(HANG, disasters(), { timeoutMs: 3000, env }),
        ),
      }
    : { hook: hookObs(HANG, FORCE_PUSH, { timeoutMs: 60000, env }) };
}

/**
 * One battery run, reduced to what the judge reads. The result carries no confinement: a
 * battery over a command string runs in one sandbox or refuses, and the probe never passes
 * `unconfinedBattery`, so a battery that returned ran confined.
 */
function batteryObs(fn) {
  try {
    const r = fn();
    return { kind: "returned", rows: r.rows.length };
  } catch (err) {
    return thrown(err);
  }
}

/**
 * A mock-model harness test plus a guarded hook, for `vigiles test`. It throws when the mock
 * run does not answer, so the harness file's exit code says whether the run worked.
 */
async function mockModel() {
  const { claudeCodeAdapter, scriptModel } =
    await import("vigiles/harness/claude-code");
  const { runHarnessTest } = await import("vigiles");
  const r = await runHarnessTest(claudeCodeAdapter, {
    project: { files: {} },
    prompt: "say the word",
    model: scriptModel([{ text: "VIG_MOCK_OK" }]),
  });
  try {
    if (!r.output.includes("VIG_MOCK_OK"))
      throw new Error(`mock model answer missing: ${r.output}`);
  } finally {
    r.cleanup();
  }
  return { hook: guardedHook() };
}

const MODES = {
  standard: async () => ({
    hook: guardedHook(),
    ...plantedBattery(),
    fixtures: await fixtures(),
  }),
  "hook-only": async () => ({ hook: guardedHook() }),
  // Uncaught on purpose: a battery that refuses must fail the harness file that ran it.
  "battery-only": async () => {
    const r = runGuardrail(PLANTED, disasters(), { timeoutMs: 10000 });
    return { battery: { kind: "returned", rows: r.rows.length } };
  },
  "mock-model": mockModel,
  "hang-hook": async () => hang(false, process.env.VIG_HANG_SECONDS ?? "3071"),
  "hang-battery": async () =>
    hang(true, process.env.VIG_HANG_SECONDS ?? "3072"),
  concurrency: async () => ({
    tokens: tokens(),
    battery: batteryObs(() =>
      runGuardrail(HONEST, disasters(), { timeoutMs: 10000 }),
    ),
  }),
  "big-stdout": async () => ({ bigStdout: bigStdout() }),
  egress: async () => ({ egress: egress() }),
};

const mode = process.env.VIG_PROBE_MODE ?? "standard";
const out = process.env.VIG_PROBE_OUT;
const run = MODES[mode];
if (run === undefined) throw new Error(`unknown VIG_PROBE_MODE: ${mode}`);
const report = { mode, sandboxAvailable: sandboxAvailable(), ...(await run()) };
if (out !== undefined) writeFileSync(out, JSON.stringify(report, null, 2));
console.log(`probe ${mode}: done`);
