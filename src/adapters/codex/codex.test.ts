/**
 * Codex adapter validation — proves the harness-adapter kit generalizes beyond
 * Claude Code. codexAdapter is SHIPPED (registered in the registry, exported as
 * `testbud/harness/codex`); this suite drives it through the conformance kit and the real
 * compiler + loader against Codex-shaped fixtures (AGENTS.md, TOML config.toml
 * `[hooks]`, `${PLUGIN_ROOT}`). Findings → research/codex-prototype-findings.md.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { codexAdapter } from "./adapter.js";
import * as door from "../../entries/harness/codex.js";
import { codexDialect } from "./dialect.js";
import { codexLayout } from "./layout.js";
import { findOutputStyles } from "../../core/output-style.js";
import { assertAdapterConformance } from "../../adapter-conformance.js";
import { conformance } from "../../entries/harness/kit.js";
import { ADAPTERS, getAdapter } from "../../adapter-registry.js";
import { compileAgent, compileSkill } from "../../core/compile.js";
import { experimental_agent, experimental_skill } from "../../core/spec.js";
// The generic, layout-driven loader lives at the composition root; the Codex
// adapter reuses it with codexLayout (no cross-adapter import).
import { loadPlugin } from "../../plugin-loader.js";
import { formatScanReport, scanPlugin } from "../../scan.js";
import { scanFiles } from "../../scan-files.js";
import { runHarnessTest } from "../../entries/index.js";
import { makeTmpDir, cleanupTmpDir, REPO_ROOT } from "../../core/test-utils.js";
import { applyRules } from "../../core/apply-rules.js";
import { effectSurface, purityViolations } from "../../core/effects.js";
import { defaultSeverities, type ScanInput } from "../../core/rule.js";
import { ruleResolver } from "../../overrides.js";
import { RULES, RULE_GROUPS } from "../../rules/index.js";
import { diskView } from "../../host/disk-view.io.js";

/** A scan as `audit` shows it under the shipped defaults (`applyRules`). */
const shown = <S extends ScanInput>(scan: S) =>
  applyRules(RULES, RULE_GROUPS, ruleResolver(defaultSeverities(RULES)), scan);

test("codexAdapter passes the conformance kit (ports + cross-port invariants)", () => {
  assert.doesNotThrow(() => {
    assertAdapterConformance(codexAdapter);
  });
});

test("codexAdapter passes behavioural settings-load conformance (TOML round-trip)", () => {
  // Proves the settings-format axis: a Codex config.toml [hooks] block loads.
  assert.doesNotThrow(() => {
    conformance.assertLoadsHooks(codexAdapter);
  });
});

test("codex is SHIPPED — registered in the public adapter registry", () => {
  assert.equal(getAdapter("codex"), codexAdapter);
  assert.ok(ADAPTERS.some((a) => a.name === "codex"));
});

test("the compiler verifies a subagent tool contract under codexDialect", async () => {
  // A Codex built-in passes; a Claude Code tool (Read) is flagged — proving the
  // SAME compiler validates against the injected Codex catalog.
  const ok = await compileAgent(
    experimental_agent({
      name: "w",
      description: "x",
      tools: ["shell"],
      body: "b",
    }),
    { basePath: REPO_ROOT, specFile: "w.md.spec.ts", dialect: codexDialect },
  );
  assert.equal(ok.errors.filter((e) => e.type === "unknown-tool").length, 0);

  const bad = await compileAgent(
    experimental_agent({
      name: "w",
      description: "x",
      tools: ["Read"],
      body: "b",
    }),
    { basePath: REPO_ROOT, specFile: "w.md.spec.ts", dialect: codexDialect },
  );
  assert.ok(bad.errors.some((e) => e.type === "unknown-tool"));
});

test("the purity ladder reads Codex's own catalog", () => {
  // Guards: before codexDialect classified its tools, `shell` read as
  // read-only and a `pure` Codex unit could hold it.
  assert.equal(effectSurface(["shell"], codexDialect).purity, "unrestricted");
  assert.equal(effectSurface(["apply_patch"], codexDialect).purity, "bounded");
  assert.deepEqual(
    purityViolations(["shell", "apply_patch"], codexDialect, "bounded").map(
      (v) => v.tool,
    ),
    ["shell"],
  );
  assert.equal(purityViolations(["shell"], codexDialect, "pure").length, 1);
});

test("the loader reads a real Codex-shaped plugin through codexLayout", () => {
  const dir = makeTmpDir("codex");
  try {
    // AGENTS.md + a skills surface + hooks in TOML config.toml referencing the
    // Codex plugin-root token. The skills surface sits at `.agents/skills`
    // because that is where Codex scans (vendor, learn.chatgpt.com/docs/build-skills);
    // this fixture used a root-level `skills/` until 2026-09-21, i.e. it proved
    // the loader reads a directory the harness never opens.
    writeFileSync(join(dir, "AGENTS.md"), "# Agent rules\n");
    mkdirSync(join(dir, ".agents", "skills", "review"), { recursive: true });
    writeFileSync(
      join(dir, ".agents", "skills", "review", "SKILL.md"),
      "---\nname: review\ndescription: review code\n---\nReview.\n",
    );
    mkdirSync(join(dir, ".codex"));
    writeFileSync(
      join(dir, ".codex", "config.toml"),
      '[[hooks.PreToolUse]]\ncommand = "${PLUGIN_ROOT}/hooks/gate.sh"\n',
    );

    const loaded = loadPlugin(diskView(dir), codexLayout);

    // instruction file picked up under its own name
    assert.ok(loaded.files["AGENTS.md"]);
    // The key equals the REAL on-disk path: codexLayout carries the prefix in
    // `skillDir` and leaves `materializeRoot` empty, so nothing is relocated.
    assert.ok(
      loaded.files[join(".agents", "skills", "review", "SKILL.md")],
      "the skill must be keyed at the path Codex actually reads",
    );
    // hooks parsed from TOML, ${PLUGIN_ROOT} expanded to the absolute root
    const hooks = JSON.stringify(loaded.settings.hooks);
    assert.ok(hooks.includes(dir), "expected ${PLUGIN_ROOT} expanded");
    assert.ok(!hooks.includes("PLUGIN_ROOT"), "token should be gone");
  } finally {
    cleanupTmpDir(dir);
  }
});

test("the loader detects Codex MCP servers from the TOML [mcp_servers] table", () => {
  const dir = makeTmpDir("codex-mcp");
  try {
    writeFileSync(join(dir, "AGENTS.md"), "# rules\n");
    mkdirSync(join(dir, ".codex"));
    // Codex MCP lives in config.toml as a [mcp_servers.<id>] TOML table — the
    // JSON-only manifest read used to miss this; the format-aware read finds it.
    writeFileSync(
      join(dir, ".codex", "config.toml"),
      '[mcp_servers.docs]\ncommand = "docs-server"\nargs = ["--stdio"]\n',
    );
    const loaded = loadPlugin(diskView(dir), codexLayout);
    assert.ok(
      loaded.warnings.some((w) => w.includes("MCP server")),
      "expected an MCP warning from the TOML [mcp_servers] table",
    );
    assert.ok(
      loaded.warnings.some((w) => w.includes("mcp_servers")),
      "warning should name the Codex manifest key",
    );
  } finally {
    cleanupTmpDir(dir);
  }
});

/**
 * The layout's skills path, pinned in BOTH directions.
 *
 * Fixed 2026-09-21. `codexLayout` declared `materializeRoot: ".codex"` +
 * `skillDir: "skills"`, so the tool believed Codex skills lived under
 * `.codex/skills`. The vendor page (fetched 2026-09-21,
 * `https://learn.chatgpt.com/docs/build-skills`) says otherwise, verbatim:
 *
 * > Codex scans `.agents/skills` in every directory from your current working
 * > directory up to the repository root.
 *
 * Two measured consequences, both reproduced on a fixture before the fix:
 *  1. a real Codex repo's skills were read as ZERO (`r.skills` was `[]`);
 *  2. `pluginDirLayoutIssues` got `dirname(".codex/config.toml")` and emitted a
 *     Claude-Code-worded finding — "`skills/` lives inside the `.codex/`
 *     manifest directory … only `plugin.json` belongs there" — i.e. the tool
 *     DEDUCTED POINTS for skills sitting exactly where its own layout said they
 *     should. The fix removes it rather than suppressing it: nothing named in
 *     `surfaceDirs` is nested under `.codex/` any more.
 */
test("codexLayout reads skills from `.agents/skills`, and grades that as clean", () => {
  const dir = makeTmpDir("codex-agents-skills");
  try {
    writeFileSync(join(dir, "AGENTS.md"), "# rules\n");
    mkdirSync(join(dir, ".codex"), { recursive: true });
    writeFileSync(join(dir, ".codex", "config.toml"), "[mcp_servers]\n");
    mkdirSync(join(dir, ".agents", "skills", "demo"), { recursive: true });
    writeFileSync(
      join(dir, ".agents", "skills", "demo", "SKILL.md"),
      "---\nname: demo\ndescription: a demo skill used by the layout regression\n---\n\nBody.\n",
    );

    const r = scanPlugin(diskView(dir), codexLayout, codexDialect);
    assert.deepEqual(
      r.skills.map((s) => s.name),
      ["demo"],
      "a skill at the vendor's path must be READ (it measured [] before the fix)",
    );
    // The QUIET half of consequence 2: no layout finding on a correct repo.
    assert.deepEqual(
      r.pluginLayoutIssues.map((i) => i.message),
      [],
      "a correctly laid-out Codex repo must not be docked for its own layout",
    );
  } finally {
    cleanupTmpDir(dir);
  }
});

test("codexLayout does NOT read skills from the old `.codex/skills` path", () => {
  // The FIRING half: the same repo with the skill at the path the layout used to
  // name. Nothing is read from it — which is the fact the fix asserts, and the
  // thing that would silently come back if `skillDir`/`materializeRoot` were
  // reverted (this test would then find a skill here and fail).
  const dir = makeTmpDir("codex-dot-codex-skills");
  try {
    writeFileSync(join(dir, "AGENTS.md"), "# rules\n");
    mkdirSync(join(dir, ".codex", "skills", "demo"), { recursive: true });
    writeFileSync(join(dir, ".codex", "config.toml"), "[mcp_servers]\n");
    writeFileSync(
      join(dir, ".codex", "skills", "demo", "SKILL.md"),
      "---\nname: demo\ndescription: a demo skill at the path Codex does not scan\n---\n\nBody.\n",
    );

    const r = scanPlugin(diskView(dir), codexLayout, codexDialect);
    assert.deepEqual(
      r.skills.map((s) => s.name),
      [],
      "`.codex/skills` is not a Codex discovery path — reading it is the old bug",
    );
    // And the false finding that used to accompany it is gone: it fired because
    // `skills` was in `surfaceDirs` AND nested under the manifest dir. It is no
    // longer in `surfaceDirs` under that spelling, so there is nothing to emit.
    assert.deepEqual(
      r.pluginLayoutIssues.map((i) => i.message),
      [],
      "the Claude-Code-worded `move skills/ to the plugin root` finding must be gone",
    );
  } finally {
    cleanupTmpDir(dir);
  }
});

test("codex has no output styles, so audit reports n/a rather than zero", () => {
  // Codex changes its voice through config keys (`developer_instructions`,
  // `model_instructions_file`), not through named files a setting selects.
  assert.equal(codexLayout.outputStyles, undefined);
  assert.deepEqual(
    findOutputStyles(
      codexLayout,
      new Map([[".codex/output-styles/x.md", "x"]]),
    ),
    { kind: "not-supported" },
  );
});

test("a codex scan says n/a for output styles instead of staying silent", () => {
  const dir = makeTmpDir("codex-no-styles");
  try {
    writeFileSync(join(dir, "AGENTS.md"), "# Agents\n");
    const r = scanPlugin(diskView(dir), codexLayout, codexDialect);
    assert.equal(r.outputStyles, "not-supported");
    assert.match(
      formatScanReport(shown(r)),
      /Output styles: n\/a \(this harness has none\)/,
    );
  } finally {
    cleanupTmpDir(dir);
  }
});

test("a codex harness test refuses an output style before running anything", async () => {
  await assert.rejects(
    runHarnessTest(codexAdapter, {
      project: { files: {} },
      sandbox: { dangerouslyUnsandboxed: "a test fixture we wrote" },
      outputStyle: "any/style.md",
      model: [],
    }),
    /outputStyle: this harness has no output styles/,
  );
});

test("hook-script-exists: a compiled hook's relative RUNNER is checked — missing on disk, not observable in the file map", () => {
  // Codex declares no project-root variable, so `compile` emits the RELATIVE
  // spelling, which resolves against the scanned root like any relative path.
  // The Claude Code half (project-root token, plugin + settings) is in
  // ../claude-code/hook-runner-exists.test.ts.
  const runner = "node_modules/testbud/dist/cli.js";
  const dir = makeTmpDir("codex-runner");
  try {
    mkdirSync(join(dir, ".codex"), { recursive: true });
    mkdirSync(join(dir, ".testbud", "hooks"), { recursive: true });
    const toml = `[[hooks.PostToolUse]]\ncommand = "node ${runner} hook-runtime run-program .testbud/hooks/x.hook.mjs || exit 0"\n`;
    const hook = "export default {};\n";
    // The role compile records: the line above is the one it writes for it.
    const stamp = JSON.stringify({ stamp: "s", role: "react" });
    writeFileSync(join(dir, codexLayout.settingsPath), toml);
    writeFileSync(join(dir, ".testbud", "hooks", "x.hook.mjs"), hook);
    writeFileSync(join(dir, ".testbud", "hooks", "x.hook.mjs.json"), stamp);
    const statusOf = (
      hooks: readonly { script: string; status: string }[],
      suffix: string,
    ) => hooks.find((h) => h.script.endsWith(suffix))?.status;

    const disk = scanPlugin(diskView(dir), codexLayout, codexDialect);
    assert.equal(statusOf(disk.hooks, runner), "missing");
    assert.equal(statusOf(disk.hooks, ".testbud/hooks/x.hook.mjs"), "ok");

    // The file map is a fetch: it never holds node_modules, so it cannot know.
    const map = scanFiles(
      {
        [codexLayout.settingsPath]: toml,
        ".testbud/hooks/x.hook.mjs": hook,
        ".testbud/hooks/x.hook.mjs.json": stamp,
      },
      codexLayout,
      codexDialect,
    );
    assert.equal(statusOf(map.hooks, runner), "not-observable");
    assert.equal(statusOf(map.hooks, ".testbud/hooks/x.hook.mjs"), "ok");
  } finally {
    cleanupTmpDir(dir);
  }
});

test("a Codex gate's wiring carries no failure key: its `|| exit 2` line is compiled, untouched by the onFailure identity", () => {
  // Claude Code reads `onFailure` as part of a compiled line's identity; Codex
  // has no such key, so the line `compile` writes for a gate is exactly the
  // shell-ended command, and a stray key there changes nothing either.
  const dir = makeTmpDir("codex-gate-identity");
  try {
    mkdirSync(join(dir, ".codex"), { recursive: true });
    mkdirSync(join(dir, ".testbud", "hooks"), { recursive: true });
    const line =
      "node node_modules/testbud/dist/cli.js hook-runtime run-program .testbud/hooks/g.hook.mjs || exit 2";
    writeFileSync(
      join(dir, ".testbud", "hooks", "g.hook.mjs"),
      "export default {};\n",
    );
    writeFileSync(
      join(dir, ".testbud", "hooks", "g.hook.mjs.json"),
      JSON.stringify({ stamp: "s", role: "bash-gate" }),
    );
    writeFileSync(
      join(dir, codexLayout.settingsPath),
      `[[hooks.PreToolUse]]\nmatcher = "^Bash$"\ncommand = "${line}"\n`,
    );
    const scan = scanPlugin(diskView(dir), codexLayout, codexDialect);
    assert.deepEqual(scan.staleHooks, []);
    assert.deepEqual(scan.handWrittenHooks, []);
  } finally {
    cleanupTmpDir(dir);
  }
});

test("codex drops a skill's agent and model: its dialect reads neither (#401)", async () => {
  const spec = experimental_skill({
    name: "reader",
    description: "Read one paper.",
    context: "fork",
    agent: "general-purpose",
    model: "sonnet",
    body: "Read it.",
  });
  const { markdown } = await compileSkill(spec, {
    basePath: REPO_ROOT,
    dialect: codexDialect,
  });
  assert.ok(!markdown.includes("agent:"));
  assert.ok(!markdown.includes("model:"));
});

test("testbud/harness/codex: the adapter and its helpers, the ports reached through the adapter", () => {
  for (const name of [
    "codexAdapter",
    "startCodexMock",
    "paid_codexEvalDriver",
  ]) {
    assert.ok(name in door, `testbud/harness/codex exports ${name}`);
  }
  for (const gone of [
    "parseCodexRun",
    "codexLiveDriver",
    "codexLayout",
    "codexDriver",
    "codexDialect",
    "codexMockArgs",
    "codexSkillFired",
    "codexEvalRunner",
  ]) {
    assert.ok(!(gone in door), `testbud/harness/codex hides ${gone}`);
  }
});

test('testbud/harness/codex: a `tools: ["*"]` skill wildcard is refused at compile time', async () => {
  const { errors } = await compileSkill(
    experimental_skill({
      name: "wild",
      description: "Wildcard tools.",
      tools: ["*"],
      body: "b",
    }),
    { basePath: REPO_ROOT, dialect: codexDialect },
  );
  // Guards: the wildcard refusal is harness-independent, not tied to emitting `allowed-tools`.
  assert.ok(errors.length > 0);
  assert.match(errors[0].message, /tools/);
  assert.match(errors[0].message, /omit/i);
});

test("testbud/harness/codex: Codex has no agent surface, so a disallowedTools agent file is never scanned", () => {
  const dir = makeTmpDir("scan-trifecta-agent-deny-codex");
  mkdirSync(join(dir, "agents"), { recursive: true });
  writeFileSync(
    join(dir, "agents/denied.md"),
    "---\nname: denied\ndescription: x\ndisallowedTools: WebFetch, WebSearch, shell\n---\nbody\n",
  );
  const r = scanPlugin(diskView(dir), codexLayout, codexDialect);
  // Guards: the agent-path fix is not applicable to Codex; it reports no agents.
  assert.deepEqual(r.agents, []);
  cleanupTmpDir(dir);
});
