/**
 * The Codex half of a harness-test world: the copy is trusted in a throwaway
 * `CODEX_HOME`, the stderr hook status lines are read by one grammar, and a
 * line outside it makes hooks unobservable rather than "none fired". The last
 * test drives the real `codex` (0.153.0 or newer, skipped loudly without it).
 */
import { afterEach, test, vi } from "vitest";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runHarnessTest } from "../../entries/index.js";
import { codexAdapter } from "./adapter.js";
import { codexRuntime } from "./runtime.js";
import { testWithBinary } from "../../testing/binaries.test-support.js";
import {
  declaredExtensions,
  loadFacts,
  observeHooks,
  prepareWorld,
  readHookLines,
} from "./harness-world.js";

const world = {
  runDir: "/r",
  projectDir: "/r/project",
  homeDir: "/r/home",
  extensions: [],
};

test("prepareWorld trusts the copy in a throwaway CODEX_HOME beside it", () => {
  // Guards: without the trust entry no project hook runs, silently (0.153.0).
  const p = prepareWorld({ ...world, settings: { model: "m", x: "{cwd}" } });
  assert.equal(p.kind, "ready");
  if (p.kind !== "ready") return;
  assert.equal(p.env["CODEX_HOME"], "/r/codex-home");
  assert.deepEqual(
    p.writes.map((w) => w.path),
    ["/r/codex-home/config.toml"],
  );
  const text = p.writes[0]?.text ?? "";
  assert.ok(text.includes('[projects."/r/project"]'));
  assert.ok(text.includes('trust_level = "trusted"'));
  assert.ok(text.includes('x = "/r/project"'));
});

test("a projects key in the settings is refused: testbud owns trust", () => {
  // Guards: a test cannot untrust its own copy and read "no hook fired".
  const p = prepareWorld({ ...world, settings: { projects: {} } });
  assert.equal(p.kind, "adapter-refused");
});

test("hook status lines: Completed and Blocked are fires; Codex reports no exit code", () => {
  // Guards: the grammar measured on 0.153.0 (k11, k12).
  const stderr = [
    "warning: something",
    "hook: SessionStart",
    "hook: SessionStart Completed",
    "hook: UserPromptSubmit",
    "hook: UserPromptSubmit Blocked",
  ].join("\n");
  const facts = observeHooks({
    stdout: "",
    stderr,
    version: "0.153.0",
    declared: [],
  });
  assert.equal(facts.observable, true);
  if (!facts.observable) return;
  assert.deepEqual(
    facts.fired.map((f) => [f.event, f.blocked, f.exit.reported]),
    [
      ["SessionStart", false, false],
      ["UserPromptSubmit", true, false],
    ],
  );
});

test("no hook line on a supported version is 'none fired', observably", () => {
  // Guards: an empty list is a fact only when the run could show one.
  const facts = observeHooks({
    stdout: "",
    stderr: "",
    version: "0.153.0",
    declared: [],
  });
  assert.deepEqual(facts, { observable: true, declared: [], fired: [] });
});

test("a hook line outside the grammar makes hooks unobservable, loudly", () => {
  // Guards: a changed status-line format never reads as "none fired".
  const facts = observeHooks({
    stdout: "",
    stderr: "hook: Stop Weird",
    version: "0.153.0",
    declared: [],
  });
  assert.equal(facts.observable, false);
  assert.equal(readHookLines("hook: Stop Weird"), undefined);
  assert.equal(
    observeHooks({ stdout: "", stderr: "", version: "0.152.0", declared: [] })
      .observable,
    false,
  );
});

test("Codex delivers no extension per run and reports no load list", () => {
  assert.deepEqual(declaredExtensions(), []);
  assert.equal(loadFacts().skills.observable, false);
});

// Guards: testbud#984 — where CI requires codex, a missing or broken codex
// fails this test by name instead of skipping it.
const realCodex = testWithBinary(codexRuntime.agentBinary);

afterEach(() => {
  vi.unstubAllEnvs();
});

realCodex(
  "a project UserPromptSubmit hook that exits 2 is observed blocked, and no model turn is served",
  async () => {
    // Guards: #770 on Codex — the copy is trusted and its hooks run; today's
    // argv ran none (measured 0.153.0, k0 vs k12).
    const dir = mkdtempSync(join(tmpdir(), "testbud-codex-hook-"));
    try {
      mkdirSync(join(dir, ".codex"), { recursive: true });
      const block = {
        type: "command",
        command: "echo blocked-by-test >&2; exit 2",
      };
      writeFileSync(
        join(dir, ".codex", "hooks.json"),
        JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [block] }] } }),
      );
      execFileSync("git", ["init", "-q"], { cwd: dir });
      // This adapter declares no confined run, so its harness test takes the
      // direct path, which CI's TESTBUD_EXPECT_SANDBOX=1 would refuse.
      vi.stubEnv("TESTBUD_EXPECT_SANDBOX", "");
      const r = await runHarnessTest(codexAdapter, {
        project: { dir: dir },
        model: [{ text: "never served" }],
      });
      try {
        assert.equal(r.hooks.observable, true, JSON.stringify(r.hooks));
        if (!r.hooks.observable) return;
        assert.ok(
          r.hooks.fired.some(
            (h) => h.event === "UserPromptSubmit" && h.blocked,
          ),
          r.stderr,
        );
        assert.equal(r.turns, 0);
      } finally {
        r.cleanup();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  120_000,
);
