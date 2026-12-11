/**
 * Adoptability-preview suite (vitest, no model): the deterministic "disposes" half
 * is proven against real tmp fixtures (file/cmd/dir refs resolve or break), the
 * tolerant draft parser handles bare/fenced/prose/malformed output, and the
 * load-bearing property — a hallucinated rule from the model is VERIFIED as broken,
 * never trusted as a pass — is asserted via a fake drafter (the LLM-proposes seam).
 * The real drafter runs only in the sandbox: a fake confiner records what the
 * sandbox was asked (vigiles#1158).
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import {
  existsSync,
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  verifyDraftedRefs,
  parseDraftJson,
  runAdoptabilityTier,
  formatAdoptability,
  placeDrafter,
  confinedDrafter,
  DraftRunFailed,
  type DraftedRef,
  type DraftReader,
  type Drafter,
} from "./adoptability.js";
import {
  placedConfinedRunner,
  registerAgentSandbox,
  registerAgentVersion,
  type AgentRunner,
  type EvalDriver,
  type ProbePlace,
} from "./eval.js";
import type { MachineSandbox } from "./eval-host-ready.js";
import type {
  ConfineRequest,
  ConfineResult,
  Confiner,
} from "./core/confine.js";
import { ADAPTERS } from "./adapter-registry.js";
import type { HarnessAdapter } from "./core/adapter.js";
import { suite } from "./testing/harnesses.test-support.js";
import { clearLinterCaches } from "./core/linters.js";
import { cleanupTmpDir, makeEslintProject } from "./core/test-utils.js";

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "testbud-adopt-"));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ scripts: { build: "tsc", test: "vitest" } }),
  );
  writeFileSync(join(dir, "real.ts"), "export const x = 1;\n");
  mkdirSync(join(dir, "src"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("verifyDraftedRefs (the deterministic verdict)", () => {
  it("resolves a real file / script / dir (not broken)", () => {
    const refs: DraftedRef[] = [
      { kind: "file", ref: "real.ts" },
      { kind: "cmd", ref: "npm run build" },
      { kind: "dir", ref: "src" },
    ];
    const r = verifyDraftedRefs(refs, dir);
    expect(r.total).toBe(3);
    expect(r.broken).toBe(0);
    expect(r.brokenRefs).toEqual([]);
  });

  it("flags a missing file / script / dir as broken right now", () => {
    const refs: DraftedRef[] = [
      { kind: "file", ref: "nope.ts" },
      { kind: "cmd", ref: "npm run nonexistent" },
      { kind: "dir", ref: "missing-dir" },
    ];
    const r = verifyDraftedRefs(refs, dir);
    expect(r.total).toBe(3);
    expect(r.broken).toBe(3);
    expect(r.brokenRefs.map((b) => b.ref).sort()).toEqual([
      "missing-dir",
      "nope.ts",
      "npm run nonexistent",
    ]);
  });

  it("a hallucinated linter rule is verified as broken, never trusted (the load-bearing property)", () => {
    const refs: DraftedRef[] = [
      { kind: "enforce", ref: "madeuplinter/totally-fake-rule-xyz" },
    ];
    const r = verifyDraftedRefs(refs, dir);
    expect(r.broken).toBe(1);
    expect(r.brokenRefs[0].kind).toBe("enforce");
  });

  it("an enforce ref ESLint runs nowhere is broken; one with no config found is not (#780)", () => {
    const eslintDir = makeEslintProject(
      'export default [{ rules: { "no-console": "error" } }];\n',
    );
    try {
      const r = verifyDraftedRefs(
        [
          { kind: "enforce", ref: "eslint/no-console" },
          { kind: "enforce", ref: "eslint/no-var" },
        ],
        eslintDir,
      );
      // Guards: adoptability counts as broken exactly what lint fails.
      expect(r.brokenRefs.map((b) => b.ref)).toEqual(["eslint/no-var"]);
      expect(r.brokenRefs[0].issue).toMatch(/exists but is not enabled/);
      rmSync(join(eslintDir, "eslint.config.mjs"));
      clearLinterCaches();
      const none = verifyDraftedRefs(
        [{ kind: "enforce", ref: "eslint/no-var" }],
        eslintDir,
      );
      expect(none.broken).toBe(0);
    } finally {
      cleanupTmpDir(eslintDir);
    }
  });

  it("dedupes identical (kind, ref) pairs so total counts distinct refs", () => {
    const refs: DraftedRef[] = [
      { kind: "file", ref: "real.ts" },
      { kind: "file", ref: "real.ts" },
      { kind: "cmd", ref: "npm run build" },
    ];
    const r = verifyDraftedRefs(refs, dir);
    expect(r.total).toBe(2);
  });

  it("mixes resolved and broken into the right counts", () => {
    const refs: DraftedRef[] = [
      { kind: "file", ref: "real.ts" }, // ok
      { kind: "file", ref: "ghost.ts" }, // broken
      { kind: "dir", ref: "src" }, // ok
    ];
    const r = verifyDraftedRefs(refs, dir);
    expect(r.total).toBe(3);
    expect(r.broken).toBe(1);
    expect(r.brokenRefs[0].ref).toBe("ghost.ts");
  });
});

describe("parseDraftJson (tolerant)", () => {
  it("parses a bare JSON array", () => {
    expect(
      parseDraftJson(
        '[{"kind":"file","ref":"a.ts"},{"kind":"cmd","ref":"npm test"}]',
      ),
    ).toEqual([
      { kind: "file", ref: "a.ts" },
      { kind: "cmd", ref: "npm test" },
    ]);
  });

  it("extracts a fenced / prose-wrapped array", () => {
    const text =
      'Here are the refs:\n```json\n[{"kind":"dir","ref":"src"}]\n```\nDone.';
    expect(parseDraftJson(text)).toEqual([{ kind: "dir", ref: "src" }]);
  });

  it("returns [] on malformed JSON or no array", () => {
    expect(parseDraftJson("not json at all")).toEqual([]);
    expect(parseDraftJson("[ broken ")).toEqual([]);
    expect(parseDraftJson('{"kind":"file","ref":"a.ts"}')).toEqual([]); // object, not array
  });

  it("drops entries with an unknown kind or non-string ref", () => {
    const text =
      '[{"kind":"file","ref":"a.ts"},{"kind":"bogus","ref":"b"},{"kind":"cmd","ref":123},{"kind":"dir"}]';
    expect(parseDraftJson(text)).toEqual([{ kind: "file", ref: "a.ts" }]);
  });

  it("trims refs and drops empty ones", () => {
    expect(
      parseDraftJson(
        '[{"kind":"file","ref":"  a.ts  "},{"kind":"file","ref":"   "}]',
      ),
    ).toEqual([{ kind: "file", ref: "a.ts" }]);
  });
});

describe("runAdoptabilityTier (compose with an injected drafter)", () => {
  it("drafts (fake) then verifies deterministically", async () => {
    const fakeDraft = () =>
      Promise.resolve<DraftedRef[]>([
        { kind: "file", ref: "real.ts" }, // resolves
        { kind: "cmd", ref: "npm run ghost" }, // broken
      ]);
    const r = await runAdoptabilityTier({
      instructionContent: "# anything",
      basePath: dir,
      draft: fakeDraft,
    });
    expect(r.total).toBe(2);
    expect(r.broken).toBe(1);
    expect(r.brokenRefs[0].ref).toBe("npm run ghost");
  });
});

describe("formatAdoptability", () => {
  it("renders the no-refs case", () => {
    const out = formatAdoptability(
      { total: 0, broken: 0, brokenRefs: [] },
      "CLAUDE.md",
    );
    expect(out).toMatch(/no machine-verifiable references/);
  });

  it("renders the all-resolve case as an invitation", () => {
    const out = formatAdoptability(
      { total: 5, broken: 0, brokenRefs: [] },
      "CLAUDE.md",
    );
    expect(out).toMatch(/5 verifiable reference/);
    expect(out).toMatch(/all resolve right now/);
  });

  it("renders broken refs + the init hand-off", () => {
    const out = formatAdoptability(
      {
        total: 4,
        broken: 1,
        brokenRefs: [
          { kind: "file", ref: "x.ts", issue: 'File not found: "x.ts"' },
        ],
      },
      "AGENTS.md",
    );
    expect(out).toMatch(/1 broken right now/);
    expect(out).toMatch(/File not found/);
    expect(out).toMatch(/testbud init/);
  });
});

/** A confined command that ran to `status` and printed `stdout`. */
const ran = (status: number, stdout: string, stderr = ""): ConfineResult => ({
  launched: true,
  status,
  signal: null,
  stdout,
  stderr,
  filesWritten: [],
  createdDangerous: [],
  timedOut: false,
  egress: [],
});

/** A `result` line whose text is `text`, as the sandbox's agent prints it. */
const resultLine = (text: string): string =>
  JSON.stringify({ type: "result", result: text, num_turns: 1 }) + "\n";

/** A run's answer: the drafted `refs` as the model's JSON. */
const answering = (refs: readonly DraftedRef[]) => () =>
  Promise.resolve(ran(0, resultLine(JSON.stringify(refs))));

interface Box {
  readonly sandbox: MachineSandbox;
  /** Every agent run the sandbox was asked for, and whether its folder existed then. */
  readonly runs: { readonly req: ConfineRequest; readonly cwdHeld: boolean }[];
}

/** The facts of a machine with a usable sandbox, or none (`usable: false`). */
const machineFacts = (
  usable: boolean,
): ReturnType<MachineSandbox["facts"]> => ({
  availability: usable
    ? { kind: "usable" }
    : {
        kind: "unusable",
        missing: [{ kind: "probe-failed", detail: "no sandbox here" }],
      },
  platform: "linux",
  release: { os: "linux", distro: "ubuntu", root: false },
  expectSandbox: false,
  githubHosted: false,
  inContainer: false,
});

/** A fake sandbox: `answer` is each run's result. */
function fakeBox(
  answer: (req: ConfineRequest) => Promise<ConfineResult>,
  usable = true,
): Box {
  const runs: Box["runs"] = [];
  const confiner: Confiner = {
    kind: "usable",
    name: "fake",
    runSync: () => ran(0, ""),
    run: (req) => {
      runs.push({ req, cwdHeld: req.cwd !== undefined && existsSync(req.cwd) });
      return answer(req);
    },
  };
  return {
    runs,
    sandbox: {
      facts: () => machineFacts(usable),
      confiner: () => confiner,
      preflight: () => Promise.resolve(undefined),
    },
  };
}

/**
 * A driver read by `reader`, its runner a stand-in for the one testbud
 * starts: it has a version and a sandbox, so a confined run starts the agent
 * binary in the sandbox and never calls it. `calls` counts calls that would
 * have run the agent on the host.
 */
function boxedDriver(
  box: Box,
  reader: DraftReader,
): { readonly driver: EvalDriver; readonly calls: () => number } {
  let calls = 0;
  const runner: AgentRunner = () => {
    calls += 1;
    return Promise.resolve({ code: 0, stdout: resultLine("[]") });
  };
  registerAgentVersion(runner, () => "2.1.300 (agent)\n");
  registerAgentSandbox(runner, box.sandbox);
  return { driver: { ...reader, runner }, calls: () => calls };
}

/** The drafter `placeDrafter` gives, or a failed test naming the refusal. */
async function draftOn(driver: EvalDriver): Promise<Drafter> {
  const place = await placeDrafter(driver, { host: undefined });
  if (place.kind === "refused") throw new Error(`refused: ${place.why}`);
  return place.draft;
}

/**
 * The machine running the test chooses no login, model host or backend, and
 * holds one secret the draft must not see. A scrubbed run with no token is
 * refused before it starts on macOS; a dummy token keeps this on every OS.
 */
function stubMachineEnv(): void {
  for (const a of ADAPTERS)
    for (const name of a.runtime.containerImage?.authEnv ?? [])
      vi.stubEnv(name, "test-dummy-token");
  for (const name of [
    // eslint-disable-next-line local/no-harness-names -- the variables the sandbox's model hosts follow: the machine running the test must not choose them
    "ANTHROPIC_BASE_URL",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
  ])
    vi.stubEnv(name, "");
  vi.stubEnv("TESTBUD_TEST_HOST_SECRET", "host-secret-value");
}

beforeEach(stubMachineEnv);
afterEach(() => {
  vi.unstubAllEnvs();
});

/** The adapter's own reader (or `runError` instead of its own), on a stand-in runner placed in a fake sandbox. */
async function adapterBoxed(
  adapter: HarnessAdapter,
  box: Box,
  over: Partial<DraftReader> = {},
): Promise<ReturnType<typeof boxedDriver>> {
  if (!adapter.harnessTesting) throw new Error("not a driving adapter");
  const { parse, runError } = (await adapter.liveDriver()).evalDriver;
  return boxedDriver(box, { parse, runError, ...over });
}

/** The run's folder and HOME are throwaway ones, and its env holds no host secret. */
async function draftsInTheSandbox(adapter: HarnessAdapter): Promise<void> {
  const box = fakeBox(answering([{ kind: "file", ref: "a.ts" }]));
  const { driver, calls } = await adapterBoxed(adapter, box);
  const refs = await (await draftOn(driver))("# rules\n");
  // Guards: the model's answer is what the draft returns.
  expect(refs).toEqual([{ kind: "file", ref: "a.ts" }]);
  // Guards: one run, through the sandbox, none around it on the host.
  expect(box.runs).toHaveLength(1);
  expect(calls()).toBe(0);
  const { req, cwdHeld } = box.runs[0] ?? expect.fail("no run");
  // Guards: the folder is a throwaway one, not the user's, and is gone after.
  expect(req.cwd).not.toBe(process.cwd());
  expect(cwdHeld).toBe(true);
  expect(existsSync(req.cwd ?? "")).toBe(false);
  expect(req.writable?.kind).toBe("throwaway");
  // Guards: HOME is the run's own, never the user's.
  expect(req.home).toBe(req.env.HOME);
  expect(req.env.HOME ?? homedir()).not.toBe(homedir());
  // Guards: a built env, so a host secret never reaches the model.
  expect(req.baseEnv).toBe("built");
  expect(Object.values(req.env)).not.toContain("host-secret-value");
  // Guards: it reaches only the model hosts.
  expect(req.network.kind).toBe("allow");
}

/** No sandbox on the machine: refused with its reason, and nothing starts. */
async function refusedWithoutSandbox(adapter: HarnessAdapter): Promise<void> {
  const box = fakeBox(answering([]), false);
  const { driver, calls } = await adapterBoxed(adapter, box);
  const place = await placeDrafter(driver, { host: undefined });
  expect(place.kind).toBe("refused");
  expect(place.kind === "refused" ? place.why : "").not.toBe("");
  // Guards: a refusal is never a host run.
  expect(box.runs).toHaveLength(0);
  expect(calls()).toBe(0);
}

/** The adapter's own runner: placed in the sandbox or refused, never run on the host. */
async function ownRunnerRefused(
  adapter: HarnessAdapter,
  why: RegExp,
): Promise<void> {
  if (!adapter.harnessTesting) throw new Error("not a driving adapter");
  const driver = (await adapter.liveDriver()).evalDriver;
  const place = await placeDrafter(driver, { host: undefined });
  expect(place.kind).toBe("refused");
  expect(place.kind === "refused" ? place.why : "").toMatch(why);
}

describe("the draft's runner is a confined one, by type", () => {
  it("a host or external runner, or a place that is not the sandbox, does not type-check", () => {
    const plain: AgentRunner = () => Promise.resolve({ code: 0, stdout: "" });
    const reader: DraftReader = {
      parse: () => {
        throw new Error("a type test: never runs");
      },
    };
    const host: ProbePlace = {
      env: { kind: "local", inherit: "all", reason: "type test" },
      execution: { kind: "host", why: { kind: "opted-out", reason: "test" } },
    };
    const types = (): void => {
      // @ts-expect-error a host or external runner is not a confined one
      confinedDrafter(plain, reader);
      // @ts-expect-error a place that is not the sandbox mints no confined runner
      placedConfinedRunner(host, plain);
    };
    // Guards: the lines above are type tests; nothing runs a model here.
    expect(typeof types).toBe("function");
  });
});

// 🔴 A FAILED RUN IS NOT AN EMPTY RESULT. A runner that could not start the
// harness binary returns a non-zero code with empty stdout, the parser yields
// no output, `parseDraftJson` yields `[]`, and the report printed "no
// machine-verifiable references found in CLAUDE.md": a confident answer to a
// question that was never asked (review of #265).

/** The adapter's drafter in a fake sandbox that answers every run with `answer`. */
async function drafterOf(
  adapter: HarnessAdapter,
  answer: (req: ConfineRequest) => Promise<ConfineResult>,
  over: Partial<DraftReader> = {},
): Promise<Drafter> {
  return draftOn((await adapterBoxed(adapter, fakeBox(answer), over)).driver);
}

/** A non-zero exit throws instead of drafting nothing. */
async function nonZeroExitThrows(adapter: HarnessAdapter): Promise<void> {
  const draft = await drafterOf(adapter, () =>
    Promise.resolve(ran(1, "", "agent: not found")),
  );
  await expect(draft("# rules\n")).rejects.toBeInstanceOf(DraftRunFailed);
  await expect(draft("# rules\n")).rejects.toThrow(/not found/);
}

/** A refusal or a turn error can ride inside a zero-exit run: the driver's reader says so. */
async function runErrorThrows(adapter: HarnessAdapter): Promise<void> {
  const draft = await drafterOf(adapter, answering([]), {
    runError: () => "turn failed: rate limited",
  });
  await expect(draft("# rules\n")).rejects.toThrow(/rate limited/);
}

/** A sandbox that refuses to start the run reads as a failed run, not a crash. */
async function refusedStartThrows(adapter: HarnessAdapter): Promise<void> {
  const draft = await drafterOf(adapter, () =>
    Promise.reject(new Error("testbud: refusing to run this eval")),
  );
  // Guards: the refusal becomes the DraftRunFailed the audit catches.
  await expect(draft("# rules\n")).rejects.toBeInstanceOf(DraftRunFailed);
  await expect(draft("# rules\n")).rejects.toThrow(/refusing to run/);
}

/** Control: a clean run still drafts, so the above is not just "always throw". */
async function cleanRunDrafts(adapter: HarnessAdapter): Promise<void> {
  const draft = await drafterOf(
    adapter,
    answering([{ kind: "file", ref: "README.md" }]),
  );
  expect(await draft("# rules\n")).toEqual([
    { kind: "file", ref: "README.md" },
  ]);
}

suite("the draft runs only in the sandbox (vigiles#1158)", {
  "claude-code": (adapter) => {
    it("starts the model in a throwaway folder and HOME, with no host secret", () =>
      draftsInTheSandbox(adapter));
    it("is refused, and starts nothing, on a machine without a sandbox", () =>
      refusedWithoutSandbox(adapter));
    // Outside a testbud runner and with no sandbox wired, the real runner
    // would run on the host: refused instead.
    it("its own runner with no sandbox wired is refused", () =>
      ownRunnerRefused(adapter, /sandbox/));
    it("a non-zero exit throws, not an empty draft", () =>
      nonZeroExitThrows(adapter));
    it("a ZERO exit the driver calls failed throws", () =>
      runErrorThrows(adapter));
    it("a refused start reads as a failed run", () =>
      refusedStartThrows(adapter));
    it("control: a clean run drafts", () => cleanRunDrafts(adapter));
  },
  codex: (adapter) => {
    // A confined run starts the binary testbud drives itself, and this
    // harness's runner starts its own agent with its sandbox bypassed, so the
    // draft is refused whatever opt-out its own evals honour, and no run of
    // it can fail.
    it("is refused naming vigiles#1172: the sandbox cannot start its agent", () =>
      ownRunnerRefused(adapter, /vigiles#1172/));
  },
});
