/**
 * The Claude Code half of a harness-test world: where user-layer settings
 * land, which enabled plugins would silently not load, and what the stream's
 * init event lets a test tell about hooks and loads.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { join } from "node:path";

import { runHarnessTest } from "../../entries/index.js";
import { claudeCodeAdapter } from "./adapter.js";
import { claudeCodeRuntime } from "./runtime.js";
import { testWithBinary } from "../../testing/binaries.test-support.js";
import {
  declaredExtensions,
  hookGate,
  loadFacts,
  observeHooksWith,
  prepareWorld,
  SCRATCH_ENV,
} from "./harness-world.js";

const reader =
  (files: Record<string, string>) =>
  (p: string): string | undefined =>
    files[p];

const init = (extra: Record<string, unknown>): string =>
  JSON.stringify({ type: "system", subtype: "init", ...extra });

test("user-layer settings land in the throwaway HOME, never in the copy", () => {
  // Guards: the project's own settings keep overriding the test's.
  const world = {
    runDir: "/r",
    projectDir: "/r/project",
    homeDir: "/r/home",
    extensions: [],
    settings: { hooks: { cmd: "{cwd}/x" } },
  };
  const p = prepareWorld(world);
  assert.equal(p.kind, "ready");
  if (p.kind !== "ready") return;
  assert.ok(
    p.writes.some(
      (w) =>
        w.path === join("/r/home", ".claude", "settings.json") &&
        w.text.includes("/r/project/x"),
    ),
  );
  assert.ok(!p.writes.some((w) => w.path.startsWith("/r/project")));
  assert.deepEqual(
    prepareWorld({ ...world, settings: undefined }).kind,
    "ready",
  );
});

test("Claude Code's scratch directory is created inside the throwaway HOME", () => {
  // Guards: unset, the Bash tool writes to /tmp/claude-<uid>, outside the run
  // and denied by the macOS sandbox, so every Bash call fails with EPERM.
  const p = prepareWorld({
    runDir: "/r",
    projectDir: "/r/project",
    homeDir: "/r/home",
    extensions: [],
  });
  assert.equal(p.kind, "ready");
  if (p.kind !== "ready") return;
  const scratch = p.env[SCRATCH_ENV];
  assert.ok(scratch?.startsWith("/r/home/"));
  assert.ok(p.writes.some((w) => w.path.startsWith(`${scratch}/`)));
});

test("an enabled plugin no delivered snapshot provides is reported", () => {
  // Guards: a plugin the clean HOME lacks is named, not silently skipped.
  const project = reader({
    ".claude/settings.json": JSON.stringify({
      enabledPlugins: { "a@m": true, "b@m": true, "off@m": false },
    }),
    ".claude/settings.local.json": JSON.stringify({
      enabledPlugins: { "c@m": true },
    }),
  });
  const delivered = [
    reader({ ".claude-plugin/plugin.json": JSON.stringify({ name: "a" }) }),
  ];
  assert.deepEqual(declaredExtensions(project, delivered), ["b@m", "c@m"]);
  assert.deepEqual(declaredExtensions(reader({}), []), []);
});

test("hook events are observable only from an init of a version that streams them", () => {
  // Guards: a run whose hooks never streamed never reads as "none fired".
  assert.equal(hookGate("").observable, false);
  assert.equal(hookGate(init({})).observable, false);
  assert.equal(
    hookGate(init({ claude_code_version: "2.1.88" })).observable,
    false,
  );
  assert.equal(
    hookGate(init({ claude_code_version: "2.1.89" })).observable,
    true,
  );
});

test("each load fact is observable only when init carried its key", () => {
  // Guards: an older init missing one key makes THAT field unknown, not [].
  const facts = loadFacts(
    init({
      plugins: [{ name: "p", path: "/x" }],
      skills: ["s1", "p:s2"],
    }),
  );
  assert.deepEqual(facts.plugins, {
    observable: true,
    items: [{ name: "p", path: "/x" }],
  });
  assert.deepEqual(facts.skills, { observable: true, items: ["s1", "p:s2"] });
  assert.equal(facts.agents.observable, false);
  assert.equal(loadFacts("").plugins.observable, false);
});

test("observeHooks reads the gate first: no init means unknown, never 'none fired'", () => {
  // Guards: observability comes from the run's capability facts, not from
  // whether any hook event appeared.
  const fire = {
    name: "PreToolUse:Bash",
    event: "PreToolUse",
    exit: { reported: true as const, code: 2 },
    blocked: true,
    output: "",
  };
  const observe = observeHooksWith(() => [fire]);
  const signals = { stderr: "", version: "2.1.89", declared: [] };
  const streamed = init({ claude_code_version: "2.1.89" });
  assert.deepEqual(observe({ ...signals, stdout: streamed }), {
    observable: true,
    declared: [],
    fired: [fire],
  });
  assert.deepEqual(
    observeHooksWith(() => [])({ ...signals, stdout: streamed }),
    { observable: true, declared: [], fired: [] },
  );
  assert.equal(observe({ ...signals, stdout: "" }).observable, false);
});

// Guards: vigiles#984 — where CI requires claude, a missing or broken claude
// fails these tests by name instead of skipping them.
const realClaude = testWithBinary(claudeCodeRuntime.agentBinary);

realClaude(
  "a project PreToolUse hook that exits 2 is observed blocked, with its exit code",
  async () => {
    // Guards: #770 — the project copy's own hooks run and are read from the
    // stream, not only hooks a test passes in.
    const settings = {
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [{ type: "command", command: "echo denied >&2; exit 2" }],
          },
        ],
      },
    };
    const r = await runHarnessTest(claudeCodeAdapter, {
      project: { files: { ".claude/settings.json": JSON.stringify(settings) } },
      prompt: "run ls",
      model: [{ tool: "Bash", input: { command: "ls" } }, { text: "done" }],
    });
    try {
      assert.equal(r.hooks.observable, true, JSON.stringify(r.hooks));
      if (!r.hooks.observable) return;
      const fire = r.hooks.fired.find((h) => h.event === "PreToolUse");
      assert.deepEqual(fire?.exit, { reported: true, code: 2 });
      assert.equal(fire.blocked, true);
    } finally {
      r.cleanup();
    }
  },
  120_000,
);
