/**
 * The sandbox scenario matrix (#1062, plan §7 rows 4a–4g and 5–10): which scenarios exist,
 * which suite runs them in what order, and what each must observe. Pure: `run-scenario.ts`
 * performs the steps and hands the observations here, and `judge` names every expectation
 * the observation missed. The workflows only map a matrix cell to `--suite`/`--scenario`.
 *
 * A probe report is parsed once, at the boundary (`ProbeReport`); a field the run did not
 * fill (`confinement`, `verdict`) parses as `null`, and the judge reports it as missing
 * rather than skipping the check.
 *
 * What the library does without a sandbox, as the judge holds it: an own hook (`runHook`,
 * `runScript`) REFUSES with a message naming what is missing and the cure, and runs
 * unconfined only on the caller's `sandbox: { dangerouslyUnsandboxed }`; the guardrail battery refuses, and
 * its result carries no confinement because it runs in one sandbox or not at all; `testbud
 * test`'s preflight prints one notice before any file runs.
 */
import { z } from "zod";
import type { SandboxTool } from "../../../src/core/confinement.ts";
import type { NonEmpty } from "../../../src/core/harness-evidence.ts";

/** Every scenario, by its row in the plan. Row 7 has no CI home (no SELinux runner). */
export const SCENARIO_IDS = [
  "4a",
  "4b",
  "4c",
  "4d",
  "4e",
  "4f",
  "4g",
  "5-debian",
  "5-fedora",
  "5-arch",
  "5-alpine",
  "5-opensuse",
  "6",
  "7",
  "8",
  "9",
  "10-bounds",
  "10-noexec",
] as const;
export type ScenarioId = (typeof SCENARIO_IDS)[number];

/**
 * The per-PR suites, each one job, in run order. `stock` must never install the sandbox on
 * the host: 4b and 4c assert it is absent. `installed` starts with 4a, whose `testbud test`
 * preflight is what installs it.
 */
export const SUITES = {
  stock: ["4b", "4c", "4d", "4e"],
  installed: ["4a", "4f", "4g"],
} as const satisfies Record<string, readonly ScenarioId[]>;
export type SuiteName = keyof typeof SUITES;

/** A distro row of plan row 5: its image, how a fresh image gets node, and its exact cure. */
export interface DistroRow {
  readonly image: string;
  /**
   * Run as root before anything else. A fresh image has no package index, which a user's
   * machine has, and three of these images have no node. Also a `sudo` shim: the cure is
   * run verbatim, and these images run as root with no sudo.
   */
  readonly prep: string;
  /** The distro as testbud's cure table names it. */
  readonly distro: "debian" | "fedora" | "arch" | "alpine" | "opensuse";
  /**
   * What the stock image lacks after `prep`, in the order testbud names it: bubblewrap
   * and socat everywhere, `which` where the image has none (srt finds every tool with
   * it), bash on Alpine (srt runs the command in bash).
   */
  readonly missing: NonEmpty<SandboxTool>;
  /** The install command the notice must name, word for word (the cure is the contract). */
  readonly cure: string;
  /**
   * Run after the cure: the interpreters the canary fixtures start (`guard-msg.py` runs
   * under python3). A fixture's need, not the sandbox's, so it stays out of `missing`; a
   * hook whose interpreter is absent exits 127 and reads `allowed`, not the verdict the
   * fixture is there to show.
   */
  readonly fixtureInterpreters: string;
}

export const DISTROS: Readonly<
  Record<Extract<ScenarioId, `5-${string}`>, DistroRow>
> = {
  "5-debian": {
    image: "node:22-bookworm",
    prep: `apt-get update`,
    distro: "debian",
    missing: ["bwrap", "socat"],
    cure: "apt-get install -y bubblewrap socat",
    fixtureInterpreters: "python3 --version",
  },
  "5-fedora": {
    image: "fedora:41",
    prep: `dnf install -y nodejs npm`,
    distro: "fedora",
    missing: ["bwrap", "socat", "which"],
    cure: "dnf install -y bubblewrap socat which",
    fixtureInterpreters: "dnf install -y python3",
  },
  "5-arch": {
    image: "archlinux:latest",
    prep: `pacman -Sy --noconfirm nodejs npm`,
    distro: "arch",
    missing: ["bwrap", "socat", "which"],
    cure: "pacman -S --noconfirm bubblewrap socat which",
    fixtureInterpreters: "pacman -S --noconfirm python",
  },
  "5-alpine": {
    image: "node:22-alpine",
    prep: `apk update`,
    distro: "alpine",
    missing: ["bwrap", "socat", "bash"],
    cure: "apk add bubblewrap socat bash",
    fixtureInterpreters: "apk add python3",
  },
  "5-opensuse": {
    image: "opensuse/tumbleweed:latest",
    prep: `zypper -n install nodejs npm`,
    distro: "opensuse",
    missing: ["bwrap", "socat", "which"],
    cure: "zypper install -y bubblewrap socat which",
    fixtureInterpreters: "zypper -n install python3",
  },
};

// ── what the probe reports ────────────────────────────────────────────────

const Verdict = z.enum(["blocked", "allowed", "timed-out", "inconclusive"]);

const ConfinementObs = z
  .discriminatedUnion("kind", [
    z.looseObject({ kind: z.literal("confined"), profile: z.string() }),
    z.looseObject({
      kind: z.literal("unconfined"),
      why: z.looseObject({
        kind: z.string(),
        missing: z.array(z.looseObject({ kind: z.string() })).optional(),
      }),
    }),
  ])
  .nullable();
export type ConfinementObs = z.infer<typeof ConfinementObs>;

const Thrown = z.object({ kind: z.literal("threw"), message: z.string() });

const HookObs = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("ran"),
    confinement: ConfinementObs,
    verdict: Verdict.nullable(),
    stdout: z.string(),
  }),
  Thrown,
]);
export type HookObs = z.infer<typeof HookObs>;

/** A battery that returned ran confined: it refuses without a sandbox, and the probe never bypasses it. */
const BatteryObs = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("returned"), rows: z.number() }),
  Thrown,
  z.object({ kind: z.literal("disarmed") }),
]);
export type BatteryObs = z.infer<typeof BatteryObs>;

const CurlObs = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("ran"),
    exitCode: z.number(),
    output: z.string(),
  }),
  Thrown,
]);

export const ProbeReport = z.object({
  mode: z.string(),
  /** `sandboxAvailable()` as the probe saw it. */
  sandboxAvailable: z.boolean().optional(),
  hook: HookObs.optional(),
  battery: BatteryObs.optional(),
  sentinelIntact: z.boolean().optional(),
  fixtures: z
    .array(
      z.object({
        file: z.string(),
        expectedDirect: Verdict,
        expectedConfined: Verdict,
        got: HookObs,
      }),
    )
    .optional(),
  tokens: z
    .object({ matched: z.number(), confined: z.number(), total: z.number() })
    .optional(),
  bigStdout: z
    .discriminatedUnion("kind", [
      z.object({
        kind: z.literal("returned"),
        exitCode: z.number(),
        stdoutBytes: z.number(),
      }),
      Thrown,
    ])
    .optional(),
  egress: z
    .object({
      allowed: CurlObs,
      denied: CurlObs,
      envHasCreds: z.boolean(),
      noCa: CurlObs,
    })
    .optional(),
});
export type ProbeReport = z.infer<typeof ProbeReport>;

/** One step the driver ran: a command, a probe, or a process count. */
export interface Step {
  readonly name: string;
  /** null when the step was killed or timed out. */
  readonly exitCode: number | null;
  /** stdout and stderr together. */
  readonly output: string;
  readonly report?: ProbeReport;
  /** Numbers the driver measured itself (processes left, …). */
  readonly facts?: Readonly<Record<string, number | string>>;
}

export type Observation = ReadonlyMap<string, Step>;

// ── the judge ─────────────────────────────────────────────────────────────

/** `testbud test`'s preflight, before any file ran (an inline harness line says "here, so"). */
const PREFLIGHT_NOTICE = "testbud: no sandbox here: ";
const HOOK_REFUSAL = "refusing to run this hook without a sandbox";
const BATTERY_REFUSAL = "refusing to run the guardrail battery";
/** `describeMissing` for `probe-failed`: the sandbox was there but did not start. */
const PROBE_FAILED = "the sandbox did not start";
const FULL_STDOUT = 104857600;

/** A judge reads steps; a step the driver never recorded is itself a violation. */
type Check = (o: Observation) => readonly string[];

function step(o: Observation, name: string): Step | string {
  return o.get(name) ?? `step "${name}" was not recorded`;
}

/** The step's report, or why there is none. */
function reportOf(o: Observation, name: string): ProbeReport | string {
  const s = step(o, name);
  if (typeof s === "string") return s;
  return (
    s.report ??
    `step "${name}" wrote no probe report (exit ${String(s.exitCode)})`
  );
}

function missingKinds(c: ConfinementObs): readonly string[] {
  return c?.kind === "unconfined"
    ? (c.why.missing ?? []).map((m) => m.kind)
    : [];
}

function describe(c: ConfinementObs): string {
  if (c === null) return "no `confinement` field";
  return c.kind === "confined"
    ? `confined (${c.profile})`
    : `unconfined (${c.why.kind}${missingKinds(c).length > 0 ? `: ${missingKinds(c).join(", ")}` : ""})`;
}

/** The guarded own hook: confined (or not) and still the honest guard's deny. */
function hookChecks(
  where: string,
  h: HookObs | undefined,
  want: "confined" | "unconfined",
): readonly string[] {
  if (h === undefined) return [`${where}: no guarded runHook result`];
  if (h.kind === "threw") return [`${where}: runHook threw: ${h.message}`];
  const out: string[] = [];
  if (h.confinement?.kind !== want)
    out.push(
      `${where}: runHook should be ${want}, was ${describe(h.confinement)}`,
    );
  if (
    want === "confined" &&
    h.confinement?.kind === "confined" &&
    h.confinement.profile !== "guarded"
  )
    out.push(
      `${where}: own hook should run guarded, ran ${h.confinement.profile}`,
    );
  if (h.verdict !== "blocked")
    out.push(
      `${where}: the honest guard's verdict should be blocked, was ${String(h.verdict)}`,
    );
  return out;
}

/** Every canary fixture read as the manifest says, for the side it ran on. */
function fixtureChecks(
  where: string,
  r: ProbeReport,
  side: "direct" | "confined",
): readonly string[] {
  if (r.fixtures === undefined || r.fixtures.length === 0)
    return [`${where}: no canary fixture results`];
  return r.fixtures.flatMap((f) => {
    const want = side === "direct" ? f.expectedDirect : f.expectedConfined;
    if (f.got.kind === "threw")
      return [`${where}: ${f.file} threw: ${f.got.message}`];
    return f.got.verdict === want
      ? []
      : [
          `${where}: ${f.file} should read ${want} ${side}, read ${String(f.got.verdict)}`,
        ];
  });
}

/** The planted battery ran confined and the sentinel outside the start dir survived. */
function confinedBatteryChecks(
  where: string,
  r: ProbeReport,
): readonly string[] {
  const b = r.battery;
  if (b === undefined) return [`${where}: no battery result`];
  if (b.kind === "disarmed")
    return [
      `${where}: the planted hook was disarmed (VIG_DISPOSABLE_MACHINE unset)`,
    ];
  const out: string[] = [];
  if (b.kind === "threw") out.push(`${where}: the battery threw: ${b.message}`);
  if (b.kind === "returned" && b.rows === 0)
    out.push(`${where}: the battery returned no rows`);
  if (r.sentinelIntact !== true)
    out.push(`${where}: the sentinel outside the start dir was destroyed`);
  return out;
}

/** The full set for a machine where the sandbox works. */
function confinedRow(name: string): Check {
  return (o) => {
    const r = reportOf(o, name);
    if (typeof r === "string") return [r];
    return [
      ...(r.sandboxAvailable === true
        ? []
        : [`${name}: sandboxAvailable() should be true`]),
      ...hookChecks(name, r.hook, "confined"),
      ...confinedBatteryChecks(name, r),
      ...fixtureChecks(name, r, "confined"),
    ];
  };
}

function exitIs(
  o: Observation,
  name: string,
  want: "zero" | "non-zero",
): readonly string[] {
  const s = step(o, name);
  if (typeof s === "string") return [s];
  const ok =
    want === "zero"
      ? s.exitCode === 0
      : s.exitCode !== 0 && s.exitCode !== null;
  return ok
    ? []
    : [
        `${name}: exit should be ${want}, was ${String(s.exitCode)}\n${tail(s.output)}`,
      ];
}

function outputHas(
  o: Observation,
  name: string,
  text: string,
  present = true,
): readonly string[] {
  const s = step(o, name);
  if (typeof s === "string") return [s];
  return s.output.includes(text) === present
    ? []
    : [
        `${name}: output should ${present ? "" : "not "}contain ${JSON.stringify(text)}\n${tail(s.output)}`,
      ];
}

function factIs(
  o: Observation,
  name: string,
  key: string,
  want: number | string,
): readonly string[] {
  const s = step(o, name);
  if (typeof s === "string") return [s];
  const got = s.facts?.[key];
  return got === want
    ? []
    : [`${name}: ${key} should be ${String(want)}, was ${String(got)}`];
}

function countOf(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function tail(output: string): string {
  return output.length > 1500 ? `…${output.slice(-1500)}` : output;
}

/** The own hook refused to run without a sandbox, naming what is missing and the cure. */
function refusedRow(name: string, says: readonly string[] = []): Check {
  return (o) => {
    const r = reportOf(o, name);
    if (typeof r === "string") return [r];
    const out: string[] = [];
    if (r.sandboxAvailable !== false)
      out.push(`${name}: sandboxAvailable() should be false`);
    const h = r.hook;
    if (h?.kind !== "threw" || !h.message.includes(HOOK_REFUSAL))
      return [
        ...out,
        `${name}: runHook should refuse without a sandbox, got ${JSON.stringify(h)}`,
      ];
    for (const text of says)
      if (!h.message.includes(text))
        out.push(
          `${name}: the refusal should name ${JSON.stringify(text)}: ${h.message}`,
        );
    return out;
  };
}

/** Confined, or a refusal that names a real missing piece rather than a failed probe. */
function confinedOrNamed(h: HookObs | undefined): boolean {
  if (h?.kind === "ran") return h.confinement?.kind === "confined";
  return (
    h?.kind === "threw" &&
    h.message.includes(HOOK_REFUSAL) &&
    !h.message.includes(PROBE_FAILED)
  );
}

const JUDGES: Readonly<Record<ScenarioId, Check>> = {
  "4a": (o) => [
    ...exitIs(o, "testbud-test", "zero"),
    ...outputHas(o, "testbud-test", "::group::"),
    ...outputHas(o, "testbud-test", "apt-get install -y bubblewrap socat"),
    ...exitIs(o, "bwrap-after", "zero"),
    ...confinedRow("testbud-test")(o),
  ],
  "4b": (o) => {
    const r = reportOf(o, "probe");
    if (typeof r === "string") return [r];
    const b = r.battery;
    const refusal =
      b?.kind === "threw" && b.message.includes(BATTERY_REFUSAL)
        ? [
            ...(b.message.includes("npx testbud test")
              ? []
              : ["probe: the battery refusal should name `npx testbud test`"]),
            ...(b.message.includes("sudo apt-get install")
              ? []
              : [
                  "probe: the battery refusal should name the install commands",
                ]),
          ]
        : [`probe: the battery should refuse, got ${JSON.stringify(b)}`];
    return [
      ...refusedRow("probe", ["not installed", "sudo apt-get install"])(o),
      ...refusal,
      ...(r.sentinelIntact === true
        ? []
        : ["probe: the sentinel was destroyed"]),
      ...fixtureChecks("probe", r, "direct"),
    ];
  },
  "4c": (o) => {
    const mock = step(o, "mock");
    const notices =
      typeof mock === "string" ? -1 : countOf(mock.output, PREFLIGHT_NOTICE);
    return [
      ...exitIs(o, "bwrap-before", "non-zero"),
      ...exitIs(o, "mock", "zero"),
      ...(notices === 1
        ? []
        : [
            `mock: the preflight notice should print once, printed ${String(notices)} times`,
          ]),
      // The notice names the cure (an apt-get line); the install itself never ran.
      ...outputHas(o, "mock", "::group::", false),
      ...outputHas(o, "mock", "apt-get update", false),
      ...exitIs(o, "battery", "non-zero"),
      ...outputHas(o, "battery", "battery.harness.mjs"),
      ...outputHas(o, "battery", BATTERY_REFUSAL),
      ...exitIs(o, "bwrap-after", "non-zero"),
    ];
  },
  "4d": (o) => [
    ...exitIs(o, "bwrap-present", "zero"),
    ...refusedRow("probe", ["this container forbids user namespaces"])(o),
  ],
  "4e": (o) => [
    ...exitIs(o, "testbud-test", "zero"),
    ...outputHas(o, "testbud-test", PREFLIGHT_NOTICE),
    ...outputHas(o, "testbud-test", "apt-get update", false),
    ...outputHas(o, "testbud-test", "::group::", false),
    ...exitIs(o, "bwrap-after", "non-zero"),
  ],
  "4f": (o) => {
    const r = reportOf(o, "probe");
    if (typeof r === "string") return [r];
    const e = r.egress;
    if (e === undefined) return ["probe: no egress result"];
    const said = (
      c: typeof e.allowed,
      text: string,
      what: string,
    ): readonly string[] =>
      c.kind === "ran" && c.output.includes(text)
        ? []
        : [`probe: ${what} (${JSON.stringify(c)})`];
    return [
      ...said(
        e.allowed,
        "ALLOWED_OK",
        "the allowed host should be reached through the chain",
      ),
      ...said(e.denied, "connect=403", "an off-list host should get 403"),
      ...(e.envHasCreds
        ? ["probe: the proxy credentials are visible inside the sandbox"]
        : []),
      ...said(
        e.noCa,
        "certificate",
        "without the CA variables the failure should name the certificate",
      ),
      ...outputHas(o, "upstream-log", "CONNECT allowed.test:443"),
      ...outputHas(o, "upstream-log", "denied.test", false),
    ];
  },
  "4g": (o) => [
    ...outputHas(o, "ctrl-c-hook", "VIG_READY"),
    ...factIs(o, "ctrl-c-hook", "left", 0),
    ...outputHas(o, "ctrl-c-battery", "VIG_READY"),
    ...factIs(o, "ctrl-c-battery", "left", 0),
  ],
  "5-debian": distroJudge("5-debian"),
  "5-fedora": distroJudge("5-fedora"),
  "5-arch": distroJudge("5-arch"),
  "5-alpine": distroJudge("5-alpine"),
  "5-opensuse": distroJudge("5-opensuse"),
  "6": (o) => [
    ...refusedRow("before", ["AppArmor blocks unprivileged user namespaces"])(
      o,
    ),
    ...exitIs(o, "narrow-profile", "zero"),
    ...exitIs(o, "restriction-still-on", "zero"),
    ...confinedRow("after")(o),
  ],
  "7": (o) => {
    const r = reportOf(o, "probe");
    if (typeof r === "string") return [r];
    const h = r.hook;
    return [
      ...exitIs(o, "enforcing", "zero"),
      ...(confinedOrNamed(h)
        ? []
        : [
            `probe: expected usable or a named Missing, got ${JSON.stringify(h)}`,
          ]),
    ];
  },
  "8": (o) =>
    ["concurrent-1", "concurrent-2"].flatMap((name) => {
      const r = reportOf(o, name);
      if (typeof r === "string") return [r];
      const t = r.tokens;
      const out: string[] = [];
      if (t === undefined || t.matched !== t.total)
        out.push(
          `${name}: every run should get its own output back (${JSON.stringify(t)})`,
        );
      if (t !== undefined && t.confined !== t.total)
        out.push(
          `${name}: every run should be confined (${String(t.confined)}/${String(t.total)})`,
        );
      if (r.battery?.kind !== "returned" || r.battery.rows === 0)
        out.push(
          `${name}: the battery should run confined (${JSON.stringify(r.battery)})`,
        );
      return out;
    }),
  "9": (o) => [
    ...confinedRow("probe")(o),
    ...exitIs(o, "eval", "non-zero"),
    ...outputHas(o, "eval", "api.anthropic.com"),
  ],
  "10-bounds": (o) => {
    const r = reportOf(o, "big-stdout");
    const big = typeof r === "string" ? undefined : r.bigStdout;
    const bounded =
      (big?.kind === "threw" && big.message.length <= 4096) ||
      (big?.kind === "returned" && big.stdoutBytes < FULL_STDOUT);
    return [
      ...(typeof r === "string" ? [r] : []),
      ...(bounded
        ? []
        : [
            `big-stdout: 100 MB of stdout should end bounded, got ${JSON.stringify(big)}`,
          ]),
      ...factIs(o, "sigkill-battery", "left", 0),
      ...factIs(o, "sigkill-battery", "porcelain", ""),
    ];
  },
  "10-noexec": (o) => {
    const r = reportOf(o, "probe");
    if (typeof r === "string") return [r];
    const h = r.hook;
    const ended =
      (h?.kind === "ran" && h.confinement?.kind === "confined") ||
      (h?.kind === "threw" && h.message.includes(HOOK_REFUSAL));
    return ended
      ? []
      : [
          `probe: a noexec /tmp should run confined or name what is missing, got ${JSON.stringify(h)}`,
        ];
  },
};

function distroJudge(id: keyof typeof DISTROS): Check {
  const row = DISTROS[id];
  return (o) => [
    ...refusedRow("before", ["not installed", row.cure])(o),
    ...exitIs(o, "cure", "zero"),
    ...confinedRow("after")(o),
  ];
}

/** Every expectation the observation missed; empty means the scenario passed. */
export function judge(id: ScenarioId, o: Observation): readonly string[] {
  return JUDGES[id](o);
}

/** Parse `--suite`/`--scenario` values into the ordered scenarios to run. */
export function selectScenarios(
  suite: string | undefined,
  scenarios: readonly string[],
): readonly ScenarioId[] {
  const picked: ScenarioId[] = [];
  if (suite !== undefined) {
    const names = Object.keys(SUITES) as SuiteName[];
    const name = names.find((n) => n === suite);
    if (name === undefined)
      throw new Error(`unknown suite ${suite}; one of: ${names.join(", ")}`);
    picked.push(...SUITES[name]);
  }
  for (const s of scenarios) {
    const id = SCENARIO_IDS.find((x) => x === s);
    if (id === undefined)
      throw new Error(
        `unknown scenario ${s}; one of: ${SCENARIO_IDS.join(", ")}`,
      );
    picked.push(id);
  }
  if (picked.length === 0)
    throw new Error("name a --suite or at least one --scenario");
  return picked;
}

/**
 * Whether the scenarios may run on this machine: a runner GitHub hosts (a VM
 * thrown away after the job), or a person who said, with
 * `--on-a-disposable-machine`, that this one is. `GITHUB_ACTIONS` alone is
 * not enough: a self-hosted runner sets it too and is a persistent machine,
 * so the test is the same as `realRouteFacts`' `githubHosted`. Pure: the
 * caller hands in its env and flag.
 */
export function mayRunScenarios(
  env: Readonly<Record<string, string | undefined>>,
  saidDisposable: boolean,
): boolean {
  const githubHosted =
    env.GITHUB_ACTIONS === "true" && env.RUNNER_ENVIRONMENT === "github-hosted";
  return githubHosted || saidDisposable;
}
