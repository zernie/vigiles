/**
 * The capability probes' own logic, on fake runners: every way a declaration
 * and a run can disagree lands in `failed`, and a probe never reads a run it
 * did not get. The real-binary half of each probe runs in
 * `adapter-contract.test.ts`, over every registered adapter.
 */
import { describe, expect, test } from "vitest";
import { omit } from "remeda";

import type { HarnessAdapter, HarnessTestCaps } from "./core/adapter.js";
import type { TestableAdapter } from "./core/harness-test-spec.js";
import type { HarnessTestResult } from "./harness-test.js";
import { WorkspaceRefusalError } from "./core/world-refusal.js";
import type {
  FrontmatterLeniency,
  FrontmatterLoadRules,
} from "./core/frontmatter-read.js";
import type { HookMatcherSubjects } from "./core/matcher-subjects.js";
// eslint-disable-next-line local/harness-scope -- only the shape of the fakes below, each overriding the capabilities under test
import { defaultHarnessTestAdapter } from "./adapter-registry.js";
import { ADAPTERS, adapterForInstructionFile } from "./adapter-registry.js";
import { sharedSuite } from "./testing/harnesses.test-support.js";
import {
  CAPABILITY_KEYS,
  runAdapterConformance,
  experimental_runCapabilityProbe,
  probeDrivesBinary,
  type CapabilityKey,
  type CapabilityProbeResult,
  type CapabilityRunner,
} from "./adapter-conformance.js";

const base: TestableAdapter = defaultHarnessTestAdapter;

const withCaps = (caps: Partial<HarnessTestCaps>): TestableAdapter => ({
  ...base,
  harnessTest: { ...base.harnessTest, ...caps },
});

const ALL_TRUE = withCaps({
  scriptedToolCalls: true,
  toolSelection: true,
  extensionKinds: ["plugin"],
  replies: true,
});
const ALL_FALSE = withCaps({
  scriptedToolCalls: false,
  toolSelection: false,
  extensionKinds: [],
  replies: false,
});

/** A run result with nothing in it, and the fields a case sets. */
function fakeRun(over: Partial<HarnessTestResult> = {}): HarnessTestResult {
  const none = { observable: true as const, items: [] };
  return {
    exitCode: 0,
    stdout: "",
    stderr: "",
    cwd: "",
    home: "",
    subject: { digest: "", extensions: [] },
    loaded: { plugins: none, skills: none, agents: none },
    hooks: { observable: true, declared: [], fired: [] },
    turns: 1,
    toolCalls: [],
    output: "",
    replies: none,
    modelRequests: [],
    subagents: [],
    file: () => null,
    cleanup: () => undefined,
    [Symbol.asyncDispose]: () => Promise.resolve(),
    ...over,
  };
}

/** A runner that answers every spec with `run`, counting cleanups. */
function answering(run: Partial<HarnessTestResult>): {
  readonly runner: CapabilityRunner;
  readonly cleaned: () => number;
} {
  let cleaned = 0;
  const runner: CapabilityRunner = () =>
    Promise.resolve(
      fakeRun({
        cleanup: () => {
          cleaned++;
        },
        ...run,
      }),
    );
  return { runner, cleaned: () => cleaned };
}

const rejecting =
  (e: unknown): CapabilityRunner =>
  () =>
    Promise.reject(e instanceof Error ? e : new Error(String(e)));

const refusing = (kind: string): CapabilityRunner =>
  rejecting(
    new WorkspaceRefusalError(
      { kind: "spec-invalid", issues: [{ kind, path: "", message: "no" }] },
      "runHarnessTest",
    ),
  );

const probe = (
  adapter: HarnessAdapter,
  key: CapabilityKey,
  runner: CapabilityRunner,
): Promise<CapabilityProbeResult> =>
  experimental_runCapabilityProbe(adapter, key, runner);

/** The probe failed, and said why. Which words it used is not the contract. */
const expectFailed = (r: CapabilityProbeResult): void => {
  expect(r.kind).toBe("failed");
  expect(r.kind === "failed" ? r.why : "").not.toBe("");
};

test("every key of the capability record has a probe", () => {
  // Guards: the contract suite loops over CAPABILITY_KEYS; a key missing
  // from it would never be probed on any adapter.
  expect(new Set(CAPABILITY_KEYS)).toEqual(
    new Set([
      "extensionKinds",
      "replies",
      "scriptedToolCalls",
      "toolSelection",
    ]),
  );
});

test("a probe drives the binary only for what it must run", () => {
  for (const key of CAPABILITY_KEYS) {
    expect(probeDrivesBinary(ALL_TRUE, key), key).toBe(true);
  }
  // Guards: a refusal is the runner's, before any spawn; only `replies`
  // reads a real run either way.
  expect(
    CAPABILITY_KEYS.filter((k) => probeDrivesBinary(ALL_FALSE, k)),
  ).toEqual(["replies"]);
  expect(probeDrivesBinary(withCaps({ replies: undefined }), "replies")).toBe(
    false,
  );
});

test("a reference-only adapter has nothing to probe", async () => {
  const refOnly: HarnessAdapter = {
    ...omit(base, [
      "harnessTest",
      "runtime",
      "modelMock",
      "harnessTestDriver",
      "liveDriver",
    ]),
    harnessTesting: false,
  };
  const r = await probe(refOnly, "replies", answering({}).runner);
  expectFailed(r);
});

describe("a capability declared absent must be refused by the runner", () => {
  const cases = [
    ["scriptedToolCalls", "tool-turn-not-supported"],
    ["toolSelection", "tools-not-supported"],
    ["extensionKinds", "extension-not-supported"],
  ] as const;
  for (const [key, kind] of cases) {
    test(`${key}: refused with ${kind}`, async () => {
      expect(await probe(ALL_FALSE, key, refusing(kind))).toEqual({
        kind: "refused",
        refusal: `${kind}: no`,
      });
    });
    test(`${key}: a runner that ran it anyway fails, and its run is removed`, async () => {
      const { runner, cleaned } = answering({});
      const r = await probe(ALL_FALSE, key, runner);
      // Guards: the absent capability reached a run; the probe says so and
      // leaves no run directory behind.
      expectFailed(r);
      expect(cleaned()).toBe(1);
    });
    test(`${key}: another refusal, or another error, is not the named one`, async () => {
      expectFailed(await probe(ALL_FALSE, key, refusing("invalid")));
      expectFailed(await probe(ALL_FALSE, key, rejecting("boom")));
    });
  }
});

describe("scriptedToolCalls declared present", () => {
  const tool = base.dialect.builtinAgentTools[0] ?? "";
  const call = {
    name: tool,
    input: {},
    resultText: "",
    isError: false,
  };

  test("proven by a recorded call over two turns", async () => {
    const { runner } = answering({ toolCalls: [call], turns: 2 });
    expect((await probe(ALL_TRUE, "scriptedToolCalls", runner)).kind).toBe(
      "proven",
    );
  });

  test("a run with no call, or one turn, fails", async () => {
    // Guards: F19's shape: a text-only mock drops the tool turn silently.
    for (const run of [{ turns: 2 }, { toolCalls: [call], turns: 1 }]) {
      const r = await probe(
        ALL_TRUE,
        "scriptedToolCalls",
        answering(run).runner,
      );
      expectFailed(r);
    }
  });

  test("a run that throws fails, naming the error", async () => {
    const r = await probe(
      ALL_TRUE,
      "scriptedToolCalls",
      rejecting("no binary"),
    );
    expectFailed(r);
  });

  test("a dialect with no built-in tool cannot be probed", async () => {
    const bare: TestableAdapter = {
      ...ALL_TRUE,
      dialect: { ...base.dialect, builtinAgentTools: [] },
    };
    for (const key of ["scriptedToolCalls", "toolSelection"] as const) {
      const r = await probe(bare, key, answering({}).runner);
      expect(r.kind, key).toBe("failed");
    }
  });
});

describe("toolSelection declared present", () => {
  const [tool = "", withheld = "", third = ""] = base.dialect.builtinAgentTools;
  const offering = (tools?: readonly string[]): CapabilityRunner =>
    answering({
      modelRequests: [
        { system: "", messages: [], sideChannel: true },
        { system: "", messages: [], ...(tools === undefined ? {} : { tools }) },
      ],
    }).runner;

  test("proven when the agent's request offers the tool and withholds another", async () => {
    expect(await probe(ALL_TRUE, "toolSelection", offering([tool]))).toEqual({
      kind: "proven",
      evidence: `tools: [${tool}] offered ${tool} and no other built-in`,
    });
  });

  test("an offer with one more built-in than the selection fails", async () => {
    // Guards: a selection applied in part: the probed-for tool is withheld,
    // yet another built-in the selection did not name is still offered.
    expect(third).not.toBe("");
    expectFailed(
      await probe(ALL_TRUE, "toolSelection", offering([tool, third])),
    );
  });

  test("a non-built-in tool beside the selection does not count", async () => {
    const r = await probe(
      ALL_TRUE,
      "toolSelection",
      offering([tool, "mcp__x__y"]),
    );
    expect(r.kind).toBe("proven");
  });

  test("an offer that withheld nothing fails", async () => {
    const r = await probe(
      ALL_TRUE,
      "toolSelection",
      offering([tool, withheld]),
    );
    expectFailed(r);
  });

  test("a request with no recorded offer fails, rather than passing unread", async () => {
    const r = await probe(ALL_TRUE, "toolSelection", offering());
    expectFailed(r);
  });
});

describe("extensionKinds declared present", () => {
  const skills = (s: HarnessTestResult["loaded"]["skills"]): CapabilityRunner =>
    answering({ loaded: { ...fakeRun().loaded, skills: s } }).runner;

  test("proven for every declared kind when the fixture's skill loads", async () => {
    const two = withCaps({ extensionKinds: ["plugin", "bundle"] });
    const r = await probe(
      two,
      "extensionKinds",
      skills({ observable: true, items: ["x:testbud-capability-probe"] }),
    );
    expect(r.kind).toBe("proven");
  });

  test("a run that cannot report loaded skills fails", async () => {
    // Guards: G31's shape: a kind declared on a harness whose run shows
    // nothing it loaded.
    const r = await probe(
      ALL_TRUE,
      "extensionKinds",
      skills({ observable: false, harness: "h", why: "plain output" }),
    );
    expectFailed(r);
  });

  test("a run that did not load the fixture's skill fails", async () => {
    const r = await probe(
      ALL_TRUE,
      "extensionKinds",
      skills({ observable: true, items: ["other"] }),
    );
    expectFailed(r);
  });

  test("a layout with no skill surface cannot hold the fixture", async () => {
    const noSkills: TestableAdapter = {
      ...ALL_TRUE,
      layout: {
        ...base.layout,
        surfaces: omit(base.layout.surfaces, ["skill"]),
      },
    };
    const r = await probe(noSkills, "extensionKinds", answering({}).runner);
    expectFailed(r);
  });
});

/** A runner whose run reports `replies`, after a clean one-turn run by default. */
const replying = (
  replies: HarnessTestResult["replies"],
  run: Partial<HarnessTestResult> = {},
): CapabilityRunner => answering({ output: "R_ONE", ...run, replies }).runner;

/** Replies `harness` says it cannot show. */
const hidden = (harness: string): HarnessTestResult["replies"] => ({
  observable: false,
  harness,
  why: "plain output",
});

describe("replies declared or observable", () => {
  test("undeclared fails without a run", async () => {
    // A run that would prove replies, so only the missing declaration fails it.
    const { runner, cleaned } = answering({
      replies: { observable: true, items: ["R_ONE", "R_TWO"] },
    });
    const r = await probe(withCaps({ replies: undefined }), "replies", runner);
    // Guards: undeclared is not "no" and not "yes": the adapter must commit.
    expectFailed(r);
    expect(cleaned()).toBe(0);
  });

  test("declared observable: exactly the two replies, in order", async () => {
    const two = replying({ observable: true, items: ["R_ONE", "R_TWO"] });
    expect((await probe(ALL_TRUE, "replies", two)).kind).toBe("proven");
    // Guards: one reply (the final output alone) or a regression to
    // unobservable both fail on an adapter that declares replies.
    for (const replies of [
      { observable: true as const, items: ["R_TWO"] },
      hidden(base.name),
    ]) {
      const r = await probe(ALL_TRUE, "replies", replying(replies));
      expectFailed(r);
    }
  });

  test("declared observable on an adapter without shell hooks cannot be probed", async () => {
    const noHooks: TestableAdapter = {
      ...omit(ALL_TRUE, ["hookProtocol"]),
      shellHooks: false,
    };
    const r = await probe(noHooks, "replies", answering({}).runner);
    expectFailed(r);
  });
});

describe("replies declared hidden", () => {
  test("declared hidden: refused by the reply check's cannot-tell", async () => {
    const r = await probe(ALL_FALSE, "replies", replying(hidden(base.name)));
    expect(r.kind).toBe("refused");
    expect(r.kind === "refused" ? r.refusal : "").toMatch(
      new RegExp(`^cannot tell .* on ${base.name} `),
    );
  });

  test("declared hidden after a run that never reached the mock fails", async () => {
    // Guards: a binary that answers --version but dies before its first turn
    // also reports unobservable replies; that is not proof of anything.
    for (const run of [
      { exitCode: 1 },
      { turns: 0 },
      { output: "" },
    ] satisfies Partial<HarnessTestResult>[]) {
      const r = await probe(
        ALL_FALSE,
        "replies",
        replying(hidden(base.name), run),
      );
      expectFailed(r);
    }
  });

  test("declared hidden but observable, or another harness's verdict, fails", async () => {
    // Guards: G28's shape: the parser claims replies the adapter says it
    // cannot show.
    const shown = replying({ observable: true, items: ["R_ONE"] });
    expectFailed(await probe(ALL_FALSE, "replies", shown));
    const foreign = replying(hidden("some-other-harness"));
    expectFailed(await probe(ALL_FALSE, "replies", foreign));
  });
});

describe("an AGENTS.md reader declares it shared (#1025)", () => {
  const sharedFailure = (adapter: HarnessAdapter): readonly string[] =>
    runAdapterConformance(adapter).failures.filter((f) =>
      f.includes("sharedPaths"),
    );

  test("every registered adapter passes", () => {
    for (const adapter of ADAPTERS)
      expect(sharedFailure(adapter), adapter.name).toEqual([]);
  });

  test("an adapter reading AGENTS.md without declaring it is reported", () => {
    const reader = adapterForInstructionFile("AGENTS.md");
    if (reader === undefined) throw new Error("no AGENTS.md reader");
    const undeclared: HarnessAdapter = {
      ...reader,
      layout: omit(reader.layout, ["sharedPaths"]),
    };
    // Guards: an undeclared AGENTS.md lets an AGENTS.md-only repo pick this harness alone.
    expect(sharedFailure(undeclared)).toHaveLength(1);
  });
});

const canaryFailures = (adapter: HarnessAdapter): readonly string[] =>
  runAdapterConformance(adapter).failures.filter((f) => f.includes("canary"));

sharedSuite(
  "a hook protocol's canary table names only real events",
  (adapter) => {
    test("the registered adapter passes", () => {
      expect(canaryFailures(adapter)).toEqual([]);
    });

    test("a canary event the dialect does not have is reported", () => {
      const protocol = adapter.hookProtocol;
      const table = protocol.canary;
      if (table === undefined)
        throw new Error(`${adapter.name} hook protocol has no canary table`);
      const broken: HarnessAdapter = {
        ...adapter,
        hookProtocol: {
          ...protocol,
          canary: { ...table, stopEvents: ["NoSuchEvent"] },
        },
      };
      // Guards: a table naming an event the harness never fires is caught.
      expect(canaryFailures(broken)).toEqual([
        'hookProtocol.canary names "NoSuchEvent", which is not in dialect.hookEvents',
      ]);
    });
  },
);

const frontmatterLoadFailures = (adapter: HarnessAdapter): readonly string[] =>
  runAdapterConformance(adapter).failures.filter((f) =>
    f.startsWith("dialect.experimental_frontmatterLoad"),
  );

sharedSuite(
  "a dialect's frontmatter leniency names what it relaxes and its evidence (#1108)",
  (adapter) => {
    test("the registered adapter passes", () => {
      expect(frontmatterLoadFailures(adapter)).toEqual([]);
    });

    test("an empty, unknown, repeated or unsourced leniency is reported", () => {
      const withLoad = (load: FrontmatterLoadRules): HarnessAdapter => ({
        ...adapter,
        dialect: { ...adapter.dialect, experimental_frontmatterLoad: load },
      });
      // A JavaScript-authored dialect reaches the kit without the type's
      // help: its list can hold a name the type would refuse.
      const fromJavaScript: FrontmatterLeniency[] = ["quote-plain-value"];
      Reflect.set(fromJavaScript, 0, "anything-goes");
      const unknownName: FrontmatterLoadRules = {
        kind: "retry",
        leniencies: fromJavaScript,
        capturedFrom: "probe",
      };
      // Guards: a retry with nothing to relax would quiet every broken block.
      expect(
        frontmatterLoadFailures(
          withLoad({ kind: "retry", leniencies: [], capturedFrom: "probe" }),
        ),
      ).toHaveLength(1);
      // Guards: a JavaScript dialect naming a rewrite the reader lacks is caught.
      expect(frontmatterLoadFailures(withLoad(unknownName))).toHaveLength(1);
      // Guards: a leniency listed twice is caught.
      expect(
        frontmatterLoadFailures(
          withLoad({
            kind: "retry",
            leniencies: ["quote-plain-value", "quote-plain-value"],
            capturedFrom: "probe",
          }),
        ),
      ).toHaveLength(1);
      // Guards: a claim about the harness without its evidence is caught.
      expect(
        frontmatterLoadFailures(
          withLoad({
            kind: "retry",
            leniencies: ["quote-plain-value"],
            capturedFrom: " ",
          }),
        ),
      ).toHaveLength(1);
      // Guards: strict needs no evidence: it claims nothing is read.
      expect(frontmatterLoadFailures(withLoad({ kind: "strict" }))).toEqual([]);
    });
  },
);

const matcherSubjectFailures = (adapter: HarnessAdapter): readonly string[] =>
  runAdapterConformance(adapter).failures.filter((f) =>
    f.startsWith("dialect.experimental_hookMatcherSubjects"),
  );

sharedSuite(
  "a dialect's hook matcher subjects name real events and real sources (#1124)",
  (adapter) => {
    test("the registered adapter passes", () => {
      expect(matcherSubjectFailures(adapter)).toEqual([]);
    });

    test("an unknown event, an empty or repeated source list, or no evidence is reported", () => {
      const withTable = (
        events: HookMatcherSubjects["events"],
        capturedFrom = "docs",
      ): HarnessAdapter => ({
        ...adapter,
        dialect: {
          ...adapter.dialect,
          experimental_hookMatcherSubjects: { events, capturedFrom },
        },
      });
      // Guards: a row for an event the harness never fires is caught.
      expect(
        matcherSubjectFailures(
          withTable({ NoSuchEvent: { kind: "tool-name" } }),
        ),
      ).toHaveLength(1);
      const [event = ""] = adapter.dialect.hookEvents;
      // Guards: a source event with nothing to match would call every matcher dead.
      expect(
        matcherSubjectFailures(
          withTable({ [event]: { kind: "source", values: [] } }),
        ),
      ).toHaveLength(1);
      // Guards: a source listed twice is caught.
      expect(
        matcherSubjectFailures(
          withTable({ [event]: { kind: "source", values: ["a", "a"] } }),
        ),
      ).toHaveLength(1);
      // Guards: a claim about the harness without its evidence is caught.
      expect(
        matcherSubjectFailures(
          withTable({ [event]: { kind: "tool-name" } }, " "),
        ),
      ).toHaveLength(1);
    });
  },
);
