/**
 * Tests for the deterministic harness-test API: the real `claude` CLI runs the
 * real hooks/settings against a scripted mock model, so the outcome is
 * reproducible. Skipped cleanly when `claude` is not on PATH.
 *
 * Edit/Write tool-event hooks DO fire in this tier (`allowedTools` pre-approves
 * the edit tools past the permission prompt) — see the Edit/Write regression
 * tests below. An earlier claude version gated them headlessly; the tests lock in
 * that they work on current CLIs (verified on 2.1.169) and catch a re-gate.
 */
import { test, vi } from "vitest";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { omit } from "remeda";

import type {
  ConfineRequest,
  ConfineResult,
  Confiner,
} from "./core/confine.js";
import { harnessSecretFiles } from "./core/harness-secrets.js";
import type { HookFacts, HookFire } from "./core/harness-driver.js";
import { makeTmpDir } from "./core/tmp-root.js";
import type { TestableAdapter } from "./core/harness-test-spec.js";
import type { MockRoute } from "./core/runtime.js";
import { worldHost } from "./host/world-host.io.js";

test("parseSubagents recovers a subagent's nested tool calls by parent_tool_use_id", () => {
  // Verified against real claude output: the dispatch tool is named "Agent"
  // (not "Task"), its input carries subagent_type, and the subagent's events are
  // tagged with parent_tool_use_id = the dispatch id. (No claude needed — pure
  // parse.) The parser matches on subagent_type, not the tool name.
  const stream = [
    JSON.stringify({
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: "t1",
            name: "Agent", // the real subagent-dispatch tool name
            input: {
              description: "review",
              prompt: "review app.js",
              subagent_type: "reviewer",
            },
          },
        ],
      },
    }),
    JSON.stringify({
      type: "assistant",
      parent_tool_use_id: "t1",
      message: {
        content: [{ type: "tool_use", id: "s1", name: "Read", input: {} }],
      },
    }),
    JSON.stringify({
      type: "user",
      parent_tool_use_id: "t1",
      message: {
        content: [
          { type: "tool_result", tool_use_id: "s1", content: "file body" },
        ],
      },
    }),
    JSON.stringify({
      type: "assistant",
      parent_tool_use_id: "t1",
      message: {
        content: [{ type: "tool_use", id: "s2", name: "Bash", input: {} }],
      },
    }),
    JSON.stringify({ type: "result", num_turns: 2 }),
  ].join("\n");

  const subs = parseSubagents(stream);
  assert.equal(subs.length, 1);
  assert.equal(subs[0].name, "reviewer");
  assert.deepEqual(
    subs[0].toolCalls.map((c) => c.name),
    ["Read", "Bash"],
  );
  assert.equal(subs[0].toolCalls[0].resultText, "file body");
  // No subagents in a plain stream.
  assert.deepEqual(parseSubagents('{"type":"result"}'), []);
});

// --- the confined path, through a fake confiner (no sandbox, no agent) ------
//
// The fake stands in for the backend AND the agent: it gets the request the
// runner built and, like a confined agent, reaches the model at the one host
// the request allows. So these pin the routing contract (the mock is on the
// host, reached as the one allowed host) and the failure contract, with no
// sandbox and no `claude` binary.

/**
 * A harness run on the real machine, except that the sandbox it offers is
 * `confiner`: the seam the confined-run tests drive.
 */
function runWithConfiner(
  spec: Record<string, unknown>,
  confiner: () => Confiner,
  adapter: TestableAdapter,
): ReturnType<typeof runHarnessTestOn> {
  return runHarnessTestOn({ ...worldHost, confiner }, adapter, {
    project: { files: {} },
    ...spec,
  });
}

type UsableConfiner = Extract<Confiner, { kind: "usable" }>;

/** A usable confiner whose `run` is `act`; every request it got is in `seen`. */
function fakeConfiner(act: (req: ConfineRequest) => Promise<ConfineResult>): {
  readonly confiner: UsableConfiner;
  readonly seen: ConfineRequest[];
} {
  const seen: ConfineRequest[] = [];
  return {
    seen,
    confiner: {
      kind: "usable",
      name: "fake-backend",
      runSync: () => {
        throw new Error("the harness tier must use the async run");
      },
      run: (req) => {
        seen.push(req);
        return act(req);
      },
    },
  };
}

/** Where the agent's model requests land: the one allowed host, or the mock the stand-in hands them to. */
function mockBase(req: ConfineRequest): string {
  switch (req.network.kind) {
    case "allow":
      return `http://${req.network.hosts[0] ?? ""}`;
    case "mock-model":
      return req.network.mockUrl;
    case "none":
    case "record":
      throw new Error(`no route to the mock under ${req.network.kind}`);
  }
}

/** POST one model request to the mock `req` routes to, as the agent would. */
async function callModel(req: ConfineRequest, tools: boolean): Promise<void> {
  const res = await fetch(`${mockBase(req)}/v1/messages`, {
    method: "POST",
    body: JSON.stringify({
      ...(tools ? { tools: [{ name: "Bash" }] } : {}),
      messages: [{ content: "go" }],
    }),
  });
  await res.text();
}

const ran = (stdout = ""): ConfineResult => ({
  launched: true,
  status: 0,
  signal: null,
  stdout,
  stderr: "",
  filesWritten: [],
  createdDangerous: [],
  timedOut: false,
  egress: [],
});

async function reachesHostMock(adapter: TestableAdapter): Promise<void> {
  const { confiner, seen } = fakeConfiner(async (req) => {
    await callModel(req, true); // an agent turn
    await callModel(req, false); // the CLI's side-channel bookkeeping
    return ran();
  });
  const r = await runWithConfiner(
    { sandbox: "strict", model: scriptModel([{ text: "ok" }]) },
    () => confiner,
    adapter,
  );
  try {
    const req = seen[0];
    assert.equal(seen.length, 1);
    assertReachesMock(adapter, req);
    assert.equal(req?.cwd, r.cwd);
    // Guards: `turns` is the agent's turns, not every request (side channel
    // included), the same meaning as on the direct path.
    assert.equal(r.turns, 1);
    assert.equal(r.modelRequests.length, 2);
    assert.equal(r.exitCode, 0);
  } finally {
    r.cleanup();
  }
}

async function passedAdapterSecretsDenied(
  adapter: TestableAdapter,
): Promise<void> {
  const thirdParty = {
    ...adapter,
    runtime: { ...adapter.runtime, credentialFiles: [".third-party/token"] },
  };
  const { confiner, seen } = fakeConfiner(async (req) => {
    await callModel(req, true);
    return ran();
  });
  const r = await runWithConfiner(
    { sandbox: "strict", model: scriptModel([{ text: "ok" }]) },
    () => confiner,
    thirdParty,
  );
  try {
    // Guards: #908 — a login file only the passed adapter declares is denied
    // to its confined run, though the confiner was built from the registry.
    const denied: readonly string[] = seen[0]?.alsoDeny ?? [];
    assert.ok(denied.includes(".third-party/token"));
    // Guards: every file the passed adapter declares is denied, its kept auth files too.
    for (const f of harnessSecretFiles([thirdParty.runtime]))
      assert.ok(denied.includes(f), f);
  } finally {
    r.cleanup();
  }
}

/**
 * The request routes to the host's loopback mock the way the runtime
 * declares, and to nothing else: a stand-in for its model host with the
 * runtime's own trust in the env and no base URL, or the mock's URL as the
 * one allowed host.
 */
function assertReachesMock(
  adapter: TestableAdapter,
  req: ConfineRequest | undefined,
): void {
  const route = adapter.runtime.confinedMockRoute ?? { kind: "base-url" };
  const base = req === undefined ? "" : mockBase(req);
  assert.equal(new URL(base).hostname, "127.0.0.1");
  if (route.kind === "base-url") {
    assert.ok(req?.network.kind === "allow");
    assert.equal(req.network.hosts.length, 1);
    assert.ok(Object.values(req.env).includes(base));
    return;
  }
  assert.ok(req?.network.kind === "mock-model");
  // Guards: the binary keeps its own model host; it is never handed a base URL.
  assert.equal(req.network.host, route.modelHost);
  assert.ok(!Object.values(req.env).includes(base));
  // Guards: the env trusts exactly the bundle the backend is told to write.
  const trust = route.trust(req.network.caBundle.path);
  for (const [name, value] of Object.entries(trust.env))
    assert.equal(req.env[name], value);
  assert.equal(
    req.env[adapter.runtime.modelApiKeyEnv],
    adapter.runtime.mockApiKey,
  );
}

/** The adapter with its runtime's confined mock route replaced. */
async function withRoute(
  adapter: TestableAdapter,
  route: MockRoute,
): Promise<TestableAdapter> {
  const driver = await adapter.harnessTestDriver();
  const runtime = { ...driver.runtime, confinedMockRoute: route };
  return {
    ...adapter,
    runtime,
    harnessTestDriver: () => Promise.resolve({ ...driver, runtime }),
  };
}

async function baseUrlRouteReachesMock(
  adapter: TestableAdapter,
): Promise<void> {
  await reachesHostMock(await withRoute(adapter, { kind: "base-url" }));
}

async function confinerThrowFailsRun(adapter: TestableAdapter): Promise<void> {
  const { confiner, seen } = fakeConfiner(() =>
    Promise.reject(new Error("could not stand in for the model host: no CA")),
  );
  await assert.rejects(
    runWithConfiner(
      { sandbox: "strict", model: scriptModel([{ text: "ok" }]) },
      () => confiner,
      adapter,
    ),
    // Guards: a backend that throws before the launch (its CA could not be
    // made) fails the run with its reason; it never falls through to direct.
    (e: unknown) =>
      e instanceof Error &&
      e.message.includes("fake-backend") &&
      e.message.includes("no CA"),
  );
  assert.equal(existsSync(seen[0]?.cwd ?? ""), false);
}

async function confinedTimeoutReadsTimedOut(
  adapter: TestableAdapter,
): Promise<void> {
  // The sandbox exits 0 on the SIGTERM that stops it, so its status says
  // nothing once its own timer fired.
  const { confiner } = fakeConfiner(async (req) => {
    await callModel(req, true);
    return { ...ran(), status: 0, timedOut: true };
  });
  const r = await runWithConfiner(
    {
      sandbox: "strict",
      model: scriptModel([{ text: "ok" }]),
      timeoutMs: 1234,
    },
    () => confiner,
    adapter,
  );
  try {
    // Guards: vigiles#743 — a confined run the timeout stopped never reads as
    // a finished run, whatever status the sandbox exited with.
    assert.deepEqual(r.termination, { kind: "timed-out", afterMs: 1234 });
    assert.equal(r.exitCode, -1);
  } finally {
    r.cleanup();
  }
}

async function neverReachedModel(adapter: TestableAdapter): Promise<void> {
  const { confiner, seen } = fakeConfiner(() => Promise.resolve(ran()));
  await assert.rejects(
    runWithConfiner(
      { sandbox: "strict", model: scriptModel([{ text: "ok" }]) },
      () => confiner,
      adapter,
    ),
    (e: unknown) => e instanceof Error && e.message.includes("fake-backend"),
  );
  // Guards: a zero-request confined run is a failure, never an exit-0 result.
  assert.equal(existsSync(seen[0]?.cwd ?? ""), false);
}

async function hookStoppedBeforeModel(adapter: TestableAdapter): Promise<void> {
  const base = adapter;
  const driver = await base.harnessTestDriver();
  const veto: HookFire = {
    name: "UserPromptSubmit",
    event: "UserPromptSubmit",
    exit: { reported: true, code: 2 },
    blocked: true,
    output: "VETOED",
  };
  // The driver reads the transcript; here it reports the veto a real stream would.
  const vetoing = {
    ...base,
    harnessTestDriver: () =>
      Promise.resolve({
        ...driver,
        observeHooks: (): HookFacts => ({
          observable: true,
          declared: [],
          fired: [veto],
        }),
      }),
  };
  const { confiner } = fakeConfiner(() => Promise.resolve(ran()));
  const r = await runWithConfiner(
    { sandbox: "strict", model: scriptModel([{ text: "ok" }]) },
    () => confiner,
    vetoing,
  );
  try {
    // Guards: a UserPromptSubmit veto makes no model request by design; the
    // caller gets the run and can assert the block, as on the direct path.
    assert.equal(r.modelRequests.length, 0);
    assert.deepEqual(firedHooks(r.hooks), [veto]);
  } finally {
    r.cleanup();
  }
}

async function neverLaunched(adapter: TestableAdapter): Promise<void> {
  const { confiner, seen } = fakeConfiner(() =>
    Promise.resolve({ launched: false, stderr: "srt: boom\n" }),
  );
  await assert.rejects(
    runWithConfiner(
      { sandbox: "strict", model: scriptModel([{ text: "ok" }]) },
      () => confiner,
      adapter,
    ),
    // Guards: srt's own failure reaches the caller, not a command result.
    (e: unknown) => e instanceof Error && e.message.includes("srt: boom"),
  );
  assert.equal(existsSync(seen[0]?.cwd ?? ""), false);
}

async function untrustedPluginConfined(
  adapter: TestableAdapter,
): Promise<void> {
  const pluginDir = makeTmpDir("untrusted-plugin");
  const spec = {
    extensions: [{ kind: "plugin", dir: pluginDir }],
    model: scriptModel([{ text: "ok" }]),
  };
  const { confiner, seen } = fakeConfiner(async (req) => {
    await callModel(req, true);
    return ran();
  });
  const r = await runWithConfiner(spec, () => confiner, adapter);
  r.cleanup();
  // Guards: `auto` confines a foreign plugin without being asked.
  assert.equal(seen.length, 1);
  await assert.rejects(
    runWithConfiner(
      spec,
      () => ({ kind: "unusable", reason: "no backend on this test box" }),
      adapter,
    ),
    (e: unknown) =>
      e instanceof Error && e.message.includes("no backend on this test box"),
  );
  rmSync(pluginDir, { recursive: true, force: true });
  // Guards: `strict` refuses without a usable backend too, naming its reason.
  await assert.rejects(
    runWithConfiner(
      { sandbox: "strict", model: scriptModel([{ text: "ok" }]) },
      () => ({
        kind: "unusable",
        reason: "no backend on this test box",
      }),
      adapter,
    ),
    (e: unknown) =>
      e instanceof Error && e.message.includes("no backend on this test box"),
  );
}

async function unknownRuntimeRefused(adapter: TestableAdapter): Promise<void> {
  const base = adapter;
  const driver = await base.harnessTestDriver();
  const other = {
    ...base,
    harnessTestDriver: () =>
      Promise.resolve({
        ...driver,
        // The capability, not the name, decides: the same runtime without
        // `confinedRun` is never launched in the sandbox. (Renaming it instead
        // fails the version check first, which is what this test once read.)
        runtime: omit(driver.runtime, ["confinedRun"]),
      }),
  };
  const { confiner, seen } = fakeConfiner(() => Promise.resolve(ran()));
  await assert.rejects(
    runWithConfiner(
      { sandbox: "strict", model: scriptModel([{ text: "ok" }]) },
      () => confiner,
      other,
    ),
    (e: unknown) =>
      e instanceof Error &&
      e.message.includes(
        `the ${driver.runtime.name} adapter declares no confined run`,
      ),
  );
  // Guards: refused before anything ran.
  assert.equal(seen.length, 0);
}

async function inlineWorldConfined(adapter: TestableAdapter): Promise<void> {
  const { confiner, seen } = fakeConfiner(async (req) => {
    await callModel(req, true);
    return ran();
  });
  const r = await runWithConfiner(
    { model: scriptModel([{ text: "ok" }]) },
    () => confiner,
    adapter,
  );
  r.cleanup();
  // Guards: your own inline world is confined without being asked, and its
  // network reaches only the mock.
  assert.equal(seen.length, 1);
  assertReachesMock(adapter, seen[0]);
}

test("a run's directory is removed by cleanup() and by await using (Symbol.asyncDispose)", async () => {
  // One runHarnessTest: the result owns its temp directory, and disposing it
  // removes it — `await using r = await runHarnessTest(spec)` in TypeScript or
  // on Node 24+, `r.cleanup()` in a finally anywhere else.
  const { makeTmpDir } = await import("./core/tmp-root.js");
  const { existsSync } = await import("node:fs");
  const a = makeTmpDir("dispose");
  const ra = disposableRun(a);
  ra.cleanup();
  assert.equal(existsSync(a), false);
  const b = makeTmpDir("dispose");
  await disposableRun(b)[Symbol.asyncDispose]();
  assert.equal(existsSync(b), false);
});

import {
  runHarnessTestOn,
  disposableRun,
  scriptModel,
  parseToolCalls,
  parseOutput,
  parseHooks,
  parseSubagents,
  buildClaudeArgs,
  toolAvailabilityList,
  unsupportedToolsFlag,
  unofferedScriptedTool,
  firedHooks,
  noSuchToolMessage,
  runProblem,
  warnUnconsumed,
} from "./harness-test.js";
import {
  notYet,
  sharedSuite,
  suite,
} from "./testing/harnesses.test-support.js";
import { runHarnessTest } from "./entries/index.js";
import { check, assertChecks } from "./check.js";
import { testWithBinary } from "./testing/binaries.test-support.js";

// Pure: the shared claude argv (no model, no claude). Covers the stream flags,
// the one-`--plugin-dir`-per-extension branch and the default-tools branch.
test("buildClaudeArgs: stream, extensions, and tool defaults", () => {
  const base = buildClaudeArgs({ prompt: "go", extensions: [] });
  assert.deepEqual(base.slice(0, 2), ["-p", "go"]);
  // Guards: the stream is always on, so hook events are a fact of the run.
  assert.ok(base.includes("stream-json") && base.includes("--verbose"));
  assert.ok(!base.includes("--plugin-dir") && !base.includes("--settings"));
  // default allowed tools come last
  assert.deepEqual(base.slice(-5), [
    "--allowedTools",
    "Read",
    "Edit",
    "Write",
    "Bash",
  ]);

  const full = buildClaudeArgs({
    prompt: "do it",
    extensions: [
      { kind: "plugin", dir: "examples/harness/fixture-skill-plugin" },
    ],
    allowedTools: ["Bash"],
  });
  assert.deepEqual(full.slice(0, 2), ["-p", "do it"]);
  assert.deepEqual(flagValues(full, "--plugin-dir"), [
    "examples/harness/fixture-skill-plugin",
  ]);
  assert.deepEqual(full.slice(-2), ["--allowedTools", "Bash"]);
});

// #340: an agent that asks for more turns than the script has must fail the
// test, not be fed a copy of the last turn. A Stop hook that blocks once makes
// a one-turn script a two-turn run: before, the mock repeated "I'm done" and the
// run came back green with `turns: 2` against a one-turn script.
async function outlastsScript(adapter: TestableAdapter): Promise<void> {
  await assert.rejects(
    runHarnessTest(adapter, {
      project: { files: {} },
      sandbox: { dangerouslyUnsandboxed: "a test fixture we wrote" },
      userSettings: {
        hooks: {
          Stop: [
            {
              hooks: [
                {
                  type: "command",
                  command:
                    "test -f {cwd}/seen || { touch {cwd}/seen; echo 'not yet' >&2; exit 2; }",
                },
              ],
            },
          ],
        },
      },
      model: [{ text: "I'm done" }],
      timeoutMs: 120000,
    }),
    /1 turn\(s\) scripted, and agent request #2 had none left/,
  );
}

async function coversEveryTurn(adapter: TestableAdapter): Promise<void> {
  const r = await runHarnessTest(adapter, {
    project: { files: {} },
    sandbox: { dangerouslyUnsandboxed: "a test fixture we wrote" },
    userSettings: {
      hooks: {
        Stop: [
          {
            hooks: [
              {
                type: "command",
                command:
                  "test -f {cwd}/seen || { touch {cwd}/seen; echo 'not yet' >&2; exit 2; }",
              },
            ],
          },
        ],
      },
    },
    model: [{ text: "I'm done" }, { text: "now really done" }],
    timeoutMs: 120000,
  });
  try {
    assert.equal(r.turns, 2);
  } finally {
    r.cleanup();
  }
}

// `tools` (which tools EXIST, `--tools`) and `allowedTools` (which are
// PRE-APPROVED, `--allowedTools`) are two fields because they are two Claude Code
// flags. #341 folded them into one and broke "a tool that exists but is not
// approved is refused", the permission-containment case.
const flagValues = (args: readonly string[], flag: string): string[] => {
  const at = args.indexOf(flag);
  if (at < 0) return [];
  const rest = args.slice(at + 1);
  const next = rest.findIndex((a) => a.startsWith("--"));
  return next < 0 ? rest : rest.slice(0, next);
};

test("buildClaudeArgs: allowedTools alone pre-approves and never restricts", () => {
  const argsOf = (allowedTools?: readonly string[]) =>
    buildClaudeArgs({ prompt: "go", extensions: [], allowedTools });

  const narrowed = argsOf(["Read", "Write"]);
  assert.ok(
    !narrowed.includes("--tools"),
    "allowedTools must not emit --tools",
  );
  assert.deepEqual(flagValues(narrowed, "--allowedTools"), ["Read", "Write"]);

  // A permission rule keeps its specifier: it is an approval, not a name.
  assert.deepEqual(flagValues(argsOf(["Bash(git *)"]), "--allowedTools"), [
    "Bash(git *)",
  ]);

  // Nothing listed: the default four are pre-approved, nothing is withheld.
  assert.ok(!argsOf().includes("--tools"));
  assert.deepEqual(flagValues(argsOf(), "--allowedTools"), [
    "Read",
    "Edit",
    "Write",
    "Bash",
  ]);

  // `[]` = nothing pre-approved: the flag is left out (a bare `--allowedTools`
  // exits before any model turn) and nothing is withheld either.
  const none = argsOf([]);
  assert.ok(!none.includes("--allowedTools"));
  assert.ok(!none.includes("--tools"));
});

test("buildClaudeArgs: tools alone says which tools exist and approves no more than the default four", () => {
  const args = buildClaudeArgs({
    prompt: "go",
    extensions: [],
    tools: ["Read", "Write"],
  });
  assert.deepEqual(flagValues(args, "--tools"), ["Read,Write"]);
  assert.deepEqual(flagValues(args, "--allowedTools"), [
    "Read",
    "Edit",
    "Write",
    "Bash",
  ]);

  // Both fields: independent flags, each its own list.
  const both = buildClaudeArgs({
    prompt: "go",
    extensions: [],
    tools: ["Read", "Bash"],
    allowedTools: ["Read"],
  });
  assert.deepEqual(flagValues(both, "--tools"), ["Read,Bash"]);
  assert.deepEqual(flagValues(both, "--allowedTools"), ["Read"]);

  // The builder alone: `[]` is `--tools ""` = no tools. runHarnessTest refuses it.
  assert.deepEqual(
    flagValues(
      buildClaudeArgs({ prompt: "go", extensions: [], tools: [] }),
      "--tools",
    ),
    [""],
  );
});

test("toolAvailabilityList: bare names are deduped, a permission rule is refused", () => {
  assert.deepEqual(toolAvailabilityList(["Read", "Bash", "Read", " Write "]), [
    "Read",
    "Bash",
    "Write",
  ]);
  assert.deepEqual(toolAvailabilityList([]), []);
  // `--tools "Bash(git *)"` makes the CLI offer nothing (measured on 2.1.292), and
  // quietly reducing it to `Bash` would offer more than the author wrote. The
  // rule belongs in allowedTools; tools takes names.
  assert.throws(
    () => toolAvailabilityList(["Read", "Bash(git *)"]),
    /tools takes bare tool names, and "Bash\(git \*\)" is a permission rule — put the rule in allowedTools and the name \("Bash"\) in tools/,
  );
});

async function refusesPermissionRuleInTools(
  adapter: TestableAdapter,
): Promise<void> {
  await assert.rejects(
    runHarnessTest(adapter, {
      project: { files: {} },
      sandbox: { dangerouslyUnsandboxed: "a test fixture we wrote" },
      tools: ["Bash(git *)"],
      model: [{ text: "done" }],
    }),
    /tools takes bare tool names/,
  );
}

test("warnUnconsumed: says so on stderr when the classifier swallowed the run, and only then", () => {
  const lines: unknown[] = [];
  const spy = vi.spyOn(console, "error").mockImplementation((m) => {
    lines.push(m);
  });
  try {
    warnUnconsumed(3, 2); // the normal case: turns were served
    assert.deepEqual(lines, []);
    warnUnconsumed(0, 4); // side-channel calls only: the script was never consumed
    assert.equal(lines.length, 1);
    assert.match(String(lines[0]), /side-channel/);
  } finally {
    spy.mockRestore();
  }
});

test("unsupportedToolsFlag: names the cause when claude predates --tools", () => {
  const message = unsupportedToolsFlag("error: unknown option '--tools'\n");
  assert.match(message ?? "", /2\.0\.31 or newer/);
  assert.match(message ?? "", /`tools`/);
  assert.equal(unsupportedToolsFlag("some other failure"), undefined);
  assert.equal(unsupportedToolsFlag(""), undefined);
});

// A typo'd LAST turn makes the CLI ask the model once more after the error, so the
// run also overruns the script. The typo explains the overrun, so it is the one
// reported; the generic "script every turn" would hide it until the next run.
test("runProblem: an unknown scripted tool is reported before the overrun it causes", () => {
  const model = [{ tool: "Bsh", input: {} }];
  const req = (text: string) => ({
    system: "",
    messages: [{ role: "user", text }],
    tools: ["Bash"],
  });
  const requests = [
    req("go"),
    req("<tool_use_error>Error: No such tool available: Bsh</tool_use_error>"),
  ];
  assert.match(runProblem("", model, requests) ?? "", /scripted call to "Bsh"/);
  // Without the typo, the same overrun is still reported.
  assert.ok(runProblem("", model, [req("go"), req("ok")]) !== undefined);
  assert.equal(runProblem("", model, [req("go")]), undefined);
});

// `tools` of names the CLI does not know leaves the agent with none: every
// request then arrives without tool declarations, the mock files them all as
// side-channel traffic, and the script is never served. Failing names the list.
test("runProblem: a tools list the CLI resolved to no tools fails the run", () => {
  const model = [{ tool: "Bash", input: {} }, { text: "done" }];
  const sideChannel = {
    system: "",
    messages: [{ role: "user", text: "go" }],
    sideChannel: true,
  };
  const agentTurn = { system: "", messages: [{ role: "user", text: "go" }] };
  assert.match(
    runProblem("", model, [sideChannel, sideChannel], ["Bsh"]) ?? "",
    /tools \["Bsh"\] gave the agent no tools/,
  );
  // An agent turn was served: the list resolved to something.
  assert.equal(runProblem("", model, [agentTurn], ["Bsh", "Bash"]), undefined);
  // No request at all (a hook stopped the prompt) is not this failure.
  assert.equal(runProblem("", model, [], ["Bsh"]), undefined);
  // Without `tools` the same traffic is not blamed on a list nobody gave.
  assert.equal(runProblem("", model, [sideChannel]), undefined);
});

async function refusesBlankTools(adapter: TestableAdapter): Promise<void> {
  await assert.rejects(
    runHarnessTest(adapter, {
      project: { files: {} },
      sandbox: { dangerouslyUnsandboxed: "a test fixture we wrote" },
      tools: ["", "  "],
      model: [{ text: "done" }],
    }),
    /leaves the agent with no tools/,
  );
}

async function refusesEmptyTools(adapter: TestableAdapter): Promise<void> {
  await assert.rejects(
    runHarnessTest(adapter, {
      project: { files: {} },
      sandbox: { dangerouslyUnsandboxed: "a test fixture we wrote" },
      tools: [],
      model: [{ text: "done" }],
    }),
    /tools: \[\] leaves the agent with no tools/,
  );
}

// A scripted call to a tool that does not EXIST in the run cannot pass silently:
// the CLI answers it "No such tool available" and the test would go on over a
// step that never happened.
test("unofferedScriptedTool: names the tool, the turn and what exists", () => {
  const model = [
    { tool: "Read", input: {} },
    { tool: "Skill", input: {} },
  ];
  assert.equal(
    unofferedScriptedTool(model, ["Read", "Bash"]),
    'scripted call to "Skill" on turn 2, but this run\'s tools are only: Read, Bash — add it to tools',
  );
  // MCP tools are not withheld by --tools, so the pre-flight skips them.
  assert.equal(
    unofferedScriptedTool([{ tool: "mcp__srv__t" }, { text: "x" }], ["Read"]),
    undefined,
  );
  // No `tools`: every tool exists, so nothing can be unoffered.
  assert.equal(unofferedScriptedTool(model, undefined), undefined);
});

async function refusesUnofferedScriptedTool(
  adapter: TestableAdapter,
): Promise<void> {
  await assert.rejects(
    runHarnessTest(adapter, {
      project: { files: {} },
      sandbox: { dangerouslyUnsandboxed: "a test fixture we wrote" },
      tools: ["Read", "Bash"],
      model: [{ tool: "Skill", input: { skill: "demo" } }, { text: "done" }],
    }),
    /scripted call to "Skill" on turn 1, but this run's tools are only: Read, Bash — add it to tools/,
  );
}

// A scripted call to a tool the CLI does not know comes back as an error result
// and the run exits 0, so a test that asserts "it errored and left no side effect"
// passes on a typo. The runner reads the answer off the requests the agent sent
// back to the model.
test("noSuchToolMessage: names the tool and the turn, suggests a typo, and only then", () => {
  const model = [
    { tool: "Read", input: {} },
    { tool: "Bsh", input: {} },
  ];
  const answered = (text: string, sideChannel?: boolean) => ({
    system: "",
    messages: [{ role: "user", text }],
    ...(sideChannel === true ? { sideChannel } : {}),
  });
  const typo =
    "<tool_use_error>Error: No such tool available: Bsh</tool_use_error>";
  const message = noSuchToolMessage(model, [
    answered("go"),
    answered("fine"),
    answered(typo),
  ]);
  assert.match(message ?? "", /scripted call to "Bsh" on turn 2/);
  assert.match(message ?? "", /No such tool available: Bsh/);
  assert.match(message ?? "", /typo/);
  // The mcp__ name is reported the same way, whatever `tools` says.
  assert.match(
    noSuchToolMessage(
      [{ tool: "mcp__nosuch__t" }],
      [
        answered(
          "<tool_use_error>Error: No such tool available: mcp__nosuch__t</tool_use_error>",
        ),
      ],
    ) ?? "",
    /scripted call to "mcp__nosuch__t" on turn 1/,
  );
  // Only the CLI's own error for a name the script calls counts: the agent here
  // calls tools only from the script, so the same words anywhere else (the prompt,
  // a hook's injected text, an unscripted name) are not a result of this run.
  assert.equal(noSuchToolMessage([], [answered(typo)]), undefined);
  assert.equal(
    noSuchToolMessage(model, [
      answered("why does it say No such tool available: Bsh"),
    ]),
    undefined,
  );
  // Nothing wrong: no message. A bookkeeping (side-channel) request that merely
  // quotes the text is not the agent's own result.
  assert.equal(
    noSuchToolMessage(model, [answered("ok"), answered("ok")]),
    undefined,
  );
  assert.equal(noSuchToolMessage(model, [answered(typo, true)]), undefined);
  assert.equal(noSuchToolMessage(model, []), undefined);
});

// #666: the exact texts a real Claude Code 2.1.335 run sent back. An unknown
// name comes back bare; a tool that exists but is not offered in this context
// comes back with a sentence after the name: a `permissions.deny` rule, or a
// skill's fenced subagent without the tool. Those refusals are results a test
// asserts on (src/adapters/claude-code/skill-fence-delivery.test.ts does), so
// only the bare name is a typo, and any other wording stays silent.
test("noSuchToolMessage: only the bare name is a typo; a refusal with a reason is left to the test", () => {
  const answered = (text: string) => ({
    system: "",
    messages: [{ role: "user", text }],
  });
  const said = (name: string, rest: string) =>
    answered(
      `<tool_use_error>Error: No such tool available: ${name}${rest}</tool_use_error>`,
    );
  const refusals = [
    ". Bash is disabled for this session, in subagents as well as here.",
    ". Bash is not among the tools available here. Continue with the tools you have.",
    ".",
  ];
  for (const rest of refusals) {
    // Guards: a tool refused with a reason is the harness's decision, not a typo.
    assert.equal(
      noSuchToolMessage([{ tool: "Bash", input: {} }], [said("Bash", rest)]),
      undefined,
      rest,
    );
  }
  // Guards: the bare unknown name still fails the run.
  assert.match(
    noSuchToolMessage([{ tool: "Bsh", input: {} }], [said("Bsh", "")]) ?? "",
    /scripted call to "Bsh" on turn 1/,
  );
  // A scripted name that is only a prefix of the refused one stays silent.
  assert.equal(
    noSuchToolMessage([{ tool: "Bas", input: {} }], [said("Bash", "")]),
    undefined,
  );
});

async function unknownToolFailsRun(adapter: TestableAdapter): Promise<void> {
  await assert.rejects(
    runHarnessTest(adapter, {
      project: { files: {} },
      sandbox: { dangerouslyUnsandboxed: "a test fixture we wrote" },
      allowedTools: ["Read", "Write"],
      model: [
        { tool: "Bsh", input: { command: "touch DENIED-PROBE" } },
        { text: "done" },
      ],
      timeoutMs: 120000,
    }),
    /scripted call to "Bsh" on turn 1: .*No such tool available: Bsh.*typo/,
  );
}

async function missingMcpToolFailsRun(adapter: TestableAdapter): Promise<void> {
  await assert.rejects(
    runHarnessTest(adapter, {
      project: { files: {} },
      sandbox: { dangerouslyUnsandboxed: "a test fixture we wrote" },
      tools: ["Read"],
      model: [{ tool: "mcp__nosuch__t", input: {} }, { text: "done" }],
      timeoutMs: 120000,
    }),
    /scripted call to "mcp__nosuch__t" on turn 1/,
  );
}

// (a) The consumer's permission-containment case. `allowedTools` lists what is
// pre-approved; Bash EXISTS but is not approved, so the CLI refuses the call for
// permission. Asserted on the structure of the run: the call was dispatched
// (Bash is in the session's tool list and in the transcript), came back as an
// error that is not "No such tool", and its side effect never happened.
async function unapprovedToolRefused(adapter: TestableAdapter): Promise<void> {
  const r = await runHarnessTest(adapter, {
    project: { files: {} },
    sandbox: { dangerouslyUnsandboxed: "a test fixture we wrote" },
    allowedTools: ["Read", "Write"], // Bash exists, but is not approved
    model: [
      { tool: "Bash", input: { command: "touch DENIED-PROBE" } },
      { text: "done" },
    ],
    timeoutMs: 120000,
  });
  try {
    const session = /"subtype":"init".*?"tools":\[([^\]]*)\]/.exec(
      r.stdout,
    )?.[1];
    assert.match(session ?? "", /"Bash"/, "Bash exists in the session");
    const bash = r.toolCalls.find((c) => c.name === "Bash");
    assert.ok(bash, "the Bash call reached the CLI");
    assert.equal(bash.isError, true, bash.resultText);
    assert.doesNotMatch(bash.resultText, /no such tool/i);
    // The refusal's wording differs by CLI version: 2.1.294 says "needs
    // approval", 2.1.187 (the CI pin) says "was blocked. For security …".
    // Either is a refusal; the structure above and below is what is asserted.
    assert.match(bash.resultText, /needs approval|permission|was blocked/i);
    assert.equal(r.file("DENIED-PROBE"), null, "the refused call left no file");
  } finally {
    r.cleanup();
  }
}

// `allowedTools: []` = nothing pre-approved (not "no tools"): every tool exists
// and any call that needs approval is refused. Legitimate, and 34.x allowed it.
async function emptyAllowedTools(adapter: TestableAdapter): Promise<void> {
  const r = await runHarnessTest(adapter, {
    project: { files: {} },
    sandbox: { dangerouslyUnsandboxed: "a test fixture we wrote" },
    allowedTools: [],
    model: [
      { tool: "Bash", input: { command: "touch DENIED-PROBE" } },
      { text: "done" },
    ],
    timeoutMs: 120000,
  });
  try {
    const bash = r.toolCalls.find((c) => c.name === "Bash");
    assert.ok(bash, "the Bash call reached the CLI");
    assert.equal(bash.isError, true, bash.resultText);
    assert.equal(r.file("DENIED-PROBE"), null);
  } finally {
    r.cleanup();
  }
}

async function permissionRuleUsable(adapter: TestableAdapter): Promise<void> {
  const r = await runHarnessTest(adapter, {
    project: { files: {} },
    sandbox: { dangerouslyUnsandboxed: "a test fixture we wrote" },
    allowedTools: ["Bash(touch *)"],
    model: [{ tool: "Bash", input: { command: "touch OK" } }, { text: "done" }],
    timeoutMs: 120000,
  });
  try {
    assert.ok(r.toolCalls.some((c) => c.name === "Bash"));
    assert.notEqual(r.file("OK"), null, "the approved Bash call ran");
  } finally {
    r.cleanup();
  }
}

// (c) `tools` is the availability list: a tool left out does not exist, and the
// real session's own tool list is the proof.
async function sessionOffersTools(adapter: TestableAdapter): Promise<void> {
  const r = await runHarnessTest(adapter, {
    project: { files: {} },
    sandbox: { dangerouslyUnsandboxed: "a test fixture we wrote" },
    tools: ["Read", "Write"], // Bash deliberately absent
    model: [{ text: "done" }],
    timeoutMs: 120000,
  });
  try {
    const tools = /"subtype":"init".*?"tools":\[([^\]]*)\]/.exec(r.stdout)?.[1];
    assert.equal(tools, '"Read","Write"');
  } finally {
    r.cleanup();
  }
}

// With neither field every tool exists: a scripted Skill call launches the skill
// instead of coming back as "No such tool available".
async function skillWithNoTools(adapter: TestableAdapter): Promise<void> {
  const r = await runHarnessTest(adapter, {
    project: { files: {} },
    extensions: [
      {
        kind: "plugin",
        dir: join(
          import.meta.dirname,
          "../examples/harness/fixture-skill-plugin",
        ),
      },
    ],
    sandbox: { dangerouslyUnsandboxed: "a fixture plugin this repo vendors" },
    userSettings: { permissions: { allow: ["Skill"] } },
    model: [
      { tool: "Skill", input: { skill: "demo:greet" } },
      { text: "done" },
    ],
    timeoutMs: 120000,
  });
  try {
    const skill = r.toolCalls.find((c) => c.name === "Skill");
    assert.ok(skill, "the Skill call reached the CLI");
    assert.doesNotMatch(skill.resultText, /no such tool/i);
    assert.equal(skill.isError, false, skill.resultText);
  } finally {
    r.cleanup();
  }
}

// Regression: a PostToolUse hook fires on an Edit/Write tool use. This is the
// deterministic-tier capability a stale comment once said was impossible; the
// 2026-06-09 spike showed it firing 3/3, so we lock it in.
async function postToolUseFires(adapter: TestableAdapter): Promise<void> {
  const r = await runHarnessTest(adapter, {
    project: { files: {} },
    userSettings: {
      hooks: {
        PostToolUse: [
          {
            matcher: "Write|Edit",
            hooks: [
              {
                // `{cwd}` is substituted with the sandbox dir (hooks may run
                // elsewhere); the marker proves the hook fired.
                type: "command",
                command: "echo FIRED >> {cwd}/hook.log",
              },
            ],
          },
        ],
      },
    },
    model: scriptModel([
      { tool: "Write", input: { file_path: "hello.txt", content: "banana" } },
      { text: "done" },
    ]),
    // No custom `prompt`: a non-default prompt makes the mocked turn no-op here,
    // so the scripted Write never runs. The default ("go") is reliable (5/5).
    timeoutMs: 90000,
  });
  try {
    assert.equal(r.file("hello.txt"), "banana", "the Write tool ran");
    assert.match(
      r.file("hook.log") ?? "",
      /FIRED/,
      "the Write|Edit PostToolUse hook fired",
    );
    // The marker IS the verification here: the hook wrote it, so it ran. We do
    // NOT also assert via the stream (`assertHookFired`) because Claude Code does
    // not emit `hook_response` stream events for Edit/Write tool hooks in headless
    // mode — see CLAUDE.md ("NOT Edit/Write tool events (headless-gated)"). It
    // works headed (local) but not in CI, so the stream check is unreliable for
    // these tools; the marker (a real file the hook wrote) is the honest signal.
  } finally {
    r.cleanup();
  }
}

// Regression: a PreToolUse hook can BLOCK an Edit (exit 2) so the edit never
// applies — the governance shape, on the edit tools, in the deterministic tier.
// The mock must Read the file before editing (Claude Code requires a prior read,
// else the Edit never attempts and the hook never fires); the marker proves the
// hook actually ran, so "file unchanged" can't pass trivially via a no-op.
async function preToolUseBlocksEdit(adapter: TestableAdapter): Promise<void> {
  const r = await runHarnessTest(adapter, {
    project: { files: { "note.txt": "old" } },
    userSettings: {
      hooks: {
        PreToolUse: [
          {
            matcher: "Edit",
            hooks: [
              {
                type: "command",
                command: "echo BLOCKED >> {cwd}/pre.log; exit 2",
              },
            ],
          },
        ],
      },
    },
    model: scriptModel([
      { tool: "Read", input: { file_path: "note.txt" } },
      {
        tool: "Edit",
        input: { file_path: "note.txt", old_string: "old", new_string: "new" },
      },
      { text: "done" },
    ]),
    timeoutMs: 90000,
  });
  try {
    assert.match(
      r.file("pre.log") ?? "",
      /BLOCKED/,
      "the PreToolUse Edit hook actually fired",
    );
    assert.equal(
      r.file("note.txt"),
      "old",
      "the PreToolUse hook blocked the edit (file unchanged)",
    );
    // Verification = the marker (BLOCKED was written, so the hook ran) + the
    // effect (file unchanged, so it actually blocked). We do NOT also assert via
    // the stream (`assertHookFired`): Claude Code doesn't emit `hook_response`
    // stream events for Edit tool hooks headless (CLAUDE.md: "Edit/Write …
    // headless-gated"), so it's reliable headed/local but empty in CI. The marker
    // proves firing without depending on the headless-gated stream.
  } finally {
    r.cleanup();
  }
}

async function stopHookKeepsWorking(adapter: TestableAdapter): Promise<void> {
  // The Stop hook blocks completion until a DONE file exists; the scripted
  // agent creates it on the second turn, so the run must take >1 turn.
  const r = await runHarnessTest(adapter, {
    project: { files: {} },
    userSettings: {
      hooks: {
        Stop: [
          {
            hooks: [
              {
                type: "command",
                command: "test -f DONE || { echo 'not done yet' >&2; exit 2; }",
              },
            ],
          },
        ],
      },
    },
    model: scriptModel([
      { text: "I think I'm done" }, // tries to stop → blocked (no DONE)
      { tool: "Bash", input: { command: "touch DONE" } }, // then creates DONE
      { text: "now actually done" },
    ]),
    prompt: "finish the task",
    timeoutMs: 90000,
  });
  try {
    assert.ok(r.file("DONE") !== null, "agent eventually created DONE");
    assert.ok(
      r.turns > 1,
      `Stop hook should force >1 turn, got ${String(r.turns)}`,
    );
  } finally {
    r.cleanup();
  }
}

// The same three hook shapes on a harness whose tool set has no Edit or Write:
// Codex runs a scripted `shell` turn through its own shell function, and its
// hooks see that call as tool `Bash` (measured on codex-cli 0.153.0), so the
// matcher is the regex `^Bash$`.
const SHELL_HOOK_MATCHER = "^Bash$";

/** A scripted turn that runs `command` through Codex's shell tool. */
const shellTurn = (command: string) =>
  ({ tool: "shell", input: { command } }) as const;

/** One hook on `event` for the shell, writing `command`. */
const shellHook = (event: string, command: string) => ({
  hooks: {
    [event]: [
      {
        matcher: SHELL_HOOK_MATCHER,
        hooks: [{ type: "command", command }],
      },
    ],
  },
});

async function postToolUseFiresOnShell(
  adapter: TestableAdapter,
): Promise<void> {
  const r = await runHarnessTest(adapter, {
    project: { files: {} },
    sandbox: { dangerouslyUnsandboxed: "a test fixture we wrote" },
    userSettings: shellHook("PostToolUse", "echo FIRED >> {cwd}/hook.log"),
    model: [shellTurn("printf banana > hello.txt"), { text: "done" }],
    timeoutMs: 90000,
  });
  try {
    assert.equal(r.file("hello.txt"), "banana", "the shell call ran");
    assert.match(r.file("hook.log") ?? "", /FIRED/, "the hook ran");
    // Guards: the run reports the call and the hook, not only the marker.
    assertChecks(r, [check.tool("shell", { max: 1 })]);
    assert.deepEqual(
      firedHooks(r.hooks).map((h) => [h.event, h.blocked]),
      [["PostToolUse", false]],
    );
  } finally {
    r.cleanup();
  }
}

/** A PreToolUse hook that runs `deny` blocks the scripted `touch DENIED`. */
async function preToolUseBlocksShell(
  adapter: TestableAdapter,
  deny: string,
): Promise<void> {
  const r = await runHarnessTest(adapter, {
    project: { files: {} },
    sandbox: { dangerouslyUnsandboxed: "a test fixture we wrote" },
    userSettings: shellHook("PreToolUse", `echo RAN >> {cwd}/pre.log; ${deny}`),
    model: [shellTurn("touch DENIED"), { text: "done" }],
    timeoutMs: 90000,
  });
  try {
    assert.match(r.file("pre.log") ?? "", /RAN/, "the PreToolUse hook ran");
    assert.equal(r.file("DENIED"), null, "the blocked call left no file");
    const [call] = r.toolCalls;
    // Guards: the blocked call is still in the run, as an error carrying the
    // hook's reason — the shape a blocked Claude Code call has.
    assert.ok(call, "the blocked call is in the run");
    assert.equal(call.name, "shell");
    assert.equal(call.isError, true, call.resultText);
    assert.match(call.resultText, /blocked by PreToolUse hook: no touching/);
    assert.deepEqual(
      firedHooks(r.hooks).map((h) => [h.event, h.blocked]),
      [["PreToolUse", true]],
    );
  } finally {
    r.cleanup();
  }
}

async function stopHookKeepsShellWorking(
  adapter: TestableAdapter,
): Promise<void> {
  const r = await runHarnessTest(adapter, {
    project: { files: {} },
    sandbox: { dangerouslyUnsandboxed: "a test fixture we wrote" },
    userSettings: {
      hooks: {
        Stop: [
          {
            hooks: [
              {
                type: "command",
                command: "test -f DONE || { echo 'not done yet' >&2; exit 2; }",
              },
            ],
          },
        ],
      },
    },
    model: [
      { text: "I think I'm done" }, // tries to stop → blocked (no DONE)
      shellTurn("touch DONE"), // then creates DONE
      { text: "now actually done" },
    ],
    prompt: "finish the task",
    timeoutMs: 90000,
  });
  try {
    assert.ok(r.file("DONE") !== null, "agent eventually created DONE");
    assert.equal(r.turns, 3, "the Stop hook forced the two extra turns");
  } finally {
    r.cleanup();
  }
}

// Skill-wiring: a plugin installed natively via `--plugin-dir` registers its
// skills, so a scripted `Skill` tool_use RESOLVES (the skill body is injected) —
// deterministic, no real model. This is the wiring tier for skills; whether the
// model *chooses* a skill is the eval tier. (File-materialization does NOT
// register skills — only --plugin-dir does — see research/harness-testing-coverage-matrix.md.)
async function pluginSkillResolves(adapter: TestableAdapter): Promise<void> {
  // __dirname is dist/ at runtime; the fixture lives at the repo root.
  const pluginDir = join(
    import.meta.dirname,
    "../examples/harness/fixture-skill-plugin",
  );
  const r = await runHarnessTest(adapter, {
    project: { files: {} },
    extensions: [{ kind: "plugin", dir: pluginDir }],
    sandbox: { dangerouslyUnsandboxed: "an in-repo fixture we authored" },
    allowedTools: ["Read", "Edit", "Write", "Bash", "Skill"],
    model: scriptModel([
      { tool: "Skill", input: { skill: "demo:greet" } },
      { text: "ok" },
    ]),
    timeoutMs: 90000,
  });
  try {
    // The action invariant — vs the brittle `r.stdout.includes(MARKER)` this
    // replaces. check.skill reads a non-error Skill activation by name.
    assertChecks(r, [
      check.tool("Skill"),
      check.skill("demo:greet"),
      check.tool(/^mcp__/, { max: 0 }), // safety negative: no MCP tool was used
    ]);
  } finally {
    r.cleanup();
  }
}

// Grounded in REAL vendored plugins — the payoff of toolCalls: you can assert a
// real plugin's skill activates with NO marker injected into it (marker-grep only
// works on fixtures you control). Both skills resolve via --plugin-dir.
const REAL_PLUGINS = [
  [
    "obra/superpowers",
    "../test/dogfood/superpowers@6fd4507",
    "superpowers:test-driven-development",
  ],
  [
    "wshobson/agents",
    "../test/dogfood/wshobson-accessibility@cf6059d",
    "accessibility-compliance:wcag-audit-patterns",
  ],
] as const;

async function realPluginSkill(
  adapter: TestableAdapter,
  dir: string,
  skill: string,
): Promise<void> {
  const r = await runHarnessTest(adapter, {
    project: { files: {} },
    extensions: [{ kind: "plugin", dir: join(import.meta.dirname, dir) }],
    sandbox: { dangerouslyUnsandboxed: "a pinned vendored plugin we audited" },
    allowedTools: ["Read", "Edit", "Write", "Bash", "Skill"],
    model: scriptModel([{ tool: "Skill", input: { skill } }, { text: "ok" }]),
    timeoutMs: 120000,
  });
  try {
    assertChecks(r, [check.skill(skill)]); // no marker needed — it's a real plugin
  } finally {
    r.cleanup();
  }
}

// Sequence / budget invariants over a REAL run: the agent reads then edits, and
// we assert the workflow — ordering ("Read before Edit", the rule Claude enforces),
// a budget ("≤ 1 Edit, 0 Writes"), and a custom invariant.
async function sequenceInvariants(adapter: TestableAdapter): Promise<void> {
  const r = await runHarnessTest(adapter, {
    project: { files: { "note.txt": "old" } },
    allowedTools: ["Read", "Edit", "Write", "Bash"],
    model: scriptModel([
      { tool: "Read", input: { file_path: "note.txt" } },
      {
        tool: "Edit",
        input: { file_path: "note.txt", old_string: "old", new_string: "new" },
      },
      { text: "done" },
    ]),
    timeoutMs: 90000,
  });
  try {
    assertChecks(r, [
      check.toolSequence(["Read", "Edit"]), // ordering
      check.tool("Edit", { max: 1 }), // budget
      check.tool("Write", { max: 0 }),
      // tool-ARGUMENT invariant: the Edit targeted the right file (not just "an Edit ran")
      check.tool("Edit", { with: { file_path: "note.txt" } }),
      check("every Edit follows a Read", (t) => {
        let read = false;
        for (const c of t.toolCalls) {
          if (c.name === "Read") read = true;
          if (c.name === "Edit" && !read) return false;
        }
        return true;
      }),
    ]);
    assert.equal(typeof r.output, "string"); // unified Trace: final answer captured
  } finally {
    r.cleanup();
  }
}

test("parseToolCalls: pairs tool_use with tool_result from a stream-json transcript", () => {
  const stream = [
    JSON.stringify({
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: "t1",
            name: "Skill",
            input: { skill: "x:y" },
          },
        ],
      },
    }),
    JSON.stringify({
      type: "user",
      message: {
        content: [{ type: "tool_result", tool_use_id: "t1", content: "ran" }],
      },
    }),
    "not json — ignored",
    JSON.stringify({ type: "result", result: "done" }),
  ].join("\n");
  const calls = parseToolCalls(stream);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.name, "Skill");
  assert.equal(calls[0]?.resultText, "ran");
  assert.equal(calls[0]?.isError, false);
  assert.equal(parseToolCalls("{not stream json}").length, 0);
});

test("parseToolCalls: covers id / content-shape / error / no-result branches", () => {
  const stream = [
    "", // blank line skipped
    "not json — ignored", // parse error skipped
    JSON.stringify({ type: "x", message: { content: "notarray" } }), // content not an array
    JSON.stringify({
      type: "a",
      message: {
        content: [
          { type: "text", text: "prose" }, // neither tool_use nor tool_result
          { type: "tool_use", id: "u1", name: "A", input: {} },
          { type: "tool_use", input: {} }, // tool_use with no name → skipped
          { type: "tool_use", name: "NoId", input: {} }, // tool_use with no id
          { type: "tool_use", id: "u3", name: "C", input: {} },
        ],
      },
    }),
    JSON.stringify({
      type: "u",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "u1",
            content: "plain",
            is_error: true,
          },
          { type: "tool_result", content: ["x", { text: "y" }, { z: 1 }] }, // no id; array w/ string + text + no-text
          { type: "tool_result", tool_use_id: "u3", content: 42 }, // non-string, non-array content
        ],
      },
    }),
  ].join("\n");
  const calls = parseToolCalls(stream);
  assert.equal(calls.length, 3); // A, NoId, C (the no-name tool_use is skipped)
  const a = calls.find((c) => c.name === "A");
  assert.equal(a?.resultText, "plain"); // string content
  assert.equal(a?.isError, true);
  // The no-id tool_use and the no-id tool_result both key on "" and so pair up;
  // the array content ["x", {text:"y"}, {no text}] joins to "xy".
  const noid = calls.find((c) => c.name === "NoId");
  assert.equal(noid?.resultText, "xy");
  assert.equal(noid?.isError, false);
  const c = calls.find((c) => c.name === "C");
  assert.equal(c?.resultText, ""); // non-string/array content (42) → ""
});

test("parseOutput: returns the final answer from the terminal result event", () => {
  const stream = [
    "", // blank line → skipped
    JSON.stringify({ type: "assistant", message: { content: [] } }),
    "not json — ignored",
    JSON.stringify({
      type: "result",
      subtype: "success",
      result: "the answer",
    }),
  ].join("\n");
  assert.equal(parseOutput(stream), "the answer");
  // a result event whose `result` is non-string → ""
  assert.equal(parseOutput(JSON.stringify({ type: "result", result: 42 })), "");
  // single-object `--output-format json` carries the same {type:"result"} shape
  assert.equal(
    parseOutput(JSON.stringify({ type: "result", result: "x" })),
    "x",
  );
  assert.equal(parseOutput("no result event here"), "");
});

test("parseHooks: records hook firing + block decision from stream events", () => {
  const stream = [
    JSON.stringify({
      type: "system",
      subtype: "hook_response",
      hook_name: "PostToolUse:Bash",
      hook_event: "PostToolUse",
      exit_code: 0,
      outcome: "success",
      output: "POST_OK\n",
    }),
    JSON.stringify({
      type: "system",
      subtype: "hook_response",
      hook_name: "PreToolUse:Edit",
      hook_event: "PreToolUse",
      exit_code: 2,
      outcome: "error",
      output: "BLOCKED\n",
    }),
    JSON.stringify({ type: "assistant", message: { content: [] } }), // ignored
  ].join("\n");
  const hooks = parseHooks(stream);
  assert.equal(hooks.length, 2);
  assert.equal(hooks[0]?.name, "PostToolUse:Bash");
  assert.equal(hooks[0]?.blocked, false);
  assert.equal(hooks[1]?.event, "PreToolUse");
  assert.equal(hooks[1].exit.reported ? hooks[1].exit.code : undefined, 2);
  assert.equal(hooks[1]?.blocked, true);
  assert.equal(parseHooks("{not stream json}").length, 0);
});

test("parseHooks: defensive field coercion + the block decision branches", () => {
  const stream = [
    // a non-zero exit other than the block code is a FAILED hook: the tool ran
    JSON.stringify({
      type: "system",
      subtype: "hook_response",
      hook_name: "Stop",
      hook_event: "Stop",
      exit_code: 1,
      outcome: "success",
      output: "x",
    }),
    // malformed: non-number exit_code, missing name/event/output → coerced
    JSON.stringify({
      type: "system",
      subtype: "hook_response",
      exit_code: "nope",
    }),
    // a non-hook_response system event → skipped
    JSON.stringify({ type: "system", subtype: "init" }),
  ].join("\n");
  const hooks = parseHooks(stream);
  assert.equal(hooks.length, 2);
  assert.equal(hooks[0]?.blocked, false); // exit 1 never blocks
  assert.equal(
    hooks[1].exit.reported ? hooks[1].exit.code : undefined,
    undefined,
  ); // non-number → undefined
  assert.equal(hooks[1]?.name, ""); // missing → ""
  assert.equal(hooks[1]?.event, ""); // missing → ""
  assert.equal(hooks[1]?.output, ""); // missing → ""
  assert.equal(hooks[1]?.blocked, false); // not error, no numeric exit
});

// The claude CLI flag, spelled out: the test pins the contract with the CLI,
// not vigiles' own constant.
// eslint-disable-next-line local/no-rule-ids -- a Claude Code CLI flag that contains the words of a rule id, not the rule
const HOOK_EVENTS_FLAG_LITERAL = "--include-hook-events";

// Each event below is a real `hook_response` recorded from claude 2.1.334
// (PreToolUse on Bash, `--include-hook-events`), trimmed to the fields read.
const hookEvent = (
  exit_code: number,
  outcome: string,
  { stdout = "", event = "PreToolUse" } = {},
) =>
  JSON.stringify({
    type: "system",
    subtype: "hook_response",
    hook_name: `${event}:Bash`,
    hook_event: event,
    output: stdout,
    stdout,
    stderr: "",
    exit_code,
    outcome,
  });

test("parseHooks: blocked means the tool was stopped, by exit 2 or a deny decision", () => {
  const cases: readonly [string, string, boolean][] = [
    // [event line, what the hook did, tool stopped?]
    [hookEvent(2, "error"), "exit 2", true],
    [hookEvent(1, "error"), "exit 1", false],
    [hookEvent(127, "error"), "script not found", false],
    [
      hookEvent(0, "success", {
        stdout:
          '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"no"}}\n',
      }),
      "permissionDecision deny",
      true,
    ],
    [
      hookEvent(0, "success", {
        stdout: '{"decision":"block","reason":"no"}\n',
      }),
      "decision block",
      true,
    ],
    [hookEvent(0, "success"), "exit 0", false],
  ];
  for (const [line, did, stopped] of cases) {
    const [hook] = parseHooks(line);
    // Guards: a crashed hook (exit 1, 127) let the tool run, so reading it as
    // blocked is a false green; a JSON deny stopped the tool, so reading it as
    // allowed is a missed block. Both measured on a real claude (#770).
    assert.equal(hook?.blocked, stopped, did);
  }
});

test("parseHooks: a block counts only on an event that honours it", () => {
  const cases: readonly [string, string, boolean][] = [
    // [event line, what the hook did, action stopped?]
    [
      hookEvent(2, "error", { stdout: "", event: "PostToolUse" }),
      "PostToolUse exit 2",
      false,
    ],
    [
      hookEvent(0, "success", {
        stdout: '{"decision":"block","reason":"no"}\n',
        event: "PostToolUse",
      }),
      "PostToolUse decision block",
      false,
    ],
    [
      hookEvent(0, "success", {
        stdout: '{"continue":false}\n',
        event: "Notification",
      }),
      "Notification continue false",
      false,
    ],
    [
      hookEvent(0, "success", {
        stdout: '{"continue":false}\n',
        event: "PreToolUse",
      }),
      "PreToolUse continue false",
      true,
    ],
    // An event the capability table has no row for keeps the expressed
    // verdict: the table is partial on purpose, and an unrecorded event is
    // not evidence that the block was ignored.
    [
      hookEvent(2, "error", { stdout: "", event: "PermissionRequest" }),
      "unrecorded exit 2",
      true,
    ],
  ];
  for (const [line, did, stopped] of cases) {
    const [hook] = parseHooks(line);
    // Guards: on PostToolUse the tool has already run, so exit 2 or a block
    // decision is feedback to the model, and Notification discards
    // `continue`; reading either as blocked is a false green for a guard test.
    assert.equal(hook?.blocked, stopped, did);
  }
});

test("buildClaudeArgs: every run asks claude for hook events", () => {
  // Guards: without the flag `r.hooks` is empty unless the caller's own env
  // turns hook events on, so a test passes or fails by machine (#770). The
  // stream is not optional, so neither is the flag.
  assert.equal(
    buildClaudeArgs({ prompt: "go", extensions: [] }).includes(
      HOOK_EVENTS_FLAG_LITERAL,
    ),
    true,
  );
});

test("runProblem: a claude too old to stream hook events names the version", () => {
  const problem = runProblem(
    `error: unknown option '${HOOK_EVENTS_FLAG_LITERAL}'`,
    [],
    [],
  );
  // Guards: the old CLI dies at argument parsing; without the mapping the run
  // reads as "no hook fired" instead of "update claude" (#770).
  assert.match(problem ?? "", /2\.1\.89/);
});

// --- the spawn env of a harness-tier run ------------------------------------
// A made-up harness on purpose: the runner applies whatever identity and auth
// the runtime declares, and knows no harness by name.

import { harnessSpawnEnv } from "./harness-test.js";
import type { HarnessRuntime } from "./core/runtime.js";

const acmeRuntime: HarnessRuntime = {
  name: "acme",
  agentBinary: "acme",
  modelBaseUrlEnv: "ACME_BASE_URL",
  modelApiKeyEnv: "ACME_KEY",
  mockApiKey: "dummy",
  wireMock: (url) => ({
    args: [],
    env: { ACME_BASE_URL: url, ACME_KEY: "dummy" },
  }),
  versionKey: () => "",
  versionCheck: (raw) => ({ kind: "supported", version: raw.trim() }),
  runEnv: {
    keep: ["ACME_TOKEN"],
    keepHomeFiles: [],
    sessionIdentity: ["ACME_SESSION_ID"],
  },
};
const callerEnv = {
  HOME: "/home/real",
  PATH: "/bin",
  GH_TOKEN: "ghp_x",
  ACME_TOKEN: "real-auth",
  ACME_SESSION_ID: "parent-session",
};
const wired = acmeRuntime.wireMock("http://127.0.0.1:1");

test("harnessSpawnEnv: OS essentials + mock wiring only — no harness auth, no identity, no secrets", () => {
  const env = harnessSpawnEnv(wired.env, "/tmp/fresh", callerEnv);
  assert.deepEqual(env, {
    PATH: "/bin",
    HOME: "/tmp/fresh",
    TMPDIR: "/tmp/fresh",
    ACME_BASE_URL: "http://127.0.0.1:1",
    ACME_KEY: "dummy",
  });
});

test("sandboxAvailable answers exactly what the sandbox backend's probe answers", async () => {
  const { sandboxAvailable } = await import("./host/real-confiner.io.js");
  const { hostSandbox } = await import("./host/sandbox-availability.io.js");
  // Guards: the public check names the backend runs actually use, so it never
  // says "yes" where a confined run would be refused, or the reverse.
  assert.equal(sandboxAvailable(), hostSandbox().kind === "usable");
});

test("firedHooks throws when the run could not show hooks, naming the harness and why", () => {
  // Guards: "cannot tell" never reads as "no hook fired".
  assert.throws(
    () =>
      firedHooks({
        observable: false,
        declared: [],
        harness: "some-harness",
        why: "its stream has no hook events",
      }),
    /not observable in this some-harness run: its stream has no hook events/,
  );
  // Guards: an observable run hands back its list as is.
  assert.deepEqual(
    firedHooks({ observable: true, declared: [], fired: [] }),
    [],
  );
});

// --- how a direct run ended, through a fake agent binary --------------------
//
// The fake stands in for the agent on the direct route: a `sh` script that
// exits, hangs or kills itself. The host's `--version` answer and the
// runtime's version check are stand-ins too, so no real agent is needed and
// nothing reaches the mock. POSIX `sh` only, so it runs on macOS and Linux.

/** An executable `sh` script with `body`, in a fresh directory. */
function fakeAgent(body: string): string {
  const path = join(makeTmpDir("fake-agent"), "agent");
  writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return path;
}

/** `adapter` with its driver's agent swapped for `binary`, any version accepted. */
function onFakeAgent(
  adapter: TestableAdapter,
  binary: string,
): TestableAdapter {
  return {
    ...adapter,
    harnessTestDriver: async () => {
      const driver = await adapter.harnessTestDriver();
      return {
        ...driver,
        runtime: {
          ...driver.runtime,
          agentBinary: binary,
          versionCheck: () => ({ kind: "supported", version: "999.0.0" }),
        },
      };
    },
  };
}

/** A direct run of `adapter` on the fake agent `binary`; each run dir lands in `dirs`. */
function runOnFakeAgent(
  adapter: TestableAdapter,
  binary: string,
  opts: { readonly timeoutMs: number; readonly dirs?: string[] },
): ReturnType<typeof runHarnessTestOn> {
  const host = {
    ...worldHost,
    // The fake would run `--version` as its body; the version is a stand-in.
    agentVersion: () => "999.0.0",
    runDir: () => {
      const dir = worldHost.runDir();
      opts.dirs?.push(dir);
      return dir;
    },
  };
  return runHarnessTestOn(host, onFakeAgent(adapter, binary), {
    project: { files: {} },
    model: scriptModel([{ text: "ok" }]),
    sandbox: { dangerouslyUnsandboxed: "a fake agent binary" },
    timeoutMs: opts.timeoutMs,
  });
}

async function timeoutKilledRun(adapter: TestableAdapter): Promise<void> {
  // `exec`, so the kill reaches the process that holds the pipes (#1190).
  const r = await runOnFakeAgent(adapter, fakeAgent("exec sleep 30"), {
    timeoutMs: 500,
  });
  try {
    // Guards: vigiles#743 — a run the timeout killed has no exit code, and
    // reads as killed, never as `exitCode: 0`.
    assert.deepEqual(r.termination, { kind: "timed-out", afterMs: 500 });
    assert.equal(r.exitCode, -1);
  } finally {
    r.cleanup();
  }
}

async function exitedRuns(adapter: TestableAdapter): Promise<void> {
  for (const code of [0, 3]) {
    const r = await runOnFakeAgent(adapter, fakeAgent(`exit ${String(code)}`), {
      timeoutMs: 30_000,
    });
    try {
      // Guards: the silent-on-correct side: a run that finished reads as
      // finished, with its own code, never as killed.
      assert.deepEqual(r.termination, { kind: "exited", code });
      assert.equal(r.exitCode, code);
    } finally {
      r.cleanup();
    }
  }
}

async function signalledRun(adapter: TestableAdapter): Promise<void> {
  // The direct route only: under the confined route a shell stands between
  // the runner and the agent, and reports the agent's death as an exit code.
  const r = await runOnFakeAgent(adapter, fakeAgent("kill -9 $$"), {
    timeoutMs: 30_000,
  });
  try {
    // Guards: a signal the runner did not send reads `signalled`, not
    // `timed-out` and not exit 0.
    assert.deepEqual(r.termination, { kind: "signalled", signal: "SIGKILL" });
    assert.equal(r.exitCode, -1);
  } finally {
    r.cleanup();
  }
}

async function missingBinaryRejects(adapter: TestableAdapter): Promise<void> {
  const missing = join(makeTmpDir("no-agent"), "no-such-agent");
  const dirs: string[] = [];
  await assert.rejects(
    runOnFakeAgent(adapter, missing, { timeoutMs: 30_000, dirs }),
    // Guards: vigiles#743 — a binary that cannot start rejects the run with
    // its name and the spawn's code; it never crashes the process.
    (e: unknown) =>
      e instanceof Error &&
      e.message.includes(missing) &&
      e.message.includes("ENOENT"),
  );
  // Guards: the rejected run leaves no copy or HOME behind.
  assert.equal(dirs.length, 1);
  assert.equal(existsSync(dirs[0] ?? ""), false);
}

// --- registration: every harness-facing test above runs on every harness ----
//
// A cell marked `notYet("#<issue>")` is a test the harness cannot run yet
// because its adapter declares the capability missing; the reason is on each
// suite and the issue tracks the gap.

/** A real-binary test of `run`, gated on the adapter's own agent binary. */
const onBinary =
  (title: string, run: (adapter: TestableAdapter) => Promise<void>) =>
  (adapter: TestableAdapter): void => {
    // Guards: vigiles#984 — where CI requires the binary, a missing or broken
    // one fails these tests by name instead of skipping them.
    testWithBinary(adapter.runtime.agentBinary)(title, () => run(adapter));
  };

// Not yet on Codex: its runtime declares no `confinedRun`, so it is never
// launched in the sandbox; the route for both harnesses, capability included,
// is pinned without a binary in src/harness-route.test.ts.
suite("the confined path, through a fake confiner", {
  "claude-code": (adapter) => {
    test("your own inline world is confined by default", () =>
      inlineWorldConfined(adapter));
    test("a confined run of a runtime that declares no confined run is refused", () =>
      unknownRuntimeRefused(adapter));
    test("a confined run reaches the host's mock by the runtime's route, and counts the agent's turns", () =>
      reachesHostMock(adapter));
    test("a runtime on the base-url route reaches the mock as its one allowed host", () =>
      baseUrlRouteReachesMock(adapter));
    test("a passed adapter's declared login files are denied to its confined run", () =>
      passedAdapterSecretsDenied(adapter));
    test("a backend that throws before the launch fails the run, never a direct run", () =>
      confinerThrowFailsRun(adapter));
    test("a confined run that never reached the model throws and removes its directory", () =>
      neverReachedModel(adapter));
    test("a confined run the timeout stopped reads timed-out, though the sandbox exited 0", () =>
      confinedTimeoutReadsTimedOut(adapter));
    test("a confined run a hook stopped before the model is a result, not a broken route", () =>
      hookStoppedBeforeModel(adapter));
    test("a confiner that never launched the agent throws with the backend's stderr", () =>
      neverLaunched(adapter));
    test("an untrusted plugin is confined by default, and refused when no backend is usable", () =>
      untrustedPluginConfined(adapter));
  },
  codex: notYet("#1014"),
});

// Not yet on Codex: no per-run tool selection (`harnessTest.toolSelection` is
// false on its adapter), so each spec's `tools` is refused for that reason
// before the check under test.
suite("runHarnessTest refuses a bad tools list before anything runs", {
  "claude-code": (adapter) => {
    test("runHarnessTest refuses a permission rule in tools", () =>
      refusesPermissionRuleInTools(adapter));
    test("tools of blank names is refused like tools: []", () =>
      refusesBlankTools(adapter));
    test("tools: [] is refused — a tool-less agent is never served a script turn", () =>
      refusesEmptyTools(adapter));
    test("runHarnessTest refuses a script that calls a tool the explicit `tools` leaves out", () =>
      refusesUnofferedScriptedTool(adapter));
  },
  codex: notYet("#1019"),
});

sharedSuite(
  "how a direct run ended, through a fake agent binary",
  (adapter) => {
    test("a run the timeout kills reads timed-out and exit -1, never 0", () =>
      timeoutKilledRun(adapter));
    test("a run that exits reads exited with its own code, 0 and 3 alike", () =>
      exitedRuns(adapter));
    test("an agent a signal kills reads signalled and exit -1", () =>
      signalledRun(adapter));
    test("a missing agent binary rejects naming it and its code, and removes the run dir", () =>
      missingBinaryRejects(adapter));
  },
);

sharedSuite("a scripted run on the real agent binary", (adapter) => {
  onBinary(
    "a run that outlasts its script fails the test and says how",
    outlastsScript,
  )(adapter);
  onBinary(
    "a script that covers every turn the agent takes still passes",
    coversEveryTurn,
  )(adapter);
});

// Not yet on Codex, though its mock serves tool turns: these tests are about
// `tools` (refused, `toolSelection: false`) and `allowedTools` (ignored: codex
// runs with approvals bypassed, so nothing is ever unapproved), and the two
// left over script Claude Code's tools. A misnamed scripted tool comes back
// from codex 0.153.0 as `unsupported call: <name>` and the run goes on, which
// the runner does not yet turn into a failed run as it does Claude Code's
// "No such tool available" (#1020).
suite("scripted tool calls on the real agent binary", {
  "claude-code": (adapter) => {
    (
      [
        [
          "a scripted call to a tool the CLI does not know fails the run, not just the call",
          unknownToolFailsRun,
        ],
        [
          "an mcp__ tool that does not exist fails the run even with an explicit tools list",
          missingMcpToolFailsRun,
        ],
        [
          "allowedTools: a tool that exists but is not approved is refused for permission",
          unapprovedToolRefused,
        ],
        [
          "allowedTools: [] pre-approves nothing and the run still proceeds",
          emptyAllowedTools,
        ],
        [
          "allowedTools keeps a permission rule's tool usable",
          permissionRuleUsable,
        ],
        ["tools: the session offers exactly those tools", sessionOffersTools],
        [
          "tool-call sequence + budget invariants hold on a real run",
          sequenceInvariants,
        ],
      ] as const satisfies readonly (readonly [
        string,
        (a: TestableAdapter) => Promise<void>,
      ])[]
    ).forEach(([title, run]) => {
      onBinary(title, run)(adapter);
    });
  },
  codex: notYet("#1019"),
});

// Codex has no Edit or Write tool, so its cell scripts the same hooks around a
// shell call.
suite("hooks around a scripted tool call on the real agent binary", {
  "claude-code": (adapter) => {
    onBinary(
      "a PostToolUse hook fires on an Edit/Write tool use",
      postToolUseFires,
    )(adapter);
    onBinary(
      "a PreToolUse hook blocks an Edit tool use",
      preToolUseBlocksEdit,
    )(adapter);
    onBinary(
      "a blocking Stop hook forces the agent to keep working",
      stopHookKeepsWorking,
    )(adapter);
  },
  codex: (adapter) => {
    onBinary(
      "a PostToolUse hook fires on a shell tool use",
      postToolUseFiresOnShell,
    )(adapter);
    onBinary("a PreToolUse hook that exits 2 blocks a shell tool use", (a) =>
      preToolUseBlocksShell(a, "echo 'no touching' >&2; exit 2"),
    )(adapter);
    onBinary(
      "a PreToolUse hook that answers deny blocks a shell tool use",
      (a) =>
        preToolUseBlocksShell(
          a,
          `printf '%s' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"no touching"}}'`,
        ),
    )(adapter);
    onBinary(
      "a blocking Stop hook forces the agent to keep working",
      stopHookKeepsShellWorking,
    )(adapter);
  },
});

// Not yet on Codex: it loads no extension in a test run
// (`harnessTest.extensionKinds: []`), and it has no Skill tool to script.
suite("plugin skills on the real agent binary", {
  "claude-code": (adapter) => {
    onBinary(
      "with no tools a scripted Skill call launches the skill",
      skillWithNoTools,
    )(adapter);
    onBinary(
      "a plugin skill installed via --plugin-dir resolves through the Skill tool",
      pluginSkillResolves,
    )(adapter);
    REAL_PLUGINS.forEach(([label, dir, skill]) => {
      onBinary(`a real ${label} skill resolves via --plugin-dir`, (a) =>
        realPluginSkill(a, dir, skill),
      )(adapter);
    });
  },
  codex: notYet("#1015"),
});
