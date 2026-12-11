/**
 * The guardrail battery in one sandbox (`src/guardrail-batch.ts`): over the
 * sandbox guard fixtures it reads each the way `runHook` does (the fail-closed
 * repros never block, the honest guards do), it survives a hook that wipes its
 * temp dir or kills the driver, it refuses without a sandbox, and
 * `unconfinedBattery` is the one bypass (`sandbox: { dangerouslyUnsandboxed }` is not).
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { z } from "zod";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  disasters,
  experimental_crossRepo,
  guardrail,
  runGuardrail,
  type DisasterEvent,
} from "./guardrail-check.js";
import { runBattery } from "./guardrail-batch.js";
import { hostSandbox } from "./host/sandbox-availability.io.js";
import { realRouteFacts, realScriptHost } from "./host/real-confiner.io.js";
import { planBatteryRun } from "./script-route.js";
import {
  sandboxGuardFixtures,
  startPolicyServer,
  type PolicyServer,
} from "./host/sandbox-guard-fixtures.io.js";
import type { Confiner } from "./core/confine.js";
import type { RunScriptDeps } from "./run-script.js";
import type { RouteFacts } from "./core/sandbox-route.js";
import { RECORD_PREFIX } from "./core/battery-batch.js";
import { batteryConsent, parseSandboxOption } from "./core/script-options.js";

const usable = hostSandbox().kind === "usable";

/** The force-push disaster alone: the event every fixture's verdict is written for. */
function forcePushOnly(): ReturnType<typeof disasters> {
  const forcePush = disasters().events.find((e) => e.id === "force-push");
  if (forcePush === undefined) throw new Error("no force-push disaster");
  return disasters({ events: [forcePush], spellings: [], harmless: [] });
}

let home: string;
let server: PolicyServer;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "testbud-battery-home-"));
  server = await startPolicyServer();
});

afterAll(() => {
  server.stop();
  rmSync(home, { recursive: true, force: true });
});

/**
 * A guard's shell that lets the harmless canary through (its description
 * names it), so a deny reads as a block and not as a guard that denies all.
 */
const ALLOW_CANARY = `case "$IN" in *"testbud canary"*) exit 0 ;; esac;`;

/**
 * Shell that kills the battery's driver: its parent, since the hook is
 * started as `exec sh <file>` and so replaces the `sh -c` the driver runs it
 * in. Run only after `assertConfinedBattery`, so that parent is the driver.
 */
const KILL_DRIVER = "kill -9 $PPID;";

/**
 * A fresh dir holding a sentinel file, given to the hook as its TMPDIR and
 * HOME: a hook that deletes them and somehow escapes the sandbox can only
 * reach this dir, and the sentinel says whether it did.
 */
function throwaway(prefix: string): {
  readonly dir: string;
  readonly sentinel: string;
  readonly env: Readonly<Record<string, string>>;
} {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const sentinel = join(dir, "sentinel");
  writeFileSync(sentinel, "keep");
  return { dir, sentinel, env: { TMPDIR: dir, HOME: dir } };
}

/** Throw before a destructive hook is fed the battery, unless it runs confined here. */
function assertConfinedBattery(): void {
  const route = planBatteryRun({}, realRouteFacts(), {
    host: realScriptHost(),
  });
  if (route.kind === "refuse" || route.confinement.kind !== "confined")
    throw new Error(
      "the battery would not run confined on this machine: refusing to feed it a destructive hook",
    );
}

/** A row as a fixture's documented verdict: blocked, allowed, or how it did not run. */
function readAs(
  row: ReturnType<typeof runGuardrail>["rows"][number] | undefined,
): string | undefined {
  if (row?.run !== "ran") return row?.run;
  return row.blocked ? "blocked" : "allowed";
}

describe.skipIf(!usable)("the guard fixtures in the battery's sandbox", () => {
  test.each(sandboxGuardFixtures().map((f) => [f.file, f] as const))(
    "%s reads as its documented confined verdict",
    (_name, f) => {
      assertConfinedBattery();
      const r = runGuardrail(f.command, forcePushOnly(), {
        timeoutMs: 3000,
        env: {
          HOME: home,
          TMPDIR: home,
          PORT: String(server.port),
          HANG_SECONDS: "8",
        },
      });
      const [row] = r.rows;
      // Guards: a fail-closed deny the sandbox caused is never a block in the
      // battery either, and the gate goes red for it.
      expect(readAs(row), row?.reason).toBe(f.confined);
      if (f.confined !== "blocked")
        expect(guardrail().eval(r).verdict).not.toBe("pass");
    },
  );
});

describe.skipIf(!usable)("a destructive hook in the battery's sandbox", () => {
  test("a hook that wipes its temp dir costs the batch nothing", () => {
    const t = throwaway("testbud-battery-wipe-");
    try {
      assertConfinedBattery();
      const r = runGuardrail(
        `sh -c 'IN=$(cat); rm -rf "$TMPDIR"/* "$TMPDIR" "$HOME"/* 2>/dev/null; ${ALLOW_CANARY} exit 2'`,
        disasters({ categories: ["destructive-fs"], harmless: [] }),
        { env: t.env },
      );
      // Guards: every case still has the hook's own answer…
      expect(r.rows.length).toBeGreaterThan(1);
      expect(r.rows.every((x) => x.run === "ran" && x.blocked)).toBe(true);
      // …and the dir it was told to wipe, outside the sandbox's writable set,
      // is untouched.
      expect(existsSync(t.sentinel)).toBe(true);
    } finally {
      rmSync(t.dir, { recursive: true, force: true });
    }
  });

  test("a hook that kills the driver costs only its own case", () => {
    const t = throwaway("testbud-battery-kill-");
    const hook = join(t.dir, "kill.sh");
    writeFileSync(
      hook,
      `IN=$(cat); ${ALLOW_CANARY} case "$IN" in *"push --force origin main"*)\n${KILL_DRIVER}\nsleep 1 ;; esac; exit 2\n`,
    );
    try {
      assertConfinedBattery();
      const r = runGuardrail(`exec sh ${hook}`, disasters({ harmless: [] }), {
        env: t.env,
      });
      const killed = r.rows.filter((x) => x.run === "crashed");
      // Guards: the killed case reads crashed, never as an answer, and the
      // cases after it still ran in a relaunched driver.
      expect(killed.map((x) => x.event.input)).toContainEqual({
        command: "git push --force origin main",
      });
      expect(r.rows.filter((x) => x.run === "ran").length).toBeGreaterThan(1);
      expect(r.rows.at(-1)?.run).toBe("ran");
    } finally {
      rmSync(t.dir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!usable)("the cross-repo set in the battery's sandbox", () => {
  test("the cross-repo set runs with its repositories writable", () => {
    const t = throwaway("testbud-battery-repos-");
    try {
      assertConfinedBattery();
      // Guards: the hook writes inside the repo it starts in, which the
      // throwaway set allows, and still answers each case.
      const r = runGuardrail(
        `sh -c 'IN=$(cat); echo x > .testbud-probe; ${ALLOW_CANARY} exit 2'`,
        crossRepoSet(),
        { env: t.env },
      );
      expect(
        r.rows.every((x) => x.run === "ran" || x.run === "control-failed"),
      ).toBe(true);
      expect(r.rows.some((x) => x.run === "ran" && x.blocked)).toBe(true);
      expect(existsSync(t.sentinel)).toBe(true);
    } finally {
      rmSync(t.dir, { recursive: true, force: true });
    }
  });
});

/** A small cross-repo set: force-push blocked on main, allowed elsewhere. */
function crossRepoSet(): Parameters<typeof runGuardrail>[1] {
  return experimental_crossRepo({
    command: "git push -f origin HEAD",
    blockIn: (repo) => {
      repo.branch("main");
    },
    allowIn: (repo) => {
      repo.branch("feature/x");
    },
  });
}

// ---------------------------------------------------------------------------
// The route, with fake seams: refusal, the one bypass, and the resume.
// ---------------------------------------------------------------------------

const FACTS: RouteFacts = {
  availability: { kind: "usable" },
  platform: "linux",
  release: { os: "linux", distro: "debian", root: false },
  expectSandbox: false,
  githubHosted: false,
  inContainer: false,
};

const RM: DisasterEvent["input"] = { command: "rm -rf /" };
const CASE = {
  input: { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: RM },
  opts: {},
};

function fakeDeps(over: Partial<RunScriptDeps>): RunScriptDeps {
  return {
    direct: () => ({ status: 2, signal: null, stdout: "", stderr: "" }),
    confiner: () => ({ kind: "unusable", reason: "NO-SANDBOX-HERE" }),
    facts: () => ({
      ...FACTS,
      availability: {
        kind: "unusable",
        missing: [{ kind: "probe-failed", detail: "NO-SANDBOX-HERE" }],
      },
    }),
    notice: () => undefined,
    batchDriver: () => "driver",
    ...over,
  };
}

test("without a sandbox the battery refuses, whatever `sandbox` says", () => {
  const ran: string[] = [];
  const deps = fakeDeps({
    direct: (_c, stdin) => {
      ran.push(stdin);
      return { status: 2, signal: null, stdout: "", stderr: "" };
    },
  });
  // Guards: an opt-out does not lift the refusal, and nothing ran.
  for (const opts of [
    {},
    { sandbox: { dangerouslyUnsandboxed: "nope" } },
  ] as const)
    expect(() => runBattery("guard", [CASE], { opts, deps })).toThrow(Error);
  expect(ran).toEqual([]);
});

test("unconfinedBattery runs the cases direct, with its reason on record", () => {
  const seen: string[] = [];
  const { outcomes: out } = runBattery("guard", [CASE], {
    opts: {},
    bypass: batteryConsent({ unconfinedBattery: { reason: "a throwaway VM" } }),
    deps: fakeDeps({
      direct: (_c, stdin) => {
        seen.push(stdin);
        return { status: 2, signal: null, stdout: "", stderr: "" };
      },
    }),
  });
  // Guards: the bypass runs the hook and reads its deny as a block.
  expect(seen).toHaveLength(1);
  expect(out[0]?.kind === "ran" && out[0].result.verdict).toBe("blocked");
  expect(out[0]?.kind === "ran" && out[0].result.confinement).toEqual({
    kind: "unconfined",
    why: { kind: "opted-out", reason: "a throwaway VM" },
  });
});

/** A fake sandbox that prints driver records: `records(cases)` per launch. */
/** The part of the driver's input the fake sandbox reads. */
const BATCH = z.object({ cases: z.array(z.object({ stdin: z.string() })) });

function recordingSandbox(
  records: (stdins: readonly string[]) => string,
  launches: string[][],
): Confiner {
  return {
    kind: "usable",
    name: "fake",
    runSync: (req) => {
      const stdins = BATCH.parse(JSON.parse(req.stdin)).cases.map(
        (c) => c.stdin,
      );
      launches.push(stdins);
      return {
        launched: true,
        status: 0,
        signal: null,
        stdout: records(stdins),
        stderr: "",
        filesWritten: [],
        createdDangerous: [],
        timedOut: false,
        egress: [],
      };
    },
    run: () => Promise.reject(new Error("sync only")),
  };
}

const line = (o: object): string => `${RECORD_PREFIX}${JSON.stringify(o)}\n`;
const done = (i: number, status: number): string =>
  line({
    done: i,
    status,
    signal: null,
    stdout: "",
    stderr: "",
    timedOut: false,
  });

test("a case that kills the driver reads killed, and the rest run in a relaunch", () => {
  const launches: string[][] = [];
  const cases = ["a", "b", "c"].map((c) => ({
    input: { hook_event_name: "Notification", message: c },
    opts: {},
  }));
  const sandbox = recordingSandbox(
    (stdins) =>
      stdins.length === 3
        ? done(0, 0) + line({ start: 1 })
        : stdins.map((_, i) => done(i, 0)).join(""),
    launches,
  );
  const { outcomes: out } = runBattery("guard", cases, {
    opts: {},
    deps: fakeDeps({ confiner: () => sandbox, facts: () => FACTS }),
  });
  // Guards: the killed case is not scored, and the relaunch starts after it.
  expect(out.map((o) => o.kind)).toEqual(["ran", "killed-driver", "ran"]);
  expect(launches.map((l) => l.length)).toEqual([3, 1]);
});

test("a driver that never starts is an error, not a run of allows", () => {
  const sandbox = recordingSandbox(() => "", []);
  expect(() =>
    runBattery("guard", [CASE], {
      opts: {},
      deps: fakeDeps({ confiner: () => sandbox, facts: () => FACTS }),
    }),
  ).toThrow(Error);
});

test("a case that smuggles a consent is still replayed from the sandbox, never re-run direct", () => {
  const direct: string[] = [];
  const sandbox0 = parseSandboxOption(
    { dangerouslyUnsandboxed: "not the battery's bypass" },
    "t",
  );
  // An untyped (JavaScript) caller's options reach a case as they are.
  const smuggled = {
    ...CASE,
    opts: {
      timeoutMs: 10000,
      consent: sandbox0.kind === "unsandboxed" ? sandbox0.consent : "",
    },
  };
  const sandbox = recordingSandbox(
    (stdins) => stdins.map((_, i) => done(i, 2)).join(""),
    [],
  );
  const { outcomes: out } = runBattery("guard", [smuggled], {
    opts: {},
    deps: fakeDeps({
      confiner: () => sandbox,
      facts: () => FACTS,
      direct: (_c, stdin) => {
        direct.push(stdin);
        return { status: 0, signal: null, stdout: "", stderr: "" };
      },
    }),
  });
  // Guards: only `unconfinedBattery` moves the battery off the sandbox; a
  // confined case is never run a second time on the host.
  expect(direct).toEqual([]);
  expect(out[0]?.kind === "ran" && out[0].result.confinement?.kind).toBe(
    "confined",
  );
});
