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
// eslint-disable-next-line local/harness-scope -- only the shape of the fakes below, each overriding the capabilities under test
import { defaultHarnessTestAdapter } from "./adapter-registry.js";
import {
  CAPABILITY_KEYS,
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
  toolApproval: true,
  extensionKinds: ["plugin"],
  replies: true,
});
const ALL_FALSE = withCaps({
  scriptedToolCalls: false,
  toolSelection: false,
  toolApproval: false,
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
      "toolApproval",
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
  // Guards: an adapter that leaves toolApproval out is probed as absent.
  expect(
    probeDrivesBinary(withCaps({ toolApproval: undefined }), "toolApproval"),
  ).toBe(false);
});

test("an undeclared toolApproval must be refused like a declared false", async () => {
  // Guards: undeclared reads as "no", so allowedTools must not reach a run.
  const undeclared = withCaps({ toolApproval: undefined });
  expect(
    await probe(
      undeclared,
      "toolApproval",
      refusing("tool-approval-not-supported"),
    ),
  ).toEqual({ kind: "refused", refusal: "tool-approval-not-supported: no" });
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
    ["toolApproval", "tool-approval-not-supported"],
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

describe("toolApproval declared present", () => {
  const [tool = "", other = ""] = base.dialect.builtinAgentTools;
  const offering = (tools?: readonly string[]): CapabilityRunner =>
    answering({
      modelRequests: [
        { system: "", messages: [], ...(tools === undefined ? {} : { tools }) },
      ],
    }).runner;

  test("proven when approving one tool still offers the others", async () => {
    // Guards: approval is not selection: `allowedTools: [T]` leaves every
    // other built-in in the session.
    const r = await probe(ALL_TRUE, "toolApproval", offering([tool, other]));
    expect(r.kind).toBe("proven");
  });

  test("an approval list that withheld the other built-ins fails", async () => {
    // Guards: a runner that passed allowedTools as a tool selection.
    expectFailed(await probe(ALL_TRUE, "toolApproval", offering([tool])));
  });

  test("a run with no recorded offer, or one that threw, fails", async () => {
    expectFailed(await probe(ALL_TRUE, "toolApproval", offering()));
    expectFailed(await probe(ALL_TRUE, "toolApproval", rejecting("boom")));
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
      skills({ observable: true, items: ["x:vigiles-capability-probe"] }),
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
