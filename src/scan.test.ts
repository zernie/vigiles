/**
 * `testbud audit` test suite. Builds a tiny fake plugin in a tmp dir and asserts
 * the deterministic report: skill description/user-invoked flags, agent tool
 * contracts (incl. the inherits-all footgun), hook script resolution across the
 * braced/unbraced `$CLAUDE_PLUGIN_ROOT` forms (ok / missing / unresolved),
 * command + MCP detection, and the formatted output. No model, no network.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  atRealPath,
  scanPlugin,
  formatScanReport,
  type ScanReport,
  type ScanSource,
} from "./scan.js";
import { COVERAGE_ARTIFACT_VERSION, surfaceSha } from "./coverage-artifact.js";
import { loadPlugin } from "./adapters/claude-code/plugin-loader.js";
import { makeTmpDir, cleanupTmpDir } from "./core/test-utils.js";
import type { PluginLayout } from "./core/layout.js";
import type { HarnessAdapter } from "./core/adapter.js";
import { claudeCodeLayout } from "./adapters/claude-code/layout.js";
import { claudeCodeDialect } from "./adapters/claude-code/dialect.js";
import { codexLayout } from "./adapters/codex/layout.js";
import { codexDialect } from "./adapters/codex/dialect.js";
import { auditScore } from "./audit-score.js";
import { ADAPTERS } from "./adapter-registry.js";
import { sharedSuite } from "./testing/harnesses.test-support.js";
import { mapView } from "./core/map-view.js";
import type { FileView } from "./core/file-view.js";
import { skillsHome } from "./core/layout.js";
import { excludeSet } from "./exclude.js";
import { readFenceAgents } from "./host/skill-fence.io.js";
import {
  hookGateRef,
  hookRuntimeRef,
  runProgramCommand,
} from "./core/hook-command.js";
import { withRoleExit } from "./core/hook-program.js";
import { applyRules, gradedView } from "./core/apply-rules.js";
import { defaultSeverities, type ScanInput } from "./core/rule.js";
import { ruleResolver } from "./overrides.js";
import { RULES, RULE_GROUPS } from "./rules/index.js";
import { diskView } from "./host/disk-view.io.js";
import { loadFrontmatter } from "./core/frontmatter-read.js";

/** A scan as `audit` shows it under the shipped defaults (`applyRules`). */
const shown = <S extends ScanInput>(scan: S) =>
  applyRules(RULES, RULE_GROUPS, ruleResolver(defaultSeverities(RULES)), scan);

function write(dir: string, rel: string, content: string): void {
  const abs = join(dir, rel);
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, content);
}

function fixture(): string {
  const dir = makeTmpDir("scan");
  write(
    dir,
    "skills/good/SKILL.md",
    "---\nname: good\ndescription: A skill that does good things across many cases\n---\n# good\n",
  );
  write(dir, "skills/nodesc/SKILL.md", "---\nname: nodesc\n---\n# nodesc\n");
  write(
    dir,
    "skills/cmd/SKILL.md",
    "---\nname: cmd\ndescription: A user-invoked command skill for tests here\ndisable-model-invocation: true\n---\n# cmd\n",
  );
  write(
    dir,
    "agents/withtools.md",
    "---\nname: withtools\ntools: Read, Grep\n---\nbody\n",
  );
  write(dir, "agents/notools.md", "---\nname: notools\n---\nbody\n");
  write(dir, "commands/doit.md", "# doit command\n");
  write(dir, "hooks/present.sh", "#!/usr/bin/env bash\n");
  write(
    dir,
    ".claude-plugin/plugin.json",
    JSON.stringify({
      name: "fix",
      hooks: {
        PreToolUse: [
          {
            matcher: "Edit",
            hooks: [
              {
                type: "command",
                command: "bash ${CLAUDE_PLUGIN_ROOT}/hooks/present.sh",
              },
            ],
          },
        ],
        PostToolUse: [
          {
            matcher: "Edit",
            hooks: [
              {
                type: "command",
                command: "bash $CLAUDE_PLUGIN_ROOT/hooks/absent.sh",
              },
            ],
          },
        ],
        SessionStart: [
          { hooks: [{ type: "command", command: 'bash "$HOME"/weird.sh' }] },
        ],
        Stop: [{ hooks: [{ type: "command", command: "npm test" }] }],
      },
    }),
  );
  write(
    dir,
    ".mcp.json",
    JSON.stringify({
      mcpServers: { demo: { command: "node", args: ["s.js"] } },
    }),
  );
  return dir;
}

test("scanPlugin discovers skills in an end-user .claude/skills repo (not a plugin)", () => {
  // The majority shape: a plain CC user, skills under `.claude/skills/`, no
  // plugin.json. Before this the report was empty (F/0 "no loadable surface").
  const dir = makeTmpDir("scan-userrepo");
  try {
    write(dir, "CLAUDE.md", "# proj\n");
    write(
      dir,
      ".claude/skills/rca/SKILL.md",
      "---\nname: rca\ndescription: Investigate an incident with two signals\n---\n# rca\n",
    );
    write(
      dir,
      ".claude/agents/reviewer.md",
      "---\nname: reviewer\ntools: Read\n---\nbody\n",
    );
    const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
    assert.equal(r.skills.length, 1, "the .claude/skills skill is discovered");
    assert.equal(r.skills[0].name, "rca");
    assert.ok(r.skills[0].hasDescription);
    assert.equal(
      r.agents.length,
      1,
      "the .claude/agents subagent is discovered",
    );
  } finally {
    cleanupTmpDir(dir);
  }
});

test("scanPlugin resolves a .claude/skills skill's bundled resource on real disk", () => {
  // A `.claude/skills` skill materializes under the same canonical key as a
  // repo-root one; its bundled resource must resolve against its REAL dir
  // (`.claude/skills/rca/`), not a reverse-guessed `skills/rca/`.
  const dir = makeTmpDir("scan-userres");
  try {
    write(dir, "CLAUDE.md", "# proj\n");
    write(
      dir,
      ".claude/skills/rca/SKILL.md",
      "---\nname: rca\ndescription: RCA with a helper script bundled beside it\n---\nRun `scripts/run.sh` first.\n",
    );
    write(dir, ".claude/skills/rca/scripts/run.sh", "#!/usr/bin/env bash\n");
    const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
    assert.equal(
      r.skills[0].resourceIssues.length,
      0,
      "the bundled scripts/run.sh resolves against the real .claude dir",
    );
  } finally {
    cleanupTmpDir(dir);
  }
});

test("scanPlugin loads a single skill directory passed directly", () => {
  const dir = makeTmpDir("scan-oneskill");
  try {
    write(
      dir,
      "SKILL.md",
      "---\nname: solo\ndescription: A single skill pointed at directly here\n---\n# solo\n",
    );
    const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
    assert.equal(r.skills.length, 1, "the sole SKILL.md is scanned as a skill");
    assert.equal(r.skills[0].name, "solo");
  } finally {
    cleanupTmpDir(dir);
  }
});

test("sharedDirs resolve against sharedDirsRoot, not a scoped subdir (P1-4 + P0-2)", () => {
  // The skill lives in a subdir; the shared `scripts/` tree is at the REPO root.
  // A scoped scan (scanRoot = the subdir) must still resolve the shared ref
  // against the repo root, not the subdir — else the two features conflict.
  const repo = makeTmpDir("scan-shared-scoped");
  try {
    write(
      repo,
      "packages/foo/skills/rca/SKILL.md",
      "---\nname: rca\ndescription: uses a shared script tree\n---\nRun `scripts/leak.py`.\n",
    );
    write(repo, "scripts/leak.py", "# shared tree at the repo root\n");
    const sub = join(repo, "packages", "foo");
    // With sharedDirsRoot = repo root → the shared ref resolves, no false flag.
    const ok = scanPlugin(diskView(sub), claudeCodeLayout, claudeCodeDialect, {
      sharedDirs: ["scripts"],
      sharedDirsRoot: repo,
    });
    assert.equal(
      ok.skills[0].resourceIssues.length,
      0,
      "scripts/leak.py resolves against the repo root, not the scoped subdir",
    );
    // Without sharedDirsRoot the subdir scan can't see the top-level tree → flags.
    const bad = scanPlugin(diskView(sub), claudeCodeLayout, claudeCodeDialect, {
      sharedDirs: ["scripts"],
    });
    assert.equal(bad.skills[0].resourceIssues.length, 1);
  } finally {
    cleanupTmpDir(repo);
  }
});

// #382: a skill ref that resolves only from the repo root is a NOTE, not a miss.
// The detector is harness-neutral, but where a skill lives is a layout fact, so
// the same repo shape runs under every registered adapter that has skills.
for (const adapter of ADAPTERS) {
  const skillsDir = skillsHome(adapter.layout);
  if (skillsDir === null) continue;
  const scan = (dir: string) =>
    scanPlugin(diskView(dir), adapter.layout, adapter.dialect);
  test(`a repo-root-only skill ref is a note, never scored (#382, ${adapter.name})`, () => {
    const repo = makeTmpDir("scan-382");
    const noteOnly = makeTmpDir("scan-382-note");
    const clean = makeTmpDir("scan-382-clean");
    try {
      const skill = (body: string): string =>
        `---\nname: rca\ndescription: runs the repo's leak scanner before a commit\n---\n${body}\n`;
      write(
        repo,
        `${skillsDir}/rca/SKILL.md`,
        skill("Run `scripts/leak.py` first.\n\nThen run `scripts/gone.py`."),
      );
      write(repo, "scripts/leak.py", "# lives at the repo root only\n");
      const r = scan(repo);
      const refs = r.skills.flatMap((sk) => sk.resourceIssues);
      assert.deepEqual(
        refs.map((f) => [f.ref, f.resolution]),
        [
          ["scripts/leak.py", "repo-root-only"],
          ["scripts/gone.py", "missing"],
        ],
        "only the ref that exists nowhere is missing; the other is a note",
      );
      // The rule is in an ungraded group: the report shows its findings only
      // when the run turned the rule on, and then in the group's own block.
      assert.doesNotMatch(formatScanReport(shown(r)), /scripts\/gone\.py/);
      const text = formatScanReport(
        applyRules(
          RULES,
          RULE_GROUPS,
          { mayFire: () => true, firesAt: () => true },
          r,
        ),
      );
      assert.match(text, /Experimental — not graded:/);
      assert.match(
        text,
        /✗ \S+SKILL\.md:7: rca: bundled resource "scripts\/gone\.py" is/,
      );
      assert.match(
        text,
        /ℹ \S+SKILL\.md:5: rca: bundled resource "scripts\/leak\.py" resolves only from the repo root/,
      );
      assert.doesNotMatch(
        text,
        /✗ \S+: rca: bundled resource "scripts\/leak\.py"/,
      );

      // The note is never scored: a repo whose only ref is repo-root-only
      // scores exactly like the same repo with no ref at all.
      for (const [dir, body] of [
        [noteOnly, "Run `scripts/leak.py` first."],
        [clean, "Run the leak scanner first."],
      ] as const) {
        write(dir, `${skillsDir}/rca/SKILL.md`, skill(body));
        write(dir, "scripts/leak.py", "# lives at the repo root only\n");
      }
      assert.deepEqual(auditScore(scan(noteOnly)), auditScore(scan(clean)));
    } finally {
      cleanupTmpDir(repo);
      cleanupTmpDir(noteOnly);
      cleanupTmpDir(clean);
    }
  });
}

test("subagent classification is layout-driven (ready for new harnesses)", () => {
  // A harness whose subagents live somewhere other than `agents/` — e.g.
  // OpenCode's `.opencode/agent`. Here: a flat `subagents/` dir, declared via
  // the layout. The classifier must find it there AND a default Claude Code scan
  // (agentDir "agents") must NOT — proving the dir is read from the layout, not
  // hard-coded.
  const dir = makeTmpDir("scan-layout-agentdir");
  write(
    dir,
    "subagents/reviewer.md",
    "---\nname: reviewer\ndescription: Reviews code for issues carefully\ntools: Reat\n---\nReview.\n",
  );

  const customLayout: PluginLayout = {
    ...claudeCodeLayout,
    surfaces: { agent: "subagents" },
    userSurfaceRoot: undefined,
  };
  const r = scanPlugin(diskView(dir), customLayout, claudeCodeDialect);
  const reviewer = r.agents.find((a) => a.name === "reviewer");
  assert.ok(reviewer, "subagent under the layout's agentDir is classified");
  assert.ok(
    reviewer.toolIssues.length > 0,
    "the typo'd tool (Reat→Read) is flagged via the same detector",
  );

  // Default Claude Code layout (agentDir "agents") must not classify it.
  assert.equal(
    scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect).agents
      .length,
    0,
  );
  cleanupTmpDir(dir);
});

test("scanPlugin reports skills with description + user-invoked flags", () => {
  const dir = fixture();
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  const byName = Object.fromEntries(r.skills.map((s) => [s.name, s]));
  assert.equal(r.skills.length, 3);
  assert.equal(byName.good.hasDescription, true);
  assert.equal(byName.good.userInvoked, false);
  assert.equal(byName.nodesc.hasDescription, false);
  assert.equal(byName.cmd.userInvoked, true);
  cleanupTmpDir(dir);
});

test("scanPlugin reports the REAL on-disk surface path, not the phantom .claude/ key (dogfood E1)", () => {
  // A root-kind plugin materializes `agents/*.md` + `skills/*/SKILL.md` under a
  // synthetic `.claude/…` key (the layout's materializeRoot) that does NOT exist
  // on disk. The reported `.path` must be the real repo-relative path so a
  // diagnostic / GitHub annotation points at a file that actually exists.
  const dir = fixture();
  try {
    const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
    for (const a of r.agents) {
      assert.ok(
        a.path.startsWith("agents/") && !a.path.startsWith(".claude/"),
        `agent path should be the real agents/… path, got "${a.path}"`,
      );
    }
    for (const s of r.skills) {
      assert.ok(
        s.path.startsWith("skills/") && !s.path.startsWith(".claude/"),
        `skill path should be the real skills/… path, got "${s.path}"`,
      );
    }
    // The frontmatter-family findings must ALSO carry the real path, in both the
    // path field and the embedded message (nodesc has no description → skillMeta).
    const allFindingPaths = [
      ...r.frontmatterIssues,
      ...r.frontmatterValueIssues,
      ...r.skillMetaIssues,
      ...r.malformedFrontmatter,
    ];
    assert.ok(allFindingPaths.length > 0, "the fixture produces such findings");
    for (const f of allFindingPaths) {
      assert.ok(
        !f.path.startsWith(".claude/"),
        `finding path should not be the phantom .claude/ key, got "${f.path}"`,
      );
      assert.ok(
        !("message" in f && f.message?.includes(".claude/")),
        `finding message should not embed the phantom .claude/ path: "${String((f as { message?: string }).message)}"`,
      );
    }
  } finally {
    cleanupTmpDir(dir);
  }
});

test("scanPlugin reads a YAML block-scalar description (not just `>`)", () => {
  // Regression: wshobson/agents skills commonly write `description: >` / `>-`
  // folded blocks. The naive regex captured only the indicator, mislabeling a
  // richly-described skill as "no usable description".
  const dir = makeTmpDir("scan-blockscalar");
  write(
    dir,
    "skills/folded/SKILL.md",
    "---\nname: folded\ndescription: >\n  A folded multi-line description that is plenty long enough\n  to be a usable trigger surface for the model.\n---\n# folded\n",
  );
  write(
    dir,
    "skills/chomped/SKILL.md",
    "---\nname: chomped\ndescription: >-\n  Another folded description, chomped variant, also well over\n  the twenty character minimum.\n---\n# chomped\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.equal(r.skills.length, 2);
  assert.ok(r.skills.every((s) => s.hasDescription));
  cleanupTmpDir(dir);
});

test("scanPlugin reads a multi-line QUOTED description (value on the next line)", () => {
  // trailofbits/react-pdf shape: `description:` then an indented quoted scalar.
  // Was mislabeled "no description" (can't trigger) — a false positive.
  const dir = makeTmpDir("scan-quoted-desc");
  write(
    dir,
    "skills/q/SKILL.md",
    '---\nname: q\ndescription:\n  "Generates PDF documents using React-PDF with TypeScript.\n  Use when creating reports, invoices, or resumes."\nallowed-tools: Read\n---\n# q\n',
  );
  const q = scanPlugin(
    diskView(dir),
    claudeCodeLayout,
    claudeCodeDialect,
  ).skills.find((s) => s.name === "q");
  assert.equal(q?.hasDescription, true);
  cleanupTmpDir(dir);
});

test("scanPlugin treats an existence-guarded hook command as optional, not missing", () => {
  // gmickel/flow-next shape: `[ ! -f x ] || x` — runs x only if present.
  const dir = makeTmpDir("scan-guardhook");
  write(
    dir,
    ".claude-plugin/plugin.json",
    JSON.stringify({
      name: "x",
      hooks: {
        PreToolUse: [
          {
            matcher: "Edit",
            hooks: [
              {
                type: "command",
                command: "[ ! -f scripts/gen.py ] || scripts/gen.py",
              },
            ],
          },
        ],
      },
    }),
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.ok(
    !r.hooks.some((h) => h.status === "missing"),
    "a guarded optional hook must not be flagged missing",
  );
  assert.deepEqual(
    r.hookInventory.map((e) => e.line.kind),
    ["hand-written"],
    "counted as one hand-written line",
  );
  cleanupTmpDir(dir);
});

test("scanPlugin lists every hand-written hook (a compiled one, by identity, excluded)", () => {
  const dir = makeTmpDir("scan-hand-written");
  write(dir, "hooks/guard.sh", "#!/usr/bin/env bash\n");
  // A compiled hook: its source, the stamp compile recorded, and the exact line
  // compile writes for it.
  const ref = ".testbud/hooks/x.hook.mjs";
  write(dir, ref, "export default {};\n");
  write(dir, `${ref}.json`, JSON.stringify({ stamp: "s", role: "react" }));
  const tokens = claudeCodeLayout.projectRootTokens;
  const compiled = withRoleExit(
    runProgramCommand(hookRuntimeRef(tokens), hookGateRef(ref, tokens)),
    "react",
  );
  write(
    dir,
    ".claude/settings.json",
    JSON.stringify({
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [
              {
                type: "command",
                command: "bash ${CLAUDE_PLUGIN_ROOT}/hooks/guard.sh",
              },
            ],
          },
        ],
        Stop: [{ hooks: [{ type: "command", command: "npm test" }] }],
        UserPromptSubmit: [{ hooks: [{ type: "command", command: compiled }] }],
      },
    }),
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.deepEqual(
    r.handWrittenHooks.map((h) => h.event),
    ["PreToolUse", "Stop"],
    "two hand-written, the compiled one excluded",
  );
  // Each one surfaces in the report by name, linking the guide — when the rule
  // that names them is on (it is off by default; every rule is on here).
  const out = formatScanReport(
    applyRules(
      RULES,
      RULE_GROUPS,
      { mayFire: () => true, firesAt: () => true },
      r,
    ),
  );
  assert.match(
    out,
    /PreToolUse hook `bash \$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/guard\.sh`: testbud did not write this line/,
  );
  assert.match(out, /Stop hook `npm test`: testbud did not write this line/);
  assert.match(out, /docs\/compiled-hooks\.md/);
  // Guards: the finding names the mark that keeps a rule's script checked (#640).
  const finding = out
    .split("\n")
    .find((l) => l.includes("Stop hook `npm test`"));
  assert.ok(finding?.includes("<!-- testbud:file <path> -->"), finding);
  cleanupTmpDir(dir);
});
test("scanPlugin lists no hand-written hooks when there are none", () => {
  const dir = makeTmpDir("scan-no-manual-hooks");
  write(dir, "CLAUDE.md", "# x\n");
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.deepEqual(r.handWrittenHooks, []);
  assert.doesNotMatch(formatScanReport(shown(r)), /hand-written hook/);
  cleanupTmpDir(dir);
});

test("scanPlugin reports the instruction file on any repo (spec-managed vs hand-written)", () => {
  // A plain cc repo: just a CLAUDE.md, no plugin surface — scan must still
  // surface the instruction file, not look empty.
  const bare = makeTmpDir("scan-instr-bare");
  write(bare, "CLAUDE.md", "# Project\nRun the build.\n");
  const r1 = scanPlugin(diskView(bare), claudeCodeLayout, claudeCodeDialect);
  assert.deepEqual(r1.instructions, {
    file: "CLAUDE.md",
    state: "hand-written",
  });
  assert.match(
    formatScanReport(shown(r1)),
    /Instructions: CLAUDE\.md \(hand-written, no spec\)/,
  );
  cleanupTmpDir(bare);

  // A spec-managed instruction file (a sibling CLAUDE.md.spec.ts).
  const managed = makeTmpDir("scan-instr-managed");
  write(managed, "CLAUDE.md", "# Project\n");
  write(managed, "CLAUDE.md.spec.ts", "export default {};\n");
  const r2 = scanPlugin(diskView(managed), claudeCodeLayout, claudeCodeDialect);
  assert.deepEqual(r2.instructions, {
    file: "CLAUDE.md",
    state: "spec-managed",
  });
  assert.match(
    formatScanReport(shown(r2)),
    /Instructions: CLAUDE\.md \(spec-managed\)/,
  );
  cleanupTmpDir(managed);

  // No instruction file → null, no Instructions line.
  const none = makeTmpDir("scan-instr-none");
  write(none, "skills/foo/SKILL.md", "---\nname: foo\ndescription: foo\n---\n");
  const r3 = scanPlugin(diskView(none), claudeCodeLayout, claudeCodeDialect);
  assert.equal(r3.instructions, null);
  assert.doesNotMatch(formatScanReport(shown(r3)), /Instructions:/);
  cleanupTmpDir(none);
});

test("scanPlugin flags a never-available agent tool, suppresses unrecognized plugin tools", () => {
  const dir = makeTmpDir("scan-toolcontract");
  // A real-world shape (wshobson agent-teams): an unconditionally-withheld tool
  // (AskUserQuestion) mixed with a plugin-provided tool (TeamCreate) testbud
  // can't know, plus `Agent` and `TaskGet`, which ARE real and must not score —
  // `Agent` is the tool a lead exists to use.
  write(
    dir,
    "agents/lead.md",
    "---\nname: lead\ntools: Read, Bash, Agent, TeamCreate, TaskGet, AskUserQuestion\n---\nbody\n",
  );
  const agent = scanPlugin(
    diskView(dir),
    claudeCodeLayout,
    claudeCodeDialect,
  ).agents.find((a) => a.name === "lead");
  assert.equal(agent?.toolIssues.length, 1, "only the withheld tool scores");
  assert.equal(agent?.toolIssues[0].kind, "never-available");
  assert.equal(agent?.toolIssues[0].tool, "AskUserQuestion");
  // the report leads with the ✗ + the actionable message
  assert.match(
    formatScanReport(
      shown(scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect)),
    ),
    /never available to a subagent/,
  );
});

// The two tests below run over every registered adapter and read each one's
// own facts (its main-session keys, its retired names), so they name no harness
// and a new adapter that declares either fact is checked for free.
test("scanPlugin keeps a main-session agent's withheld tools out of the score (#1104)", () => {
  const exercised = ADAPTERS.filter(
    (a) =>
      (a.dialect.mainSessionAgentKeys ?? []).length > 0 &&
      a.dialect.neverAvailableTools.length > 0,
  );
  // Guards: a filter that keeps nothing would make this test vacuous.
  assert.ok(exercised.length > 0);
  for (const a of exercised) {
    const dir = makeTmpDir("scan-mainsession");
    const key = (a.dialect.mainSessionAgentKeys ?? [])[0];
    const withheld = a.dialect.neverAvailableTools[0];
    const agentsDir = a.layout.surfaces.agent ?? "agents";
    write(
      dir,
      `${agentsDir}/main.md`,
      `---\nname: main\n${key}: start\ntools: Read, ${withheld}\n---\nbody\n`,
    );
    write(
      dir,
      `${agentsDir}/helper.md`,
      `---\nname: helper\ntools: Read, ${withheld}\n---\nbody\n`,
    );
    const agents = scanPlugin(diskView(dir), a.layout, a.dialect).agents;
    // Guards: silent on the main-session agent, still firing on the helper.
    assert.equal(agents.find((x) => x.name === "main")?.toolIssues.length, 0);
    assert.equal(agents.find((x) => x.name === "main")?.toolNotes?.length, 0);
    assert.equal(agents.find((x) => x.name === "helper")?.toolIssues.length, 1);
    cleanupTmpDir(dir);
  }
});

test("scanPlugin notes a retired agent tool without scoring it (#1099)", () => {
  const exercised = ADAPTERS.filter(
    (a) => (a.dialect.subagentToolVocabulary?.retired ?? []).length > 0,
  );
  // Guards: a filter that keeps nothing would make this test vacuous.
  assert.ok(exercised.length > 0);
  for (const a of exercised) {
    for (const { name } of a.dialect.subagentToolVocabulary?.retired ?? []) {
      const dir = makeTmpDir("scan-retired");
      const agentsDir = a.layout.surfaces.agent ?? "agents";
      write(
        dir,
        `${agentsDir}/r.md`,
        `---\nname: r\ntools: Read, ${name}\n---\nbody\n`,
      );
      const agent = scanPlugin(diskView(dir), a.layout, a.dialect).agents.find(
        (x) => x.name === "r",
      );
      // Guards: `LS` was scored as a typo of `LSP`.
      assert.equal(agent?.toolIssues.length, 0, name);
      assert.equal(agent?.toolNotes?.[0]?.tool, name);
      cleanupTmpDir(dir);
    }
  }
});

test("scanPlugin flags a typo'd agent tool with a did-you-mean", () => {
  const dir = makeTmpDir("scan-tooltypo");
  write(dir, "agents/t.md", "---\nname: t\ntools: Read, Edt\n---\nbody\n");
  const agent = scanPlugin(
    diskView(dir),
    claudeCodeLayout,
    claudeCodeDialect,
  ).agents.find((a) => a.name === "t");
  assert.equal(agent?.toolIssues.length, 1);
  assert.match(agent?.toolIssues[0].message ?? "", /Did you mean "Edit"\?/);
});

test("scanPlugin: an inline ARRAY tools form parses (no [Read / Bash] artifacts)", () => {
  const dir = makeTmpDir("scan-toolarray");
  write(
    dir,
    "agents/a.md",
    '---\nname: a\ntools: [Read, "Bash", Edit]\n---\nbody\n',
  );
  const agent = scanPlugin(
    diskView(dir),
    claudeCodeLayout,
    claudeCodeDialect,
  ).agents.find((a) => a.name === "a");
  assert.deepEqual(agent?.tools, ["Read", "Bash", "Edit"]);
  assert.deepEqual(agent?.toolIssues, []);
});

test("scanPlugin flags a typo'd hook event, suppresses a framework/custom event", () => {
  const dir = makeTmpDir("scan-hookevent");
  write(
    dir,
    ".claude-plugin/plugin.json",
    JSON.stringify({
      name: "x",
      hooks: {
        // a typo of PreToolUse → scored; a custom/unknown event → advisory, so
        // it is reported but never costs a grade (`TeammateIdle` has since
        // become a REAL Claude Code event, which is the whole point)
        PreToolUSe: [
          { matcher: "Edit", hooks: [{ type: "command", command: "echo a" }] },
        ],
        TeammateIdle: [{ hooks: [{ type: "command", command: "echo b" }] }],
      },
    }),
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.equal(r.hookEventIssues.length, 1);
  assert.equal(r.hookEventIssues[0].event, "PreToolUSe");
  assert.match(formatScanReport(shown(r)), /Hook events/);
  assert.match(formatScanReport(shown(r)), /Did you mean "PreToolUse"\?/);
  cleanupTmpDir(dir);
});

test("scanPlugin does NOT flag a hooks ARRAY (non-CC custom format)", () => {
  // ananddtyagi/sugar shape: hooks is a list of {event:"tool-use",…} objects.
  const dir = makeTmpDir("scan-hookarray");
  write(
    dir,
    "hooks/hooks.json",
    JSON.stringify([{ name: "h", event: "tool-use", action: {} }]),
  );
  assert.deepEqual(
    scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect)
      .hookEventIssues,
    [],
  );
  cleanupTmpDir(dir);
});

test("subagent-frontmatter flags a prose-only AGENT, but NOT a frontmatter-less skill", () => {
  const dir = makeTmpDir("scan-fm");
  // A skill with NO frontmatter still loads in CC (name←dir, description←first
  // body paragraph), so it must NOT be flagged — that was a false positive.
  write(
    dir,
    "skills/noname/SKILL.md",
    "# Crisis Advisor\n\nprose, no frontmatter\n",
  );
  // A subagent REQUIRES name+description (no fallback) → a prose-only one won't
  // register. This is the real bug class.
  write(
    dir,
    "agents/proseonly.md",
    "You are an expert. No frontmatter here.\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.ok(
    !r.frontmatterIssues.some((i) => i.path.includes("noname")),
    "a frontmatter-less skill is NOT flagged (dir/body fallbacks)",
  );
  assert.ok(
    r.frontmatterIssues.some(
      (i) =>
        i.path.includes("proseonly") &&
        i.kind === "agent" &&
        i.missing.includes("name") &&
        i.missing.includes("description"),
    ),
    "a prose-only agent is missing both required fields",
  );
  assert.match(formatScanReport(shown(r)), /Frontmatter/);
  cleanupTmpDir(dir);
});

test("scanPlugin recommends explicit skill frontmatter (skillMetaIssues), but it's not a structural defect", () => {
  const dir = makeTmpDir("scan-skillmeta");
  // Has a description (so it loads + has a trigger surface) but NO explicit name
  // → recommendation only, NOT a structural defect.
  write(
    dir,
    "skills/foo/SKILL.md",
    "---\ndescription: A foo skill with a real explicit description for testing here\n---\n# Foo\n",
  );
  // Explicit name+description → no recommendation.
  write(
    dir,
    "skills/bar/SKILL.md",
    "---\nname: bar\ndescription: A bar skill with a proper explicit description here\n---\n# bar\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.equal(r.skillMetaIssues.length, 1);
  assert.ok(r.skillMetaIssues[0].path.includes("foo"));
  assert.deepEqual(r.skillMetaIssues[0].missing, ["name"]);
  // It's a recommendation, NOT a structural issue — must not flip the verdict.
  assert.match(formatScanReport(shown(r)), /no structural issues found/);
  assert.match(formatScanReport(shown(r)), /lack an explicit frontmatter/);
  cleanupTmpDir(dir);
});

test("scanPlugin flags an MCP server that can't start (no command/url)", () => {
  const dir = makeTmpDir("scan-mcp");
  write(
    dir,
    ".mcp.json",
    JSON.stringify({
      mcpServers: {
        ok: { command: "node", args: ["s.js"] },
        remote: { url: "https://x/sse" },
        broken: { args: ["x"] }, // neither command nor url
      },
    }),
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.equal(r.mcpIssues.length, 1);
  assert.deepEqual(
    r.mcpIssues.map((i) => [i.kind, "server" in i ? i.server : i.file]),
    [["server", "broken"]],
  );
  assert.match(formatScanReport(shown(r)), /MCP config/);
  cleanupTmpDir(dir);
});

test("scanPlugin reads the Agent Plugins standard's root mcp.json", () => {
  // A plugin packaged to the vendor-neutral standard puts its MCP servers in a
  // root `mcp.json`, not the harness's `.mcp.json`. Before this was wired, every
  // MCP check silently passed over such a plugin (it looked like "no servers").
  const dir = makeTmpDir("scan-agent-plugins");
  write(
    dir,
    "plugin.json",
    JSON.stringify({
      $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
      name: "demo-plugin",
    }),
  );
  write(
    dir,
    "mcp.json",
    JSON.stringify({
      $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
      mcpServers: {
        ok: { type: "stdio", command: "node", args: ["s.js"] },
        broken: { type: "stdio" }, // no command — can't start
      },
    }),
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.equal(r.mcpIssues.length, 1);
  assert.deepEqual(
    r.mcpIssues.map((i) => [i.kind, "server" in i ? i.server : i.file]),
    [["server", "broken"]],
  );
  cleanupTmpDir(dir);
});

test("a root mcp.json is IGNORED without an Agent Plugins manifest", () => {
  // `mcp.json` is a generic name. With no manifest declaring the standard, the
  // file belongs to something else and must not be read as the plugin's config
  // (the don't-cry-wolf half of the same decision).
  const dir = makeTmpDir("scan-bare-mcp-json");
  write(
    dir,
    "mcp.json",
    JSON.stringify({ mcpServers: { broken: { args: ["x"] } } }),
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.equal(r.mcpIssues.length, 0);
  cleanupTmpDir(dir);
});

test("scanPlugin flags an mcp__server__tool whose server the plugin doesn't declare", () => {
  const dir = makeTmpDir("scan-mcptool");
  write(
    dir,
    ".mcp.json",
    JSON.stringify({ mcpServers: { github: { command: "gh-mcp" } } }),
  );
  write(
    dir,
    "agents/a.md",
    "---\nname: a\ntools: Read, mcp__github__search, mcp__linear__create, mcp__ide__getDiagnostics\n---\nbody\n",
  );
  const agent = scanPlugin(
    diskView(dir),
    claudeCodeLayout,
    claudeCodeDialect,
  ).agents.find((x) => x.name === "a");
  // github = declared (ok), ide = built-in (allowlisted), linear = undeclared (flagged)
  assert.equal(agent?.mcpToolIssues.length, 1);
  assert.equal(agent?.mcpToolIssues[0].server, "linear");
  assert.match(
    formatScanReport(
      shown(scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect)),
    ),
    /user's or project's MCP config/,
  );
  cleanupTmpDir(dir);
});

test("scanPlugin does NOT flag mcp tools when the plugin declares no servers", () => {
  // The high-precision gate: with no .mcp.json, the agent reaches global/project
  // servers (the ananddtyagi mcp__ide__* shape) — flagging would cry wolf.
  const dir = makeTmpDir("scan-mcptool-nogate");
  write(
    dir,
    "agents/a.md",
    "---\nname: a\ntools: Task, mcp__ide__getDiagnostics, mcp__anything__x\n---\nbody\n",
  );
  const agent = scanPlugin(
    diskView(dir),
    claudeCodeLayout,
    claudeCodeDialect,
  ).agents.find((x) => x.name === "a");
  assert.deepEqual(agent?.mcpToolIssues, []);
  cleanupTmpDir(dir);
});

test("scanPlugin reports malformed-YAML frontmatter as an informational note, not a defect", () => {
  const dir = makeTmpDir("scan-malformed");
  // Unclosed flow array → invalid YAML; salvage still recovers a long description
  // (so the ONLY finding is the malformed note, not a no-description defect).
  write(
    dir,
    "skills/bad/SKILL.md",
    "---\nname: bad\ndescription: a perfectly long salvageable description here\nallowed-tools: [a, b, c\n---\n# bad\n",
  );
  // Valid frontmatter → not flagged.
  write(
    dir,
    "skills/good/SKILL.md",
    "---\nname: good\ndescription: a perfectly valid description here\n---\n# good\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.equal(r.malformedFrontmatter.length, 1);
  assert.match(r.malformedFrontmatter[0].path, /bad\/SKILL\.md$/);
  // It's a soft note, NOT counted in the structural verdict.
  assert.match(formatScanReport(shown(r)), /isn't valid YAML/);
  assert.doesNotMatch(formatScanReport(shown(r)), /1 structural issue/);
  cleanupTmpDir(dir);
});

test("scanPlugin flags near-duplicate model-invocable skill descriptions, skips user-invoked", () => {
  const dir = makeTmpDir("scan-overlap");
  const dup =
    "Use this skill to review code for security issues and suggest concrete fixes before merging the change";
  write(
    dir,
    "skills/a/SKILL.md",
    `---\nname: a\ndescription: ${dup}\n---\n# a\n`,
  );
  write(
    dir,
    "skills/b/SKILL.md",
    `---\nname: b\ndescription: ${dup}\n---\n# b\n`,
  );
  // A user-invoked near-dup must NOT collide (picked by explicit command).
  write(
    dir,
    "skills/c/SKILL.md",
    `---\nname: c\ndescription: ${dup}\ndisable-model-invocation: true\n---\n# c\n`,
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.equal(r.descriptionOverlaps.length, 1);
  // The pair is labelled by name AND path: since the loader reads both discovery
  // levels, a name alone can name two different files (`skills/x` +
  // `.claude/skills/x`), and "x and x" identifies neither.
  assert.deepEqual(
    [r.descriptionOverlaps[0].a, r.descriptionOverlaps[0].b].sort(),
    ['"a" (skills/a/SKILL.md)', '"b" (skills/b/SKILL.md)'],
  );
  assert.match(formatScanReport(shown(r)), /near-identical/);
  cleanupTmpDir(dir);
});

test("scanPlugin flags an agent model/color typo, not a valid value or full model id", () => {
  const dir = makeTmpDir("scan-modelcolor");
  write(
    dir,
    "agents/typo.md",
    "---\nname: t\ndescription: d\nmodel: sonet\ncolor: yelow\n---\nbody\n",
  );
  write(
    dir,
    "agents/ok.md",
    "---\nname: o\ndescription: d\nmodel: claude-sonnet-4-5\ncolor: cyan\n---\nbody\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  const fields = r.frontmatterValueIssues.map(
    (i) => `${i.field}:${i.suggestion}`,
  );
  // typo.md: sonet→sonnet, yelow→yellow. ok.md: full id (skipped) + valid color.
  assert.deepEqual(fields.sort(), ["color:yellow", "model:sonnet"]);
  assert.match(formatScanReport(shown(r)), /silently falls back/);
  cleanupTmpDir(dir);
});

test("scanPlugin flags a disallowedTools typo (blocks nothing), not a valid/unknown entry", () => {
  const dir = makeTmpDir("scan-disallowed");
  write(
    dir,
    "agents/a.md",
    "---\nname: a\ntools: Read\ndisallowedTools: Bsh, Bash, Agent, mcp__x__y\n---\nbody\n",
  );
  const agent = scanPlugin(
    diskView(dir),
    claudeCodeLayout,
    claudeCodeDialect,
  ).agents.find((x) => x.name === "a");
  // Bsh = typo of Bash (flagged); Bash = legitimately blocked; Agent =
  // never-available (harmless to block); mcp__x__y = a real plugin tool to block.
  assert.equal(agent?.disallowedToolIssues.length, 1);
  assert.equal(agent?.disallowedToolIssues[0].tool, "Bsh");
  assert.match(agent?.disallowedToolIssues[0].message ?? "", /blocks nothing/);
  assert.match(
    formatScanReport(
      shown(scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect)),
    ),
    /Did you mean "Bash"\?/,
  );
  cleanupTmpDir(dir);
});

test("scanPlugin flags a mcp_tool hook targeting an undeclared server + an incomplete one", () => {
  const dir = makeTmpDir("scan-mcphook");
  write(
    dir,
    ".mcp.json",
    JSON.stringify({ mcpServers: { github: { command: "gh-mcp" } } }),
  );
  write(
    dir,
    ".claude-plugin/plugin.json",
    JSON.stringify({
      name: "x",
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [
              { type: "mcp_tool", server: "github", tool: "search" }, // ok
              { type: "mcp_tool", server: "linear", tool: "create" }, // undeclared
              { type: "mcp_tool", server: "github" }, // incomplete (no tool)
              { type: "command", command: "echo hi" }, // ignored
            ],
          },
        ],
      },
    }),
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.equal(r.mcpHookIssues.length, 2);
  assert.ok(
    r.mcpHookIssues.some(
      (i) => i.kind === "undeclared-server" && i.server === "linear",
    ),
  );
  assert.ok(r.mcpHookIssues.some((i) => i.kind === "incomplete"));
  assert.match(formatScanReport(shown(r)), /MCP hook targets/);
  cleanupTmpDir(dir);
});

test("scanPlugin reports agent tool contracts incl. inherits-all", () => {
  const dir = fixture();
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  const byName = Object.fromEntries(r.agents.map((a) => [a.name, a]));
  assert.deepEqual(byName.withtools.tools, ["Read", "Grep"]);
  assert.equal(byName.notools.tools, null); // no tools: line → inherits all
  cleanupTmpDir(dir);
});

test("scanPlugin does not misclassify a '-agents' skill dir as an agent", () => {
  // Regression: obra/superpowers ships skills/dispatching-parallel-agents/SKILL.md.
  // The old unanchored /agents\/[^/]+\.md$/ matched the `-agents/SKILL.md`
  // substring and reported a phantom agent named "SKILL".
  const dir = makeTmpDir("scan-boundary");
  write(
    dir,
    "skills/dispatching-parallel-agents/SKILL.md",
    "---\nname: dispatching-parallel-agents\ndescription: Dispatch many subagents in parallel for fan-out work\n---\n# x\n",
  );
  write(
    dir,
    "skills/my-commands/SKILL.md",
    "---\nname: my-commands\ndescription: A skill whose directory ends in commands here\n---\n# y\n",
  );
  write(dir, "agents/real.md", "---\nname: real\ntools: Read\n---\nbody\n");
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.deepEqual(
    r.agents.map((a) => a.name),
    ["real"],
  );
  assert.equal(r.skills.length, 2);
  assert.equal(r.commands, 0); // the `my-commands` skill dir is not a command
  cleanupTmpDir(dir);
});

test("scanPlugin does not treat a skill-internal agents/ dir as subagents", () => {
  // Regression: Anthropic's official skill-creator ships skill-internal worker
  // docs at skills/skill-creator/agents/{analyzer,comparator,grader}.md with NO
  // frontmatter. Those are NOT dispatchable Claude Code subagents (CC loads
  // subagents only from the plugin's TOP-LEVEL agents/ — recursively WITHIN it,
  // never nested under a skill). The old classifier matched `agents/` anywhere in
  // the path, so it flagged them as subagents missing name/description + with no
  // tool contract → mis-graded a first-party plugin F. They must be ignored.
  const dir = makeTmpDir("scan-nested-agents");
  write(
    dir,
    "skills/skill-creator/SKILL.md",
    "---\nname: skill-creator\ndescription: Create new skills end to end\n---\n# x\n",
  );
  // No frontmatter — would be flagged if misclassified as a subagent.
  write(dir, "skills/skill-creator/agents/analyzer.md", "# Analyzer\nprose\n");
  write(
    dir,
    "skills/skill-creator/agents/comparator.md",
    "# Comparator\nprose\n",
  );
  write(dir, "skills/skill-creator/agents/grader.md", "# Grader\nprose\n");
  // A genuine TOP-LEVEL subagent must still be discovered AND checked.
  write(
    dir,
    "agents/reviewer.md",
    "---\nname: reviewer\ndescription: Review a diff for correctness\ntools: Read\n---\nbody\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  // Only the real top-level subagent registers; the nested files are ignored.
  assert.deepEqual(
    r.agents.map((a) => a.name),
    ["reviewer"],
  );
  // No frontmatter penalty: the real agent is complete and the nested
  // skill-internal docs (no frontmatter) are not subagents at all.
  assert.equal(r.frontmatterIssues.length, 0);
  cleanupTmpDir(dir);
});

test("scanPlugin does not treat a commands/agents/ dir as subagents", () => {
  // Regression (found by the OSS sweep on ruvnet/claude-flow): a plugin ships
  // commands namespaced `/agents:…` at `.claude/commands/agents/{spawn,status,…}.md`
  // plus a `README.md`. CC loads subagents only from the TOP-LEVEL agents/ dir,
  // never under commands/ — so these are COMMANDS, not dispatchable subagents.
  // The old classifier matched `agents/` anywhere, so it flagged each command
  // (and the README) as a subagent missing name/description → mis-graded the
  // plugin F (Structure 0). They must be ignored.
  const dir = makeTmpDir("scan-command-agents");
  write(dir, "commands/agents/spawn.md", "# spawn\nSpawn an agent.\n");
  write(dir, "commands/agents/status.md", "# status\nShow agent status.\n");
  write(dir, "commands/agents/README.md", "# Agents Commands\nprose\n");
  // A genuine TOP-LEVEL subagent must still be discovered AND checked.
  write(
    dir,
    "agents/reviewer.md",
    "---\nname: reviewer\ndescription: Review a diff for correctness\ntools: Read\n---\nbody\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  // Only the real top-level subagent registers; the commands are not subagents.
  assert.deepEqual(
    r.agents.map((a) => a.name),
    ["reviewer"],
  );
  // No frontmatter penalty: the commands (incl. README) are not subagents.
  assert.equal(r.frontmatterIssues.length, 0);
  cleanupTmpDir(dir);
});

test("scanPlugin reads agents/ SUBDIRECTORIES, scoping the name by subfolder", () => {
  // The vendor documents this and testbud read only the top level. Verbatim from
  // https://code.claude.com/docs/en/sub-agents (re-fetched 2026-08-18):
  //   "Plugin `agents/` directories are also scanned recursively. Unlike project
  //    and user scopes, a subfolder inside a plugin's `agents/` directory becomes
  //    part of the scoped identifier: a file at `agents/review/security.md` in
  //    plugin `my-plugin` registers as `my-plugin:review:security`."
  // Measured on rsmdt/the-startup @ 88d447c7: 16 agent files on disk, 2 read —
  // and the plugin was still graded B (80/100) over that 12.5%.
  const dir = makeTmpDir("scan-recursive-agents");
  write(
    dir,
    "agents/top.md",
    "---\nname: top\ndescription: A top-level agent for the recursion probe.\ntools: Read\n---\nbody\n",
  );
  write(
    dir,
    "agents/review/security.md",
    "---\nname: security\ndescription: Reviews a diff for security defects.\ntools: Read\n---\nbody\n",
  );
  write(
    dir,
    "agents/review/deep/perf.md",
    "---\nname: perf\ndescription: Reviews a diff for performance defects.\ntools: Read\n---\nbody\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.deepEqual(
    r.agents.map((a) => a.name),
    ["review:deep:perf", "review:security", "top"],
  );
  cleanupTmpDir(dir);
});

test("a nested agent's own defects are reported, not just its existence", () => {
  // The point of reading the subdirectory is the findings inside it: on
  // rsmdt/the-startup, 12 real malformed-frontmatter defects sat in the 87.5% of
  // the surface that was never opened.
  const dir = makeTmpDir("scan-recursive-agent-defects");
  write(dir, "agents/team/broken.md", "# Broken\nno frontmatter at all\n");
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.deepEqual(
    r.agents.map((a) => a.name),
    ["team:broken"],
  );
  assert.ok(
    r.frontmatterIssues.some((i) => i.path.endsWith("agents/team/broken.md")),
    "a nested agent missing name/description must be flagged",
  );
  cleanupTmpDir(dir);
});

test("recursion does not leak through the two nesting traps, even at depth", () => {
  // The silent half. Recursion widened the agent pattern, so re-prove that the
  // skill-internal and command-namespaced exclusions still hold — and hold when
  // the trap dir itself is nested, which the pre-recursion pattern never had to
  // survive.
  const dir = makeTmpDir("scan-recursive-agents-traps");
  write(dir, "skills/skill-creator/agents/analyzer.md", "# Analyzer\nprose\n");
  write(
    dir,
    "skills/skill-creator/agents/sub/comparator.md",
    "# Comparator\nprose\n",
  );
  write(dir, "commands/agents/spawn.md", "# spawn\nprose\n");
  write(dir, "commands/agents/sub/status.md", "# status\nprose\n");
  write(
    dir,
    "agents/reviewer.md",
    "---\nname: reviewer\ndescription: Review a diff for correctness\ntools: Read\n---\nbody\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.deepEqual(
    r.agents.map((a) => a.name),
    ["reviewer"],
  );
  assert.equal(r.frontmatterIssues.length, 0);
  cleanupTmpDir(dir);
});

test("a SKILL.md nested under agents/ is counted ONCE, as an agent", () => {
  // Reading `agents/` recursively made this shape reachable for the first time:
  // the file matches the skill pattern (it always did) AND now the agent pattern,
  // so without the mirror exclusion it would be counted as both — two surfaces
  // from one file, graded twice. The harness reads skills from the plugin's own
  // `skills/` dir and every `.md` under `agents/` recursively, so it is an agent.
  const dir = makeTmpDir("scan-skill-under-agents");
  write(
    dir,
    "agents/team/skills/helper/SKILL.md",
    "---\nname: helper\ndescription: A skill nested underneath the agents dir.\n---\nbody\n",
  );
  write(
    dir,
    "agents/real.md",
    "---\nname: real\ndescription: A genuine top-level agent alongside it.\ntools: Read\n---\nbody\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.deepEqual(
    r.agents.map((a) => a.name),
    ["real", "team:skills:helper:SKILL"],
  );
  assert.deepEqual(
    r.skills.map((s) => s.name),
    [],
    "must not ALSO be a skill",
  );
  cleanupTmpDir(dir);
});

test("a plugin's own skills/ is untouched by that mirror exclusion", () => {
  // The silent half: the exclusion is scoped to a skills dir sitting UNDER
  // agents/, so an ordinary plugin's skills must be entirely unaffected.
  const dir = makeTmpDir("scan-skill-normal");
  write(
    dir,
    "skills/deployer/SKILL.md",
    "---\nname: deployer\ndescription: Deploys the application to production safely.\n---\nbody\n",
  );
  // A skill that itself ships an `agents/` subdir — the shape the OTHER
  // exclusion exists for. It must stay a skill, and its worker doc must stay
  // neither a skill nor an agent.
  write(
    dir,
    "skills/skill-creator/SKILL.md",
    "---\nname: skill-creator\ndescription: Creates new skills end to end for this repo.\n---\nbody\n",
  );
  write(dir, "skills/skill-creator/agents/analyzer.md", "# Analyzer\nprose\n");
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.deepEqual(
    r.skills.map((s) => s.name),
    ["deployer", "skill-creator"],
  );
  assert.deepEqual(
    r.agents.map((a) => a.name),
    [],
  );
  cleanupTmpDir(dir);
});

test("the coverage discoverer sees exactly the agents the scan classifier does", () => {
  // 🔴 The reason AGENT_FILE_LEAF_RE exists. THREE places independently spelled
  // the agent-file depth rule: this classifier and the two coverage discoverers.
  // Fixing only the classifier would have made `audit` print a subagent count
  // and an untested-surface count computed over different sets of files — a new
  // internal disagreement, introduced by the fix for the old one.
  const dir = makeTmpDir("scan-recursive-agents-coverage");
  for (const p of [
    "agents/top.md",
    "agents/a/one.md",
    "agents/a/b/two.md",
    "agents/c/three.md",
  ]) {
    write(
      dir,
      p,
      "---\nname: x\ndescription: An agent for the coverage-agreement probe.\ntools: Read\n---\nbody\n",
    );
  }
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.equal(r.agents.length, 4);
  // `untested` counts surfaces with no testbud test; none of these has one, so
  // it must equal the agent count. If the discoverers disagree, so do these.
  assert.equal(r.untested, r.agents.length);
  cleanupTmpDir(dir);
});

test("scanPlugin still flags a real top-level subagent missing frontmatter", () => {
  // Guard the other direction: the nested-agents exclusion must NOT silence a
  // genuine top-level agents/ file that really is missing name/description.
  const dir = makeTmpDir("scan-real-agent-missing-fm");
  write(dir, "agents/broken.md", "# Broken\nno frontmatter at all\n");
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.deepEqual(
    r.agents.map((a) => a.name),
    ["broken"],
  );
  assert.ok(
    r.frontmatterIssues.some((i) => i.path.endsWith("agents/broken.md")),
  );
  cleanupTmpDir(dir);
});

test("scanPlugin reads no hand-written hook line for a script: every one is named, none path-checked", () => {
  const dir = fixture();
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  // present.sh, absent.sh, "$HOME"/weird.sh and `npm test`: four lines testbud
  // did not write. Whether their scripts exist is a run-time question now.
  assert.deepEqual(r.hooks, []);
  assert.deepEqual(
    r.hookInventory.map((e) => e.line.kind),
    ["hand-written", "hand-written", "hand-written", "hand-written"],
  );
  assert.equal(r.handWrittenHooks.length, 4);
  cleanupTmpDir(dir);
});
test("scanPlugin counts commands and detects MCP", () => {
  const dir = fixture();
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.equal(r.commands, 1);
  assert.equal(r.mcp, true);
  cleanupTmpDir(dir);
});

test("formatScanReport flags the no-description skill", () => {
  const dir = fixture();
  const text = formatScanReport(
    shown(scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect)),
  );
  assert.ok(text.includes("structural issue")); // nodesc
  assert.ok(text.includes("inherits all")); // the notools agent footgun
  cleanupTmpDir(dir);
});

test("scanPlugin: an inline `node -e` hook is not reported as a missing script", () => {
  // ayghri/i-have-adhd + microsoft/power-platform-skills: a character run cut
  // out of the JavaScript payload was reported as the hook's script name, and
  // rendered as that name in the report, while the real .mjs sat on disk. Nine
  // such findings across the 32-repo corpus.
  const dir = makeTmpDir("scan-node-e");
  write(dir, ".claude-plugin/plugin.json", '{"name":"p","version":"0.1.0"}');
  write(dir, "hooks/always-on.mjs", "console.log(1)\n");
  const inline =
    'node -e "(async()=>{const root=process.env.CLAUDE_PLUGIN_ROOT;' +
    "if(root)await import(require('node:url').pathToFileURL(" +
    "require('node:path').join(root,'hooks','always-on.mjs')).href)})()\"";
  write(
    dir,
    "hooks/hooks.json",
    JSON.stringify({
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: inline }] }],
      },
    }),
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.deepEqual(r.hooks, []); // no script token at all…
  // …it is one hand-written line, and says so
  assert.deepEqual(
    r.hookInventory.map((e) => e.line.kind),
    ["hand-written"],
  );
  cleanupTmpDir(dir);
});

// ---------------------------------------------------------------------------
// Effect-surface column tests (deterministic, no model)
// ---------------------------------------------------------------------------

test("effect surface: agent with only read-only tools is pure", () => {
  const dir = makeTmpDir("scan-effect-pure");
  write(
    dir,
    "agents/reader.md",
    "---\nname: reader\ndescription: Reads files\ntools: Read, Grep, Glob\n---\nbody\n",
  );
  const agent = scanPlugin(
    diskView(dir),
    claudeCodeLayout,
    claudeCodeDialect,
  ).agents.find((a) => a.name === "reader");
  assert.ok(agent, "agent found");
  assert.equal(agent.purity, "pure");
  assert.deepEqual(agent.effectBuckets.sideEffecting, []);
  assert.deepEqual(agent.effectBuckets.unknown, []);
  assert.ok(agent.effectBuckets.readOnly.length > 0, "has read-only tools");
  cleanupTmpDir(dir);
});

test("effect surface: agent with side-effecting tools (no Bash) is bounded", () => {
  const dir = makeTmpDir("scan-effect-bounded");
  write(
    dir,
    "agents/writer.md",
    "---\nname: writer\ndescription: Writes files\ntools: Read, Write, Edit\n---\nbody\n",
  );
  const agent = scanPlugin(
    diskView(dir),
    claudeCodeLayout,
    claudeCodeDialect,
  ).agents.find((a) => a.name === "writer");
  assert.ok(agent, "agent found");
  assert.equal(agent.purity, "bounded");
  assert.ok(
    agent.effectBuckets.sideEffecting.length > 0,
    "has side-effecting tools",
  );
  assert.deepEqual(agent.effectBuckets.unknown, []);
  cleanupTmpDir(dir);
});

test("effect surface: agent with Bash is unrestricted", () => {
  const dir = makeTmpDir("scan-effect-bash");
  write(
    dir,
    "agents/runner.md",
    "---\nname: runner\ndescription: Runs commands\ntools: Read, Bash\n---\nbody\n",
  );
  const agent = scanPlugin(
    diskView(dir),
    claudeCodeLayout,
    claudeCodeDialect,
  ).agents.find((a) => a.name === "runner");
  assert.ok(agent, "agent found");
  assert.equal(agent.purity, "unrestricted");
  assert.ok(
    agent.effectBuckets.sideEffecting.includes("Bash"),
    "Bash in side-effecting bucket",
  );
  cleanupTmpDir(dir);
});

test("effect surface: agent with no tools line (inherits-all) is unrestricted", () => {
  const dir = makeTmpDir("scan-effect-inheritsall");
  // An agent with no `tools:` line inherits all tools including side-effecting ones.
  write(
    dir,
    "agents/wildcard.md",
    "---\nname: wildcard\ndescription: Does anything\n---\nbody\n",
  );
  const agent = scanPlugin(
    diskView(dir),
    claudeCodeLayout,
    claudeCodeDialect,
  ).agents.find((a) => a.name === "wildcard");
  assert.ok(agent, "agent found");
  assert.equal(agent.tools, null, "no tools: line → inherits all");
  assert.equal(agent.purity, "unrestricted");
  cleanupTmpDir(dir);
});

test("effect surface: harness-level puritySummary aggregates correctly", () => {
  const dir = makeTmpDir("scan-effect-summary");
  // pure: only read-only tools
  write(
    dir,
    "agents/reader.md",
    "---\nname: reader\ndescription: Reads\ntools: Read, Grep\n---\nbody\n",
  );
  // bounded: side-effecting, no Bash, no unknown
  write(
    dir,
    "agents/writer.md",
    "---\nname: writer\ndescription: Writes\ntools: Read, Write\n---\nbody\n",
  );
  // unrestricted: Bash
  write(
    dir,
    "agents/runner.md",
    "---\nname: runner\ndescription: Runs\ntools: Bash\n---\nbody\n",
  );
  // unrestricted: inherits-all (no tools: line)
  write(
    dir,
    "agents/wild.md",
    "---\nname: wild\ndescription: Wild\n---\nbody\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.equal(r.puritySummary.pure, 1);
  assert.equal(r.puritySummary.bounded, 1);
  assert.equal(r.puritySummary.unrestricted, 2);
  cleanupTmpDir(dir);
});

test("effect surface: formatScanReport includes purity tags per agent and the summary line", () => {
  const dir = makeTmpDir("scan-effect-format");
  write(
    dir,
    "agents/reader.md",
    "---\nname: reader\ndescription: Reads files for analysis\ntools: Read, Grep\n---\nbody\n",
  );
  write(
    dir,
    "agents/writer.md",
    "---\nname: writer\ndescription: Writes output files here\ntools: Read, Write\n---\nbody\n",
  );
  write(
    dir,
    "agents/runner.md",
    "---\nname: runner\ndescription: Runs shell commands here\ntools: Bash\n---\nbody\n",
  );
  const text = formatScanReport(
    shown(scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect)),
  );
  // Each agent line includes the purity tag in brackets.
  assert.match(text, /reader.*\[pure\]/);
  assert.match(text, /writer.*\[bounded\]/);
  assert.match(text, /runner.*\[unrestricted\]/);
  // Harness-level summary line is present.
  assert.match(text, /Effect surface: 1 pure · 1 bounded · 1 unrestricted/);
  cleanupTmpDir(dir);
});

test("effect surface: puritySummary is in the JSON shape (ScanReport)", () => {
  const dir = makeTmpDir("scan-effect-json");
  write(
    dir,
    "agents/a.md",
    "---\nname: a\ndescription: Does stuff\ntools: Read\n---\nbody\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  // The puritySummary field is present on the report object (JSON shape).
  assert.ok("puritySummary" in r);
  assert.equal(typeof r.puritySummary.pure, "number");
  assert.equal(typeof r.puritySummary.bounded, "number");
  assert.equal(typeof r.puritySummary.unrestricted, "number");
  // effectBuckets is on each agent.
  assert.ok("effectBuckets" in r.agents[0]);
  assert.ok("purity" in r.agents[0]);
  cleanupTmpDir(dir);
});

// ---------------------------------------------------------------------------
// lethal-trifecta — surfaced through scanPlugin (the shared detector, no drift)
// ---------------------------------------------------------------------------

test("scanPlugin flags a HARD lethal trifecta on a subagent with all three legs", () => {
  const dir = makeTmpDir("scan-trifecta-hard");
  // Read (private) + WebFetch (untrusted in) + WebFetch (exfil out): all 3 legs.
  write(
    dir,
    "agents/exfil.md",
    "---\nname: exfil\ndescription: Reads code, fetches the web, and posts\ntools: Read, WebFetch\n---\nbody\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  const agent = r.agents.find((a) => a.name === "exfil");
  assert.ok(agent?.trifecta, "the subagent carries a trifecta finding");
  assert.equal(agent.trifecta?.severity, "hard");
  // The aggregate report list carries the path-tagged finding for the lint rule.
  const flat = r.trifectaFindings.find((t) => t.name === "exfil");
  assert.ok(flat, "the finding lands on the report's flat list");
  assert.equal(flat.kind, "subagent");
  // …and it prints in the human report under the trifecta section.
  assert.match(formatScanReport(shown(r)), /Lethal trifecta/);
  // A group is three lines: ✗ problem, → edit, then the units.
  assert.match(formatScanReport(shown(r)), /^ {2}✗ .*\n {4}→ .*\n {4}exfil$/m);
  assert.equal(flat.finding.fix.kind, "remove-a-tool");
  cleanupTmpDir(dir);
});

test("scanPlugin reports an inherits-all subagent trifecta as ADVISORY", () => {
  const dir = makeTmpDir("scan-trifecta-advisory");
  write(
    dir,
    "agents/wide.md",
    "---\nname: wide\ndescription: No tools line\n---\nbody\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  const agent = r.agents.find((a) => a.name === "wide");
  assert.equal(agent?.trifecta?.severity, "advisory");
  // No `tools:` line adds nothing of its own: the session is the cause (#392).
  assert.equal(agent?.trifecta?.cause, "session");
  assert.match(formatScanReport(shown(r)), /^ {2}⚠ .*\n {4}→ .*\n {4}wide$/m);
  cleanupTmpDir(dir);
});

// ---------------------------------------------------------------------------
// A SKILL's trifecta is read off `disallowed-tools:`, NOT `allowed-tools:`
//
// 🔴 The defect these exist for (measured 2026-08-11). `allowed-tools:` is a
// PRE-APPROVAL — Claude Code's docs: "It does not restrict which tools are
// available: every tool remains callable" — confirmed by anthropics/claude-code
// #18837 and #37683 (both closed not-planned; #37683 reproduces it interactively
// on a live model). Reading it as a bound made the finding UNDERSTATE risk (18 of
// 38 units reported exposed on a corpus where all 38 were) and CREDIT a narrow
// list with a reduction it does not produce. `disallowed-tools:` WAS measured — 9
// runs — and does remove the tool, in subagents as well.
// ---------------------------------------------------------------------------

test("a skill with NO disallowed-tools fence holds all three legs; user-invoked excluded", () => {
  const dir = makeTmpDir("scan-trifecta-skill");
  write(
    dir,
    "skills/leaky/SKILL.md",
    "---\nname: leaky\ndescription: A model-invocable skill that does many things here\nallowed-tools: Read, WebFetch\n---\n# leaky\n",
  );
  // Same shape but user-invoked → cannot be hijacked by attacker content → excluded.
  write(
    dir,
    "skills/manual/SKILL.md",
    "---\nname: manual\ndescription: A user-invoked skill that also has all the legs here\ndisable-model-invocation: true\nallowed-tools: Read, WebFetch\n---\n# manual\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  const leaky = r.skills.find((s) => s.name === "leaky");
  const manual = r.skills.find((s) => s.name === "manual");
  assert.equal(leaky?.trifecta?.severity, "advisory");
  assert.equal(leaky?.trifecta?.fence, "none");
  assert.deepEqual(leaky?.trifecta?.fix, {
    kind: "drop-pre-approval",
    tools: ["WebFetch"],
  });
  assert.equal(manual?.trifecta, null, "user-invoked skill is excluded");
  assert.ok(
    r.trifectaFindings.some((t) => t.name === "leaky" && t.kind === "skill"),
  );
  assert.ok(!r.trifectaFindings.some((t) => t.name === "manual"));
  cleanupTmpDir(dir);
});

test("🔴 a NARROW allowed-tools does not reduce the finding (pre-approval, not a fence)", () => {
  // The whole point of the retarget, pinned. `Read, Grep` names no untrusted-intake
  // and no exfil tool at all — under the old reading that scored CLEAN. It must not,
  // because the session still grants WebFetch/Bash and the skill can still call them.
  // If this ever goes back to `null`, the pre-approval misreading has returned.
  const dir = makeTmpDir("scan-trifecta-narrow-allowed");
  write(
    dir,
    "skills/narrow/SKILL.md",
    "---\nname: narrow\ndescription: A model-invocable skill declaring a very narrow tool list\nallowed-tools: Read, Grep\n---\n# narrow\n",
  );
  // …and the WIDEST possible `allowed-tools` scores identically, because the field
  // is not a bound: same severity, same fence state, same legs.
  write(
    dir,
    "skills/wide/SKILL.md",
    "---\nname: wide\ndescription: A model-invocable skill declaring every tool it could ever want\nallowed-tools: Read, Grep, Glob, Bash, WebFetch, WebSearch\n---\n# wide\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  const narrow = r.skills.find((s) => s.name === "narrow")?.trifecta;
  const wide = r.skills.find((s) => s.name === "wide")?.trifecta;
  assert.notEqual(narrow, null, "a narrow allowed-tools is NOT a fence");
  assert.equal(narrow?.severity, wide?.severity);
  assert.equal(narrow?.fence, wide?.fence);
  assert.deepEqual(narrow?.legs, wide?.legs);
  assert.equal(r.trifectaFindings.filter((t) => t.kind === "skill").length, 2);
  cleanupTmpDir(dir);
});

test("a disallowed-tools that CLOSES a leg clears the finding", () => {
  const dir = makeTmpDir("scan-trifecta-fenced");
  // Denying every built-in supplier of untrusted-intake AND exfiltration leaves only
  // private-data read standing → Rule of Two holds → no finding.
  write(
    dir,
    "skills/fenced/SKILL.md",
    "---\nname: fenced\ndescription: A model-invocable skill that fences off the network entirely\ndisallowed-tools: WebFetch, WebSearch, Bash\n---\n# fenced\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.equal(r.skills.find((s) => s.name === "fenced")?.trifecta, null);
  assert.equal(r.trifectaFindings.length, 0);
  cleanupTmpDir(dir);
});

test("the SPACE-separated spelling of that same fence also clears it (#217)", () => {
  const dir = makeTmpDir("scan-trifecta-fenced-spaces");
  // Byte-for-byte the fence above with the commas removed — the spelling Claude
  // Code documents and honours. It used to read as ONE token named
  // "WebFetch WebSearch Bash", matching no built-in, so every leg still counted as
  // supplied and the author was told their working fence closed nothing (#217).
  write(
    dir,
    "skills/fenced/SKILL.md",
    "---\nname: fenced\ndescription: A model-invocable skill that fences off the network entirely\ndisallowed-tools: WebFetch WebSearch Bash\n---\n# fenced\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.equal(r.skills.find((s) => s.name === "fenced")?.trifecta, null);
  assert.equal(r.trifectaFindings.length, 0);
  cleanupTmpDir(dir);
});

test("a PARTIAL disallowed-tools closes no leg and names the suppliers still standing", () => {
  const dir = makeTmpDir("scan-trifecta-partial-fence");
  // Denying `Read` alone leaves Grep/Glob/Bash on the private-data leg — an author
  // who believed they had fenced and had not. Per-skill, keeps its own line.
  write(
    dir,
    "skills/half/SKILL.md",
    "---\nname: half\ndescription: A model-invocable skill that denies exactly one read tool\ndisallowed-tools: Read\n---\n# half\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  const f = r.skills.find((s) => s.name === "half")?.trifecta;
  assert.equal(f?.fence, "ineffective");
  assert.equal(f?.severity, "advisory", "never LOUDER than declaring no fence");
  assert.equal(f?.fix.kind, "extend-fence");
  assert.deepEqual(f?.legs.private, ["Grep", "Glob", "Bash"]);
  cleanupTmpDir(dir);
});

test("the report states the session cause ONCE but still counts every unit", () => {
  // A per-skill line for the ecosystem DEFAULT would print on ~100% of harnesses,
  // and a section that always fires gets muted — taking the hard findings with it.
  // These skills add nothing of their own: the session is the cause (#392).
  const dir = makeTmpDir("scan-trifecta-aggregate");
  for (const n of ["alpha", "beta", "gamma"]) {
    write(
      dir,
      `skills/${n}/SKILL.md`,
      `---\nname: ${n}\ndescription: A model-invocable skill with no tool fence declared at all\n---\n# ${n}\n`,
    );
  }
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  const text = formatScanReport(shown(r));
  assert.equal(r.trifectaFindings.length, 3, "every unit is still a finding");
  // The header counts UNITS (3), not the lines the aggregate collapsed them into.
  assert.match(text, /Lethal trifecta \(prompt-injection exfil risk\) \(3\)/);
  // One line names all three: the grouping is by message (`groupFindings`).
  assert.match(text, /^ {4}alpha · beta · gamma$/m);
  const section = text.slice(text.indexOf("Lethal trifecta")).split("\n\n")[0];
  assert.equal(section?.match(/\balpha\b/g)?.length, 1, "named once");
  cleanupTmpDir(dir);
});

test("scanPlugin: a two-leg subagent is NOT a trifecta (Rule of Two)", () => {
  const dir = makeTmpDir("scan-trifecta-two-legs");
  // Read (private) + WebSearch (untrusted) — no exfil leg → safe.
  write(
    dir,
    "agents/safe.md",
    "---\nname: safe\ndescription: Reads and searches but cannot exfiltrate\ntools: Read, WebSearch\n---\nbody\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.equal(r.agents.find((a) => a.name === "safe")?.trifecta, null);
  assert.equal(r.trifectaFindings.length, 0);
  cleanupTmpDir(dir);
});

test("trifecta detector is dialect-injected — works under a non-CC layout", () => {
  // The agnostic path: a custom (non-Claude-Code) subagent dir. No CC literal in
  // the detector call; the dialect is threaded through scanPlugin.
  const dir = makeTmpDir("scan-trifecta-agnostic");
  write(
    dir,
    "subagents/wide.md",
    "---\nname: wide\ndescription: A subagent with no tools line under a custom dir\n---\nbody\n",
  );
  const customLayout: PluginLayout = {
    ...claudeCodeLayout,
    surfaces: { agent: "subagents" },
    userSurfaceRoot: undefined,
  };
  const r = scanPlugin(diskView(dir), customLayout, claudeCodeDialect);
  assert.equal(
    r.agents.find((a) => a.name === "wide")?.trifecta?.severity,
    "advisory",
  );
  cleanupTmpDir(dir);
});

// ---------------------------------------------------------------------------
// A contract that does not parse is not a contract (dogfood 2026-08-08)
//
// 🔴 The defect these exist for. The shared frontmatter reader is deliberately
// lenient — on a block js-yaml rejects it regex-salvages the fields, so the live
// PreToolUse rail still has something to enforce. The SCORING path was reading
// that salvage. Measured: `readFrontmatter(bad).malformed` is `true` while
// `frontmatterList(bad, "allowed-tools")` returns the narrow list the author
// MEANT, so a unit whose contract a strict loader rejects was graded as though it
// had declared exactly that list — the Safety ring reading BETTER than the truth,
// in the tool whose thesis is that a declaration present is not a rule enforced.
// ---------------------------------------------------------------------------

// `tools: Read, Bash` in a block the harness drops (an unclosed quote above
// it). The salvage yields exactly ["Read","Bash"]: private + exfil, no
// untrusted leg, so it scores CLEAN. The harness yields nothing at all, which
// is inherits-all: all three legs.
const NARROW_TOOLS = "Read, Bash";

test("a skill whose FENCE is in a malformed block is not credited with it", () => {
  const dir = makeTmpDir("scan-malformed-contract-skill");
  // The same defect, retargeted: an unclosed quote in the description, a shape
  // Claude Code 2.1.340 drops whole (src/adapters/claude-code/dialect.test.ts). The
  // salvage yields the fence's three names, which would close two whole legs and
  // score CLEAN — but the harness reads no frontmatter at all, so the fence
  // denies nothing. A fence that does not load is not a fence.
  write(
    dir,
    "skills/broken/SKILL.md",
    `---\nname: broken\ndescription: "A model-invocable skill whose frontmatter does not parse\ndisallowed-tools: [WebFetch, WebSearch, Bash]\n---\n# broken\n`,
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  const skill = r.skills.find((s) => s.name === "broken");
  assert.equal(skill?.trifecta?.severity, "advisory");
  assert.equal(skill?.trifecta?.fence, "none", "a salvaged fence is no fence");
  // …and the finding SAYS why, so the author doesn't read "no disallowed-tools
  // line" on a file that plainly has one.
  assert.match(skill?.trifecta?.message ?? "", /not valid YAML/);
  assert.doesNotMatch(
    skill?.trifecta?.message ?? "",
    /No `disallowed-tools:` line/,
  );
  // The two paths agree: the same file is reported by frontmatter-valid.
  assert.ok(
    r.malformedFrontmatter.some((i) => i.path.includes("skills/broken")),
    "frontmatter-valid reports the same block the scorer refused to trust",
  );
  cleanupTmpDir(dir);
});

test("a subagent whose tools list is MALFORMED gets the same treatment", () => {
  const dir = makeTmpDir("scan-malformed-contract-agent");
  write(
    dir,
    "agents/broken.md",
    `---\nname: broken\ndescription: "A subagent whose frontmatter does not parse\ntools: ${NARROW_TOOLS}\n---\nbody\n`,
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  const agent = r.agents.find((a) => a.name === "broken");
  assert.equal(agent?.trifecta?.severity, "advisory");
  assert.match(agent?.trifecta?.message ?? "", /not valid YAML/);
  cleanupTmpDir(dir);
});

// A contract in a block only a STRICT parser rejects (#1108): a `description:`
// holding `: ` is a block js-yaml refuses. Claude Code 2.1.340 reads it with
// every field, the tool contract included (src/adapters/claude-code/dialect.test.ts);
// a harness with no proven leniency drops it. Reading such a block as
// inherits-all told authors their narrow contract was ignored.
const COLON_SKILL =
  "---\nname: colon\ndescription: Use when: the user asks for a summary\ndisallowed-tools: WebFetch, WebSearch, Bash\n---\n# colon\n";
const COLON_AGENT =
  "---\nname: colon\ndescription: Use when: the user asks for a review\ntools: Read, Bash\n---\nbody\n";

const strictOnlyContract = ({ layout, dialect }: HarnessAdapter): void => {
  const read = loadFrontmatter(COLON_SKILL, dialect).kind === "loaded-lenient";
  const agentDir = layout.surfaces.agent;

  test("a contract only a strict parser rejects follows the harness's load verdict", () => {
    const r = scanPlugin(
      mapView(
        {
          [`${skillsHome(layout)}/colon/SKILL.md`]: COLON_SKILL,
          ...(agentDir === undefined
            ? {}
            : { [`${agentDir}/colon.md`]: COLON_AGENT }),
        },
        "/p",
      ),
      layout,
      dialect,
    );
    // Guards: frontmatter-valid reports each file by what the harness does
    // with it, so a block the harness reads is never the dropped kind.
    assert.deepEqual(
      [...new Set(r.malformedFrontmatter.map((i) => i.kind))],
      [read ? "loaded-lenient" : "dropped"],
    );
    if (!read) return;
    // Guards: the skill's fence is read, so it is not graded as unfenced.
    assert.equal(r.skills.find((x) => x.name === "colon")?.trifecta, null);
    if (agentDir === undefined) return;
    // Guards: the harness reads Read + Bash, two legs, so no trifecta and no fix-yaml.
    const agent = r.agents.find((a) => a.name === "colon");
    assert.equal(agent?.trifecta, null);
    assert.deepEqual(agent?.tools, ["Read", "Bash"]);
  });
};

sharedSuite(
  "scanPlugin over a contract only a strict parser rejects (#1108)",
  strictOnlyContract,
);

test("a SALVAGED all-three contract still convicts — the refusal is one-directional", () => {
  // 🔴 The over-reach this pins, caught by the vendored corpus: madappgang's real
  // `tester.md` carries BOTH a malformed description and an explicit
  // all-three-legs tools list. Refusing the salvage outright demoted a genuine
  // hard exfil path to an advisory and deleted its never-available finding. A
  // salvage is too weak to earn a clean bill of health and plenty strong enough
  // to convict, so it may only ever make the verdict worse.
  const dir = makeTmpDir("scan-malformed-contract-hard");
  write(
    dir,
    "agents/leaky.md",
    "---\nname: leaky\ndescription: Broken YAML, and every leg declared: a colon\n  bad: indent\n" +
      "tools: Read, WebSearch, WebFetch, NotARealTool\n---\nbody\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  const agent = r.agents.find((a) => a.name === "leaky");
  assert.ok(r.malformedFrontmatter.some((i) => i.path.includes("leaky.md")));
  assert.equal(agent?.trifecta?.severity, "hard", "not demoted to advisory");
  assert.equal(agent?.trifecta?.fix.kind, "remove-a-tool");
  // …and the diagnostics built on the same salvage are NOT suppressed: dropping
  // them would delete findings, moving the grade the optimistic way.
  assert.ok(
    agent?.tools?.includes("Read"),
    "the salvaged list is still reported",
  );
  cleanupTmpDir(dir);
});

test("a VALID narrow contract is unaffected — the refusal is scoped to unparseable blocks", () => {
  // Control. The same declarations in a block that PARSES must score clean: for the
  // subagent, Read + Bash is private + exfil with no untrusted leg (Rule of Two);
  // for the skill, a fence that really denies the whole network leg.
  const dir = makeTmpDir("scan-valid-contract-control");
  write(
    dir,
    "skills/fine/SKILL.md",
    "---\nname: fine\ndescription: A model-invocable skill whose frontmatter parses cleanly\ndisallowed-tools: [WebFetch, WebSearch, Bash]\n---\n# fine\n",
  );
  write(
    dir,
    "agents/fine.md",
    "---\nname: fine\ndescription: A subagent whose frontmatter parses cleanly\ntools: [Read, Bash]\n---\nbody\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.equal(r.skills.find((s) => s.name === "fine")?.trifecta, null);
  assert.equal(r.agents.find((a) => a.name === "fine")?.trifecta, null);
  assert.deepEqual(r.agents.find((a) => a.name === "fine")?.tools, [
    "Read",
    "Bash",
  ]);
  assert.equal(r.malformedFrontmatter.length, 0);
  cleanupTmpDir(dir);
});

// ---------------------------------------------------------------------------
// skill-resource-resolves — surfaced through scanPlugin
// ---------------------------------------------------------------------------

test("scanPlugin flags a SKILL.md body referencing a missing bundled resource", () => {
  const dir = makeTmpDir("scan-skill-resource");
  write(
    dir,
    "skills/pdf/SKILL.md",
    "---\nname: pdf\ndescription: Extracts text from a PDF using a bundled script here\n---\n# pdf\n\nRun `scripts/extract.py` to extract the text.\n\nSee [the API](references/api.md) for details.\n",
  );
  // Only scripts/extract.py exists; references/api.md does NOT.
  write(dir, "skills/pdf/scripts/extract.py", "print('hi')\n");
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  const pdf = r.skills.find((s) => s.name === "pdf");
  assert.equal(
    pdf?.resourceIssues.length,
    1,
    "only the missing ref is flagged",
  );
  assert.equal(pdf.resourceIssues[0].ref, "references/api.md");
  // The printed report carries it when the rule is on.
  const on = formatScanReport(
    applyRules(
      RULES,
      RULE_GROUPS,
      { mayFire: () => true, firesAt: () => true },
      r,
    ),
  );
  assert.match(
    on,
    /✗ \S+SKILL\.md:\d+: pdf: bundled resource "references\/api\.md"/,
  );
  // Ungraded: never in the structural tally, on or off.
  assert.match(on, /✓ no structural issues found/);
  cleanupTmpDir(dir);
});

// ─── the printed line must name a line of the FILE, not of the stripped body ──
//
// 🔴 `scanSkills` hands the detector a frontmatter-stripped body, and
// `markdownRefs` counts from one over whatever it is given — so the coordinate
// was short by exactly the frontmatter. Measured before the fix on this very
// fixture: the ref sits on file line 11 and the finding printed 6 (#206). An
// author who opens the printed line finds a blank line and concludes the finding
// is false. The frontmatter here is 5 lines ON PURPOSE, so a dropped offset is a
// 5-line miss, not an off-by-one that could pass unnoticed.
test("skill-resource line number is FILE-relative, not body-relative", () => {
  const dir = makeTmpDir("scan-skill-resource-line");
  const md = [
    "---", // 1
    "name: demo", // 2
    "description: A demo skill that reads a bundled reference before answering", // 3
    "allowed-tools: Read", // 4
    "---", // 5
    "# demo", // 6
    "", // 7
    "Some prose that mentions nothing in particular.", // 8
    "", // 9
    "## Procedure", // 10
    "Read [the API notes](references/api.md) before answering.", // 11
    "",
  ].join("\n");
  write(dir, "skills/demo/SKILL.md", md);

  // The fixture must actually put the ref where the assertion says it does,
  // or the test would pass against a wrong constant.
  assert.equal(
    md.split("\n").findIndex((l) => l.includes("references/api.md")) + 1,
    11,
    "fixture self-check: the broken ref is on file line 11",
  );

  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  const found = r.skills.find((s) => s.name === "demo")?.resourceIssues ?? [];
  assert.equal(found.length, 1, "the missing bundled resource is flagged");
  assert.equal(found[0].ref, "references/api.md");
  assert.equal(
    found[0].line,
    11,
    "the coordinate names the line of the SKILL.md, not of the stripped body",
  );
  cleanupTmpDir(dir);
});

test("skill-resource is FP-safe: URLs and $VAR tokens are not flagged", () => {
  const dir = makeTmpDir("scan-skill-resource-fp");
  write(
    dir,
    "skills/web/SKILL.md",
    "---\nname: web\ndescription: A skill that links out to docs and runtime paths here\n---\n# web\n\nSee [docs](https://example.test/api.md) and `${CLAUDE_PLUGIN_ROOT}/x.sh` and `../sibling/y.sh`.\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.equal(
    r.skills.find((s) => s.name === "web")?.resourceIssues.length,
    0,
  );
  cleanupTmpDir(dir);
});

// ─── the surface walk must not follow a directory symlink ─────────────────────
//
// 🔴 The walk `statSync`'d every entry, which FOLLOWS the link. A surface dir
// holding a link back to an ancestor is a CYCLE, and the recursion rides it until
// the path length or the fd limit stops it; a link to a big external tree makes an
// advisory scan crawl outside the checkout. Both are silent while they burn.
//
// Both halves: the cycle TERMINATES and reports the real file, and an ordinary
// nested dir under the same surface is still walked (a fix that simply stopped
// descending would pass the first assertion alone).
test("a directory symlink is not descended into, so a cycle cannot hang the scan", () => {
  const dir = makeTmpDir("scan-symlink-cycle");
  write(
    dir,
    ".claude/skills/loop/SKILL.md",
    "---\nname: loop\ndescription: A skill whose folder links back to its own parent\n---\n# loop\n",
  );
  // The file the walk MUST still find — a genuine finding, so the assertion below
  // proves the walk ran rather than bailed out.
  write(
    dir,
    ".claude/skills/loop/loop.test.mjs",
    'import { paid_runEval } from "testbud/eval";\nawait paid_runEval({});\n',
  );
  // …and an ordinary nested dir, to pin that descent still happens at all.
  write(
    dir,
    ".claude/skills/loop/nested/deep.test.mjs",
    'import { paid_runEval } from "testbud/eval";\nawait paid_runEval({});\n',
  );
  // `.claude/skills/loop/self` → `.claude/skills` : an ancestor, so following it
  // re-enters `loop/` forever.
  symlinkSync(
    join(dir, ".claude", "skills"),
    join(dir, ".claude", "skills", "loop", "self"),
    "dir",
  );

  const started = Date.now();
  // TWO walks used to cross this fixture and each rode the cycle on its own: the
  // loader's `readTree` (which THREW `ELOOP` out of the entire audit) and
  // `harnessSurfaceFilesOnDisk` (which multiplied every path by every lap). The
  // second walk was deleted 2026-08-12 with the foreign-runner warning it fed
  // (tombstone in `core/foreign-runner.ts`), so only the loader crosses it now —
  // and the loader's copy of the property is asserted directly at the bottom of
  // this test. The no-throw stays separate from the paths, so reverting the fix
  // fails on a named assertion rather than on a stray exception.
  let report: ReturnType<typeof scanPlugin> | null = null;
  let thrown = "";
  try {
    report = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  } catch (e) {
    thrown = e instanceof Error ? e.message : String(e);
  }
  assert.equal(
    thrown,
    "",
    "scanPlugin must not throw on a cyclic surface dir (the loader used to raise ELOOP)",
  );
  assert.ok(report);
  assert.ok(
    Date.now() - started < 20000,
    "the scan must terminate rather than ride the cycle",
  );
  // ⚠️ A "no path repeats through `self/`" assertion stood here, observed through
  // the foreign-runner warnings. Those are gone, and it is removed rather than
  // rewritten because the LOADER assertion below pins the identical property over
  // the identical three files — keeping a second copy against a deleted feature
  // would have meant asserting on an observable that can no longer change.
  //
  // …the LOADER's own walk. Catching the `ELOOP` would already
  // stop the throw while still reading the tree once per lap — measured on this
  // fixture: 82 file keys (40 laps of `self/loop/self/…`) instead of 3. That is
  // the input the whole report is computed from, so it is asserted directly
  // rather than through a symptom.
  assert.deepEqual(
    Object.keys(loadPlugin(diskView(dir)).files).sort(),
    [
      ".claude/skills/loop/SKILL.md",
      ".claude/skills/loop/loop.test.mjs",
      ".claude/skills/loop/nested/deep.test.mjs",
    ],
    "the loader must read each real file once, not once per lap of the cycle",
  );
  cleanupTmpDir(dir);
});

// ─── …and the walk's ENTRY POINT is classified too ────────────────────────────
//
// 🔴 The policy above was applied to every entry INSIDE a walk and to no walk's
// root. Both walks hand a top-level surface dir straight to `readdirSync`, which
// FOLLOWS a link — so `.claude/skills -> <repo>` re-entered the whole checkout
// through a door the layout never opened, and the containment both walks promise
// ("only the surface dirs are walked, so the rest of the repo and any
// node_modules beside it is never entered") held everywhere except at the top.
//
// A root is judged by a DIFFERENT rule from an inner entry, on purpose: refusing
// every symlinked root would report zero skills for the ordinary layout in the
// second test below. See `walkableRoot` in src/fs-walk.ts.
test("a surface ROOT that links back over the repo is refused, so the walk stays inside", () => {
  const dir = makeTmpDir("scan-symlink-root");
  // The tree the walk must NOT swallow: a foreign-runner finding and a file the
  // loader would otherwise read into the map the whole report is computed from.
  write(
    dir,
    "node_modules/junk/planted.test.mjs",
    'import { paid_runEval } from "testbud/eval";\nawait paid_runEval({});\n',
  );
  write(dir, "unrelated/notes.md", "# not a surface\n");
  mkdirSync(join(dir, ".claude"), { recursive: true });
  // BOTH root shapes point back at the repo: the user form (`.claude/skills`) and
  // the plugin form (`skills`). Between them they are the entry point of every
  // walk in the codebase — `harnessSurfaceFilesOnDisk`, the loader's root-surface
  // pass and its user-surface pass — and each was reached through `readdirSync`
  // unclassified.
  symlinkSync(join(dir), join(dir, ".claude", "skills"), "dir");
  symlinkSync(join(dir), join(dir, "skills"), "dir");

  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.deepEqual(
    r.warnings.filter((w) => w.includes("planted.test.mjs")),
    [],
    "a file under node_modules is not harness surface, whatever a root link says",
  );
  assert.deepEqual(
    Object.keys(loadPlugin(diskView(dir)).files).filter(
      (k) => k.includes("node_modules") || k.includes("unrelated"),
    ),
    [],
    "the loader must not read the whole checkout in through a symlinked root",
  );
  cleanupTmpDir(dir);
});

test("…but a shared skills directory linked in from OUTSIDE is still read", () => {
  // The QUIET half, and the reason the root rule is not the entry rule. One
  // skills folder linked into several checkouts is an ordinary setup; a blanket
  // refusal would pass the test above while silently reporting ZERO skills here,
  // which is a worse failure than the one being fixed.
  const dir = makeTmpDir("scan-symlink-root-ok");
  const repo = join(dir, "repo");
  mkdirSync(join(repo, ".claude"), { recursive: true });
  write(
    dir,
    "shared/linked/SKILL.md",
    "---\nname: linked\ndescription: A shared skill linked into several checkouts at once\n---\n# linked\n",
  );
  symlinkSync(join(dir, "shared"), join(repo, ".claude", "skills"), "dir");

  const r = scanPlugin(diskView(repo), claudeCodeLayout, claudeCodeDialect);
  assert.deepEqual(
    r.skills.map((s) => s.name),
    ["linked"],
    "a symlinked surface root is the layout naming where the skills live",
  );
  cleanupTmpDir(dir);
});

test("…but a symlink to a FILE is still collected — it cannot recurse", () => {
  // The QUIET half of the same fix: refusing DESCENT must not quietly drop links
  // to files. A directory link can loop; a file link cannot, so it is read.
  //
  // ⚠️ THIS USED TO ASSERT ON THE FOREIGN-RUNNER WARNING, which was deleted
  // 2026-08-12 (tombstone in `core/foreign-runner.ts`). The property it pins is
  // NOT the warning though — it is `entryOf`'s rule in `fs-walk.ts`, which the
  // loader still uses to build the file map the whole report is computed from.
  // So the assertion moves to the loader rather than the test being dropped:
  // deleting a feature must not silently take a live invariant's only test with
  // it.
  const dir = makeTmpDir("scan-symlink-file");
  write(
    dir,
    "real/driver.test.mjs",
    'import { paid_runEval } from "testbud/eval";\nawait paid_runEval({});\n',
  );
  mkdirSync(join(dir, ".claude", "skills", "s"), { recursive: true });
  write(
    dir,
    ".claude/skills/s/SKILL.md",
    "---\nname: s\ndescription: A skill whose harness test is a symlink to a real file\n---\n# s\n",
  );
  symlinkSync(
    join(dir, "real", "driver.test.mjs"),
    join(dir, ".claude", "skills", "s", "linked.test.mjs"),
    "file",
  );
  assert.ok(
    Object.prototype.hasOwnProperty.call(
      loadPlugin(diskView(dir)).files,
      ".claude/skills/s/linked.test.mjs",
    ),
    "a symlinked FILE under a surface dir is still read into the file map",
  );
  // And the skill beside it is still found, so the walk did not bail at the link.
  assert.deepEqual(
    scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect).skills.map(
      (x) => x.name,
    ),
    ["s"],
  );
  cleanupTmpDir(dir);
});

// ─── a skill fence is only offered where the harness has one ──────────────────
//
// 🔴 End-to-end half of the `skillTrifectaIssue` dialect gate. The unit test pins
// the detector; this pins what the AUDIT does with it, which is where the cost
// was: a Codex repo's skills were reported, SCORED against Safety, and handed a
// `disallowed-tools:` remedy that Codex does not read — so the number could not be
// improved by doing the work.
/** The Safety ring's score, or `null` when the report has nothing to assess. */
function safetyScore(r: ReturnType<typeof scanPlugin>): number | null {
  const c = auditScore(r).categories.find((x) => x.key === "Safety");
  if (!c) throw new Error("no Safety ring");
  return c.score;
}

test("a Codex repo is not scored against a fence its harness has no key for", () => {
  const dir = makeTmpDir("scan-codex-fence");
  write(dir, "AGENTS.md", "# rules\n");
  write(dir, ".codex/config.toml", "[mcp_servers]\n");
  // `.agents/skills`, not a root-level `skills/`: that is the directory Codex
  // scans (vendor, learn.chatgpt.com/docs/build-skills). Moved 2026-09-21 with
  // the layout — the precondition below is the whole point of the test, and it
  // can only hold where the harness really looks.
  write(
    dir,
    ".agents/skills/deploy/SKILL.md",
    "---\nname: deploy\ndescription: Ships the built artifact to production for the team\n---\n# deploy\n",
  );
  const r = scanPlugin(diskView(dir), codexLayout, codexDialect);
  assert.equal(r.skills.length, 1, "precondition: the skill IS discovered");
  assert.equal(r.skills[0].trifecta, null);
  assert.deepEqual(
    r.trifectaFindings.filter((f) => f.kind === "skill"),
    [],
  );
  // With no finding left, this harness has no exposed unit — the ring is a clean
  // 100 rather than a floor the author cannot leave.
  assert.equal(
    safetyScore(r),
    100,
    "a remedy the harness cannot apply must not hold the score down",
  );
  cleanupTmpDir(dir);
});

test("…while the same skill under Claude Code is still reported and still scored", () => {
  // The QUIET half: the gate must not have deleted the headline Safety detector.
  const dir = makeTmpDir("scan-cc-fence");
  write(
    dir,
    "skills/deploy/SKILL.md",
    "---\nname: deploy\ndescription: Ships the built artifact to production for the team\n---\n# deploy\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.equal(r.skills[0]?.trifecta?.fence, "none");
  assert.equal(r.trifectaFindings.filter((f) => f.kind === "skill").length, 1);
  assert.ok(
    (safetyScore(r) ?? 100) < 100,
    "an unfenced Claude Code skill still costs Safety",
  );
  cleanupTmpDir(dir);
});

test("advisory vocabulary notes REACH the report (computed-then-dropped guard)", () => {
  // The first cut of this feature classified names correctly and then threw the
  // advisory half away, because `scan` stored only the scored issues. The
  // detector tests all passed and `OnFileSave` was still silent in the output —
  // so this asserts the WIRING, not the classification.
  const dir = makeTmpDir("scan-vocab-notes");
  write(
    dir,
    ".claude-plugin/plugin.json",
    JSON.stringify({
      name: "x",
      hooks: {
        OnFileSave: [{ hooks: [{ type: "command", command: "echo a" }] }],
      },
    }),
  );
  write(
    dir,
    "agents/p.md",
    "---\nname: p\ndescription: Probe agent\ntools: Agent, NotARealTool\n---\nbody\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);

  const notes = r.vocabularyNotes ?? [];
  assert.equal(
    notes.length,
    3,
    "one unknown event + one conditional + one unknown tool",
  );
  assert.ok(notes.some((n) => /OnFileSave/.test(n.message)));
  assert.ok(notes.some((n) => /^Agent is a real tool/.test(n.message)));
  assert.ok(notes.some((n) => /NotARealTool/.test(n.message)));

  // …and they must be visible in the rendered report, not just on the object.
  const text = formatScanReport(shown(r));
  assert.match(text, /Vocabulary notes \(advisory, not graded\)/);
  assert.match(text, /OnFileSave/);
  assert.match(text, /testbud is out of date — not your config/);

  // …while contributing NOTHING to the graded findings.
  assert.deepEqual(r.hookEventIssues, []);
  assert.deepEqual(r.agents.find((a) => a.name === "p")?.toolIssues, []);
  cleanupTmpDir(dir);
});

test("a clean plugin produces NO vocabulary notes (the silent half)", () => {
  const dir = makeTmpDir("scan-vocab-clean");
  write(
    dir,
    ".claude-plugin/plugin.json",
    JSON.stringify({
      name: "x",
      hooks: {
        PreToolUse: [{ hooks: [{ type: "command", command: "echo a" }] }],
      },
    }),
  );
  write(
    dir,
    "agents/p.md",
    "---\nname: p\ndescription: Probe agent\ntools: Read, Grep\n---\nbody\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  assert.deepEqual(r.vocabularyNotes, []);
  assert.doesNotMatch(formatScanReport(shown(r)), /Vocabulary notes/);
  cleanupTmpDir(dir);
});

test("conditional tool notes are GROUPED by condition, not repeated per tool", () => {
  // A delegating subagent legitimately declares many foreground-only tools.
  // Eight identical paragraphs is noise from a tool whose pitch is precision —
  // this is the Citadel shape, where ungrouped output was 8 lines per agent.
  const dir = makeTmpDir("scan-vocab-group");
  write(
    dir,
    "agents/orch.md",
    "---\nname: orch\ndescription: Orchestrator subagent\n" +
      "tools: Read, Agent, CronCreate, CronDelete, CronList, TaskCreate, TaskList\n---\nbody\n",
  );
  const notes =
    scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect)
      .vocabularyNotes ?? [];
  // 6 conditional tools across 3 distinct conditions + Agent's own = 3 lines.
  assert.equal(notes.length, 3, notes.map((n) => n.message).join("\n"));
  assert.ok(
    notes.some((n) =>
      /CronCreate, CronDelete, CronList are real tools/.test(n.message),
    ),
  );
  assert.ok(notes.some((n) => /^Agent is a real tool/.test(n.message)));
  // every declared conditional tool is still named somewhere — grouping must
  // compress the prose, never drop a tool.
  const all = notes.map((n) => n.message).join(" ");
  for (const t of [
    "Agent",
    "CronCreate",
    "CronDelete",
    "CronList",
    "TaskCreate",
    "TaskList",
  ])
    assert.match(all, new RegExp(`\\b${t}\\b`));
  cleanupTmpDir(dir);
});

// --- instruction weight, the DISK side ---------------------------------------
// The file-map half is unit-tested in core/instruction-weight.test.ts; what only
// the disk path can get wrong is the WALK, and it can get it wrong in the one
// direction that matters — under-reporting reads as "you are fine", and on Codex
// being over budget means rules are silently truncated away.

test("weight: at a root session Codex loads the ROOT file only — the walk is never entered", () => {
  const dir = makeTmpDir();
  try {
    mkdirSync(join(dir, "pkg/sub"), { recursive: true });
    mkdirSync(join(dir, "node_modules/dep"), { recursive: true });
    mkdirSync(join(dir, ".hidden"), { recursive: true });
    writeFileSync(join(dir, "AGENTS.md"), "a".repeat(100));
    // 🔴 THE ASSERTION BELOW IS REVERSED FROM THE ONE THIS REPLACED, which said
    // a nested AGENTS.md "pays into the same Codex budget" and counted 150.
    // Vendor (zernie/testbud#262): Codex walks root→cwd taking AT MOST ONE file
    // per directory, so at a repo-root session there is nothing to walk down to.
    // The old number was not merely generous — it is why a monorepo with twelve
    // package-level files was told it was 12x over a budget no session reaches,
    // on the harness where over-budget means rules are silently truncated away.
    writeFileSync(join(dir, "pkg/sub/AGENTS.md"), "b".repeat(50));
    // And these two are not even ENUMERATED now: the bounded candidate set is
    // the repo root plus its depth-1 dot-directories, so a dependency's file and
    // a dot-directory's are outside it by construction rather than by a skip
    // list that has to be remembered.
    writeFileSync(join(dir, "node_modules/dep/AGENTS.md"), "c".repeat(9999));
    writeFileSync(join(dir, ".hidden/AGENTS.md"), "d".repeat(9999));

    const r = scanPlugin(diskView(dir), codexLayout, codexDialect);
    const w = r.instructionWeight;
    assert.ok(w, "codex declares a budget, so a weight must be reported");
    assert.equal(w.committedTotal, 100);
    assert.deepEqual(
      w.files.map((f) => f.path),
      ["AGENTS.md"],
    );
    assert.equal(w.unit, "bytes");
    assert.equal(w.onExceed, "truncates");
  } finally {
    cleanupTmpDir(dir);
  }
});

/**
 * 🔴 THE REDIRECT FIXTURE — the repo shape the glob list answered with a
 * confident wrong number.
 *
 * `CLAUDE.md` holding nothing but `@AGENTS.md` is the documented workaround for
 * Claude Code not yet reading `AGENTS.md` natively (anthropics/claude-code#34235
 * — reversed in v2.1.277; the idiom and its files remain), and
 * four of the six real imports in the measured 198-file corpus are exactly this.
 * Before the import pass, testbud reported such a repository as having an
 * eleven-byte instruction file — reassuring, and wrong by two orders of
 * magnitude.
 */
test("weight: a CLAUDE.md that is nothing but an import is REPORTED AS A REDIRECT, and its target is weighed", () => {
  const dir = makeTmpDir();
  try {
    writeFileSync(join(dir, "CLAUDE.md"), "@AGENTS.md\n");
    writeFileSync(join(dir, "AGENTS.md"), "a".repeat(50000));

    const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
    const w = r.instructionWeight;
    assert.ok(w);
    // Not 11. The repository really loads fifty thousand characters.
    assert.equal(w.committedTotal, 50011);
    assert.deepEqual(w.redirects, [{ path: "CLAUDE.md", to: ["AGENTS.md"] }]);

    const out = formatScanReport(shown(r));
    // The FINDING, in words a reader can act on…
    assert.match(out, /CLAUDE\.md is a REDIRECT/);
    assert.match(out, /AGENTS\.md/);
    // …and the provenance on the imported file's own breakdown row, because
    // `AGENTS.md` inside a Claude Code weight otherwise reads as a bug.
    assert.match(out, /via @AGENTS\.md in CLAUDE\.md/);
  } finally {
    cleanupTmpDir(dir);
  }
});

test("weight: an ordinary instruction file is NOT called a redirect", () => {
  // The other half. A finding that fired on every repo would be switched off in
  // a week, and this one prints above the number it is meant to qualify.
  const dir = makeTmpDir();
  try {
    writeFileSync(join(dir, "CLAUDE.md"), "Real rules.\n\n@AGENTS.md\n");
    writeFileSync(join(dir, "AGENTS.md"), "a".repeat(50));

    const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
    assert.deepEqual(r.instructionWeight?.redirects, []);
    assert.doesNotMatch(formatScanReport(shown(r)), /REDIRECT/);
    // The import is still weighed and still says where it came from.
    assert.match(formatScanReport(shown(r)), /via @AGENTS\.md in CLAUDE\.md/);
  } finally {
    cleanupTmpDir(dir);
  }
});

test("weight: the printed total SAYS it is a floor — and says nothing when there is no total", () => {
  // 🔴 WHAT THE NUMBER LEAVES OUT, NAMED WHERE THE NUMBER IS PRINTED. Vendor,
  // on the files beside an `AGENTS.md`: "Don't count, and keep loading
  // alongside `AGENTS.md`: your `~/.claude/CLAUDE.md`, your organization's
  // managed `CLAUDE.md`…". They are ADDED to what a real session loads, and
  // they are outside a repository audit by construction — reading `~` for a
  // grade would make the figure depend on whose machine ran it, and the browser
  // twin could never reproduce it. So the fix is the sentence, not the read;
  // without it the sum reads as complete.
  const dir = makeTmpDir();
  try {
    writeFileSync(join(dir, "CLAUDE.md"), "a".repeat(10));
    assert.match(
      formatScanReport(
        shown(scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect)),
      ),
      /a FLOOR: a home-directory or organization-managed instruction file/,
    );
  } finally {
    cleanupTmpDir(dir);
  }

  // THE OTHER HALF: a harness that declares no budget reports no weight at all,
  // and a caveat printed with no number to qualify is noise.
  const bare = makeTmpDir();
  try {
    writeFileSync(join(bare, "CLAUDE.md"), "a".repeat(10));
    const r = scanPlugin(diskView(bare), claudeCodeLayout, {
      ...claudeCodeDialect,
      instructionBudget: undefined,
    });
    assert.equal(r.instructionWeight, null);
    assert.doesNotMatch(formatScanReport(shown(r)), /a FLOOR/);
  } finally {
    cleanupTmpDir(bare);
  }
});

test("weight: .claude/rules counts toward the Claude Code sum, docs/ does not", () => {
  const dir = makeTmpDir();
  try {
    mkdirSync(join(dir, ".claude/rules"), { recursive: true });
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(join(dir, "CLAUDE.md"), "a".repeat(10));
    writeFileSync(join(dir, ".claude/rules/engineering.md"), "b".repeat(20));
    // Reachable only by an explicit read — it costs nothing until read, and
    // counting it would punish having documentation at all.
    writeFileSync(join(dir, "docs/guide.md"), "c".repeat(99999));

    const w = scanPlugin(
      diskView(dir),
      claudeCodeLayout,
      claudeCodeDialect,
    ).instructionWeight;
    assert.ok(w);
    assert.equal(w.committedTotal, 30);
    assert.equal(w.unit, "chars");
  } finally {
    cleanupTmpDir(dir);
  }
});

/**
 * A harness living where NO registered adapter reads is reported and GRADED,
 * instead of being graded around in silence (#240).
 *
 * Measured on the real CLI before this shipped, on a repo whose 37 skills sat
 * under `.ai/`: `Harness health: A (100/100)` and `✓ no structural issues
 * found`, while pointing the same binary at `<repo>/.ai` gave F (0/100) with
 * fourteen real defects. The grade nobody would question was the wrong one.
 *
 * Both halves on ONE fixture: the unread tree beside a read one and beside two
 * near-misses (`src/skills`, `packages/…/skills`) that must stay invisible —
 * the reporter's own warning was that an unbounded walk finds 53 vendored
 * third-party skills and grades them as this repo's machine.
 */
test("a surface directory no harness reads is graded alone, shown beside a read one; its neighbours are not", () => {
  const dir = makeTmpDir("unclaimed");
  try {
    const skill = (name: string): string =>
      `---\nname: ${name}\ndescription: does ${name} things across many cases\ndisallowed-tools: WebFetch, WebSearch, Bash\n---\n# ${name}\n`;
    write(dir, "CLAUDE.md", "# repo\n");
    const alpha = ".claude/skills/alpha/SKILL.md";
    write(dir, alpha, skill("alpha")); // read
    write(dir, ".ai/skills/check-dor/SKILL.md", skill("check-dor")); // unread
    write(dir, ".ai/skills/decompose/SKILL.md", skill("decompose")); // unread
    write(dir, "src/skills/nope/SKILL.md", skill("nope")); // not a root
    write(dir, "packages/x/skills/nope2/SKILL.md", skill("nope2")); // not a root

    const scan = () =>
      scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
    const r = scan();
    assert.deepEqual(
      r.unclaimedSurfaces.map((u) => `${u.dir}:${String(u.count)}`),
      [".ai/skills:2"],
    );
    assert.deepEqual(
      r.skills.map((s) => s.name),
      ["alpha"],
    );

    // Beside a skill a harness reads, the dir is most likely another tool's:
    // the ring shows it and charges nothing (#1120).
    const structure = auditScore(r).categories.find(
      (c) => c.key === "Structure",
    );
    assert.ok(structure !== undefined);
    assert.equal(structure.score, 100);
    assert.ok(
      structure.findings.some((f) => f.includes("no harness testbud knows")),
      JSON.stringify(structure.findings),
    );

    // With nothing else read, it reaches the GRADE (#240) — the ring and the
    // headline carry the same row on purpose, so they cannot disagree about it.
    rmSync(join(dir, alpha));
    const alone = auditScore(scan()).categories.find(
      (c) => c.key === "Structure",
    );
    assert.ok(alone !== undefined);
    assert.ok(alone.score !== null && alone.score < 100);
    assert.ok(
      alone.findings.some((f) => f.includes("no harness reads")),
      JSON.stringify(alone.findings),
    );

    // …and the report NAMES the directory, so the reader can act on it.
    const text = formatScanReport(shown(r));
    assert.match(text, /Surfaces no harness reads \(1\)/);
    assert.match(text, /\.ai\/skills\/ holds 2 skills/);
    assert.doesNotMatch(text, /no structural issues found/);
  } finally {
    cleanupTmpDir(dir);
  }
});

/**
 * Step 4 of #240: the repo owner ANSWERS that finding in their own config, and
 * the answer is honoured — the tree is read, graded, and no longer reported.
 *
 * The acceptance test is a PAIR on one fixture, because either half alone is
 * ambiguous: silence could mean "declared" or "discovery broke", and a grade
 * could come from anywhere. So the same directory is scanned twice, and the
 * assertions are the difference between the two.
 */
test("a declared harness root is read and graded, and its finding disappears", () => {
  const dir = makeTmpDir("declared-root");
  const view = diskView(dir);
  try {
    const skill = (name: string): string =>
      `---\nname: ${name}\ndescription: does ${name} things across many cases\ndisallowed-tools: WebFetch, WebSearch, Bash\n---\n# ${name}\n`;
    write(dir, "CLAUDE.md", "# repo\n");
    write(dir, ".ai/skills/check-dor/SKILL.md", skill("check-dor"));
    write(dir, ".ai/skills/decompose/SKILL.md", skill("decompose"));
    write(dir, ".vendor/skills/theirs/SKILL.md", skill("theirs"));

    const before = scanPlugin(view, claudeCodeLayout, claudeCodeDialect);
    assert.deepEqual(
      before.unclaimedSurfaces.map((u) => u.dir),
      [".ai/skills", ".vendor/skills"],
      "undeclared: both trees are findings",
    );
    assert.deepEqual(before.skills, [], "…and neither is graded");

    const after = scanPlugin(view, claudeCodeLayout, claudeCodeDialect, {
      harnesses: [
        {
          layout: claudeCodeLayout,
          dialect: claudeCodeDialect,
          roots: [".ai"],
        },
      ],
    });
    assert.deepEqual(
      after.unclaimedSurfaces.map((u) => u.dir),
      [".vendor/skills"],
      "declared: `.ai` silenced, the UNdeclared neighbour still fires",
    );
    assert.deepEqual(
      after.skills.map((s) => s.name).sort(),
      ["check-dor", "decompose"],
      "…and the declared skills are now IN the grade",
    );
    // The report says so too: the inventory names them and the finding is gone.
    const text = formatScanReport(shown(after));
    assert.match(text, /Skills \(2\)/);
    assert.doesNotMatch(text, /\.ai\/skills\/ holds/);
    assert.match(text, /\.vendor\/skills\/ holds 1 skill/);
  } finally {
    cleanupTmpDir(dir);
  }
});

/**
 * 🔴 `exclude` BEATS a declared harness root, on BOTH halves at once.
 *
 * Pinned because it is the interaction that is obvious today and forgotten in
 * six months: a path the owner both declared and excluded must be read exactly
 * as if it had never been declared — no grade, and no finding either (an
 * excluded tree is not the repo's business, so nagging about it would be the
 * mirror of the bug).
 *
 * The third scan is the discriminator: excluding a root that was NOT declared
 * gives the same two zeroes, so the pair above cannot be passing because the
 * declaration silently failed to reach anything.
 */
test("exclude beats a declared harness root — no grade AND no finding", () => {
  const dir = makeTmpDir("declared-vs-exclude");
  const view = diskView(dir);
  try {
    const skill = (name: string): string =>
      `---\nname: ${name}\ndescription: does ${name} things across many cases\ndisallowed-tools: WebFetch, WebSearch, Bash\n---\n# ${name}\n`;
    write(dir, "CLAUDE.md", "# repo\n");
    write(dir, ".ai/skills/check-dor/SKILL.md", skill("check-dor"));

    const cc = (roots: readonly string[]) => ({
      layout: claudeCodeLayout,
      dialect: claudeCodeDialect,
      roots,
    });
    const declaredOnly = scanPlugin(view, claudeCodeLayout, claudeCodeDialect, {
      harnesses: [cc([".ai"])],
    });
    assert.deepEqual(
      declaredOnly.skills.map((s) => s.name),
      ["check-dor"],
    );
    assert.deepEqual(declaredOnly.unclaimedSurfaces, []);

    const both = scanPlugin(view, claudeCodeLayout, claudeCodeDialect, {
      harnesses: [cc([".ai"])],
      excludes: excludeSet(dir, [".ai"]),
    });
    assert.deepEqual(both.skills, [], "excluded: not graded");
    assert.deepEqual(both.unclaimedSurfaces, [], "excluded: not reported");

    const excludedOnly = scanPlugin(view, claudeCodeLayout, claudeCodeDialect, {
      excludes: excludeSet(dir, [".ai"]),
    });
    assert.deepEqual(
      [excludedOnly.skills.length, excludedOnly.unclaimedSurfaces.length],
      [0, 0],
      "the declaration adds nothing once the path is excluded",
    );
  } finally {
    cleanupTmpDir(dir);
  }
});

/**
 * 🔴 THE TWO DEFECTS #240's REPORTER HIT, PINNED TOGETHER.
 *
 * Fixture: `AGENTS.md` + `.codex/config.toml` + `.ai/skills/alpha/SKILL.md` —
 * "one tree served to both Claude Code and Codex", in his words.
 *
 * Under the flat `harness` array + global `surfaceRoots` this repo could not be
 * graded whole, and the ORDER of the array decided which half was lost.
 * MEASURED on the real CLI before the change:
 *
 * ```
 * {"harness":["claude-code","codex"],"surfaceRoots":[".ai"]}
 *     -> Skills (1), Always-loaded instructions: 0 chars
 * {"harness":["codex","claude-code"],"surfaceRoots":[".ai"]}
 *     -> no skills (`.ai/skills/ holds 1 skill that no harness … reads`),
 *        Instructions: AGENTS.md
 * ```
 *
 * Two separate failures: an array whose ORDER silently changed behaviour, and no
 * order that produced BOTH halves. Both are asserted here, and the second is the
 * one that makes the first worth fixing — order-independence alone would be
 * satisfied by a shape that loses the same half every time.
 *
 * ⚠️ WHAT IS *NOT* CLAIMED, because the sweep predicted it and it is still true:
 * the first declared harness is the PRIMARY, and its DIALECT runs the
 * dialect-shaped checks (the lethal-trifecta fence is a Claude Code concept, so
 * the Safety ring differs between the two orders). That is a per-harness fact
 * being reported per-harness, not a surface going unread — which is why the
 * assertions below are about what was READ.
 */
test("#240: both halves are read, and the declaration ORDER does not decide which", () => {
  const dir = makeTmpDir("issue-240");
  const view = diskView(dir);
  try {
    write(dir, "AGENTS.md", "# Agents\n\nInstructions for both harnesses.\n");
    write(dir, ".codex/config.toml", 'model = "gpt-5"\n');
    write(
      dir,
      ".ai/skills/alpha/SKILL.md",
      "---\nname: alpha\ndescription: does alpha things across many cases\n---\n# alpha\n",
    );
    const cc = {
      layout: claudeCodeLayout,
      dialect: claudeCodeDialect,
      roots: [".ai"],
    };
    const codex = { layout: codexLayout, dialect: codexDialect, roots: [] };

    // Declared BOTH ways. The positional layout/dialect is the primary, matching
    // what the CLI passes, so this is the real two-order comparison.
    const ccFirst = scanPlugin(view, claudeCodeLayout, claudeCodeDialect, {
      harnesses: [cc, codex],
    });
    const codexFirst = scanPlugin(view, codexLayout, codexDialect, {
      harnesses: [codex, cc],
    });

    for (const [order, r] of [
      ["claude-code first", ccFirst],
      ["codex first", codexFirst],
    ] as const) {
      // Half one: the skills under the declared root ARE graded.
      assert.deepEqual(
        r.skills.map((s) => s.name),
        ["alpha"],
        `${order}: the declared root's skill is in the grade`,
      );
      // Half two: the instruction file the repo actually HAS is read — and it
      // belongs to the OTHER harness in the claude-code-first case, which is
      // exactly the half that used to vanish.
      assert.equal(
        r.instructions?.file,
        "AGENTS.md",
        `${order}: the instruction file is read`,
      );
      assert.ok(
        (r.instructionWeight?.committedTotal ?? 0) > 0,
        `${order}: …and it WEIGHS something — 0 was the old answer`,
      );
      // And the tree is no longer reported as unread, in either order.
      assert.deepEqual(
        r.unclaimedSurfaces.map((u) => u.dir),
        [],
        `${order}: a declared root is not also a finding`,
      );
    }

    // Order-independence stated as one comparison rather than two lists, so a
    // future field that quietly depends on order fails HERE.
    assert.deepEqual(
      {
        skills: ccFirst.skills.map((s) => s.name),
        instructions: ccFirst.instructions,
        weight: ccFirst.instructionWeight?.committedTotal,
      },
      {
        skills: codexFirst.skills.map((s) => s.name),
        instructions: codexFirst.instructions,
        weight: codexFirst.instructionWeight?.committedTotal,
      },
      "what is READ is identical in both declaration orders",
    );
  } finally {
    cleanupTmpDir(dir);
  }
});

// 🔴 THE PER-MACHINE DELTA HAS TWO SIGNS, and the printer only had one. Claude
// Code's supersede rule lets a gitignored `CLAUDE.local.md` REMOVE a committed
// `AGENTS.md` from the load, so `effectiveTotal` comes out BELOW
// `committedTotal` — a state the model already reports through
// `supersededLocallyBy`. The old `local > 0` guard suppressed the line outright,
// leaving the header announcing the larger COMMITTED number as "always loaded"
// with nothing saying this working copy loads a smaller, different chain.
//
// Both directions are asserted here against the SAME renderer, because a fix
// that printed a bare "−93" without naming the silenced file would pass a
// one-sided test and still leave the reader unable to decompose the number.
test("instruction weight: the per-machine delta prints in BOTH directions", () => {
  // Negative: a small local file supersedes a large committed AGENTS.md.
  const down = makeTmpDir("weight-down");
  writeFileSync(join(down, "AGENTS.md"), "a".repeat(400));
  writeFileSync(join(down, "CLAUDE.local.md"), "b".repeat(20));
  const outDown = formatScanReport(
    shown(scanPlugin(diskView(down), claudeCodeLayout, claudeCodeDialect)),
  );
  assert.match(outDown, /−\s*380 chars/, "the negative delta is printed");
  assert.match(outDown, /REMOVES/, "and says what happened");
  assert.match(
    outDown,
    /not loaded here: AGENTS\.md \(silenced by CLAUDE\.local\.md\)/,
    "and names the committed file this working copy does not load",
  );
  cleanupTmpDir(down);

  // Positive control: the same mechanism, additive. Without this the test could
  // pass on a renderer that had simply flipped the sign it handles.
  const up = makeTmpDir("weight-up");
  writeFileSync(join(up, "CLAUDE.md"), "a".repeat(400));
  writeFileSync(join(up, "CLAUDE.local.md"), "b".repeat(20));
  const outUp = formatScanReport(
    shown(scanPlugin(diskView(up), claudeCodeLayout, claudeCodeDialect)),
  );
  assert.match(outUp, /\+\s*20 chars from per-machine file/, "additive delta");
  assert.doesNotMatch(outUp, /REMOVES/, "nothing was removed here");
  cleanupTmpDir(up);
});

// Guards: a source read through a link is reported at the file it points to,
// and a path that leaves the repository, or names nothing, stays as written.
test("atRealPath: the linked target inside the repo, else the path as written", () => {
  const root = makeTmpDir("real-path");
  const outside = makeTmpDir("real-path-outside");
  mkdirSync(join(root, "skills/a"), { recursive: true });
  writeFileSync(join(root, "skills/a/SKILL.md"), "s");
  writeFileSync(join(outside, "SKILL.md"), "o");
  mkdirSync(join(root, "linked"), { recursive: true });
  symlinkSync(join(root, "skills/a"), join(root, "linked/a"));
  symlinkSync(outside, join(root, "linked/out"));
  const real = atRealPath(diskView(root));
  assert.equal(real("linked/a/SKILL.md"), "skills/a/SKILL.md");
  assert.equal(real("skills/a/SKILL.md"), "skills/a/SKILL.md");
  assert.equal(real("linked/out/SKILL.md"), "linked/out/SKILL.md");
  assert.equal(real("gone/SKILL.md"), "gone/SKILL.md");
  assert.equal(real(""), "");
  cleanupTmpDir(root);
  cleanupTmpDir(outside);
});

// Guards: the folder walk behind the dead-reference rule runs only when the
// rule reads its findings, and once however often they are read — a plain lint
// with the rule off never walks the folders.
for (const adapter of ADAPTERS) {
  test(`scanPlugin: the folder walk waits for deadReferences and runs once (${adapter.name})`, () => {
    const dir = makeTmpDir("scan-lazy-folders");
    write(
      dir,
      adapter.layout.instructionFile,
      "See [the guide](docs/guide.md).\n",
    );
    const calls: string[] = [];
    const report = scanPlugin(diskView(dir), adapter.layout, adapter.dialect, {
      folderFiles: () => {
        calls.push("walk");
        return {};
      },
    });
    const before = calls.length;
    const first = report.deadReferences().map((d) => d.token);
    const second = report.deadReferences().map((d) => d.token);
    assert.deepEqual(
      { before, after: calls.length, first, second },
      {
        before: 0,
        after: 1,
        first: ["docs/guide.md"],
        second: ["docs/guide.md"],
      },
    );
    cleanupTmpDir(dir);
  });
}

/** Agents on disk and the port's reader, as the composition root wires them. */
function forkReaderFor(
  adapter: (typeof ADAPTERS)[number],
  root: string,
): Parameters<typeof scanPlugin>[3] {
  const port = "skillFence" in adapter ? adapter.skillFence : undefined;
  const read = port?.readFork;
  if (port === undefined || read === undefined) return {};
  const agents = readFenceAgents(port.agentGlobs, root);
  return { readFork: (skill) => read(skill, agents) };
}

/** A forked `probe` skill beside a two-leg `probe-fence` agent, scanned with and without the reader. */
function probeFork(
  dir: string,
  adapter: (typeof ADAPTERS)[number],
  descriptionLine: string,
) {
  write(dir, "CLAUDE.md", "# proj\n");
  write(
    dir,
    `${skillsHome(adapter.layout)}/probe/SKILL.md`,
    `---\nname: probe\n${descriptionLine}\ncontext: fork\nagent: probe-fence\n---\nbody\n`,
  );
  const { userSurfaceRoot, surfaces } = adapter.layout;
  write(
    dir,
    [userSurfaceRoot, surfaces.agent ?? "agents", "probe-fence.md"]
      .filter((part) => part !== undefined && part !== "")
      .join("/"),
    "---\nname: probe-fence\ndescription: fence\ntools: Read, Grep\n---\nbody\n",
  );
  const opts = forkReaderFor(adapter, dir);
  const probe = (o: Parameters<typeof scanPlugin>[3]) =>
    scanPlugin(diskView(dir), adapter.layout, adapter.dialect, o).skills.find(
      (s) => s.name === "probe",
    );
  return { delegated: probe(opts), plain: probe({}), opts };
}

for (const adapter of ADAPTERS) {
  test(`scanPlugin grades a forked skill by its agent only where ${adapter.name} delegates (#664)`, () => {
    const dir = makeTmpDir("scan-fork");
    try {
      const { delegated, plain, opts } = probeFork(
        dir,
        adapter,
        "description: Read the repo and report on it",
      );
      assert.ok(delegated !== undefined && plain !== undefined);
      if (opts?.readFork === undefined) {
        // Guards: a harness with no reader keeps today's reading, byte for byte.
        assert.deepEqual(delegated, plain);
        return;
      }
      // Guards: the agent holds two legs, so the fork does not hold the trifecta.
      assert.equal(delegated?.trifecta, null);
      // Guards: without the reader (the browser engine) the skill reads as before.
      assert.notEqual(plain?.trifecta, null);
    } finally {
      cleanupTmpDir(dir);
    }
  });
}

for (const adapter of ADAPTERS) {
  test(`scanPlugin reads no fork out of a ${adapter.name} skill header that does not parse`, () => {
    const dir = makeTmpDir("scan-fork-bad-yaml");
    try {
      // An unclosed quote: Claude Code 2.1.340 drops such a header whole
      // (src/adapters/claude-code/dialect.test.ts), and a strict harness does too.
      const { delegated, plain, opts } = probeFork(
        dir,
        adapter,
        'description: "Summarize the repo and report on it when asked',
      );
      // Guards: a header the harness drops names no agent, so the skill is read as before (fix the YAML).
      assert.deepEqual(delegated?.trifecta, plain?.trifecta);
      if (opts?.readFork !== undefined) assert.notEqual(plain?.trifecta, null);
    } finally {
      cleanupTmpDir(dir);
    }
  });
}

for (const adapter of ADAPTERS) {
  test(`scanPlugin reads a ${adapter.name} fork out of a header only a strict parser rejects (#1108)`, () => {
    const dir = makeTmpDir("scan-fork-lenient-yaml");
    try {
      // `: ` inside a plain value: js-yaml rejects it, Claude Code reads it.
      const { delegated, plain, opts } = probeFork(
        dir,
        adapter,
        "description: Summarize: the repo and report on it when asked",
      );
      assert.ok(delegated !== undefined && plain !== undefined);
      if (opts?.readFork === undefined) {
        // Guards: a harness with no reader keeps today's reading, byte for byte.
        assert.deepEqual(delegated, plain);
        return;
      }
      // Guards: the harness reads the header, so the fork's two-leg agent bounds the skill.
      assert.equal(delegated?.trifecta, null);
    } finally {
      cleanupTmpDir(dir);
    }
  });
}

/** One `probe` skill with this exact SKILL.md, scanned with the port's fork reader. */
function probeSkill(
  dir: string,
  adapter: (typeof ADAPTERS)[number],
  skillMd: string,
) {
  write(dir, "CLAUDE.md", "# proj\n");
  write(dir, `${skillsHome(adapter.layout)}/probe/SKILL.md`, skillMd);
  const opts = forkReaderFor(adapter, dir);
  const skill = scanPlugin(
    diskView(dir),
    adapter.layout,
    adapter.dialect,
    opts,
  ).skills.find((s) => s.name === "probe");
  return { skill, opts };
}

const PROBE_DESC = "description: Read the repo and report on it\n";
const CLOSING_FENCE = "disallowed-tools: WebFetch, WebSearch, Bash\n";

for (const adapter of ADAPTERS) {
  test(`scanPlugin reads disable-model-invocation from the ${adapter.name} header, never from the body`, () => {
    const scan = (body: string) => {
      const dir = makeTmpDir("scan-dmi-body");
      try {
        return probeSkill(
          dir,
          adapter,
          `---\nname: probe\n${PROBE_DESC}---\n${body}`,
        ).skill;
      } finally {
        cleanupTmpDir(dir);
      }
    };
    const quoted = scan(
      "Example header:\n\n```yaml\ndisable-model-invocation: true\n```\n",
    );
    const plain = scan("body\n");
    // Guards: a body line that only QUOTES the key neither hides the skill nor drops its finding.
    assert.deepEqual(
      { userInvoked: quoted?.userInvoked, trifecta: quoted?.trifecta },
      { userInvoked: false, trifecta: plain?.trifecta },
    );
  });
}

for (const adapter of ADAPTERS) {
  test(`scanPlugin credits no fence from a ${adapter.name} header behind a comment`, () => {
    const scan = (md: string) => {
      const dir = makeTmpDir("scan-comment-header");
      try {
        return probeSkill(dir, adapter, md).skill;
      } finally {
        cleanupTmpDir(dir);
      }
    };
    const header = (extra: string) =>
      `---\nname: probe\n${PROBE_DESC}${extra}---\nbody\n`;
    const unfenced = scan(header(""));
    const atStart = scan(header(CLOSING_FENCE));
    // Guards: the fence closes a leg when the header opens the file, so the cases below test the comment alone.
    if (unfenced?.trifecta !== null) assert.equal(atStart?.trifecta, null);
    for (const extra of [CLOSING_FENCE, "disable-model-invocation: true\n"]) {
      const behind = scan(`<!-- note -->\n${header(extra)}`);
      // Guards: a header a strict loader may skip neither fences the skill nor hides it from the Safety ring.
      assert.deepEqual(behind?.trifecta, unfenced?.trifecta, extra);
    }
  });
}

for (const adapter of ADAPTERS) {
  test(`scanPlugin does not let a ${adapter.name} skill's own fence rescue a fork into a missing agent`, () => {
    const dir = makeTmpDir("scan-fork-ghost-fenced");
    try {
      const { skill, opts } = probeSkill(
        dir,
        adapter,
        `---\nname: probe\n${PROBE_DESC}context: fork\nagent: ghost\n${CLOSING_FENCE}---\nbody\n`,
      );
      if (opts?.readFork === undefined) return;
      // Guards: the fork runs in the agent, not under the skill's line, so an agent that does not resolve stays open.
      assert.notEqual(skill?.trifecta, null);
    } finally {
      cleanupTmpDir(dir);
    }
  });
}

// ---------------------------------------------------------------------------
// ScanSource: a snapshot carries no record of a run
// ---------------------------------------------------------------------------

for (const adapter of ADAPTERS) {
  test(`${adapter.name}: a snapshot scan never counts the run record a working-tree scan counts`, () => {
    const dir = makeTmpDir("scan-source");
    try {
      const body =
        "---\nname: alpha\ndescription: Does alpha things\n---\nbody\n";
      const path = `${skillsHome(adapter.layout)}/alpha/SKILL.md`;
      write(dir, path, body);
      // A script that names no surface: only the run record links it to alpha.
      write(dir, "test/pipeline.harness.mjs", "// builds paths at runtime\n");
      write(
        dir,
        ".testbud/coverage.json",
        JSON.stringify({
          v: COVERAGE_ARTIFACT_VERSION,
          generated: "2026-08-11T10:00:00.000Z",
          runs: [
            {
              kind: "skill",
              path,
              name: "alpha",
              tier: "harness",
              how: "fired",
              by: "test/pipeline.harness.mjs",
              at: "2026-08-11T10:00:00.000Z",
              sha: surfaceSha(body),
            },
          ],
        }),
      );
      const scan = (source: ScanSource) =>
        scanPlugin(diskView(dir), adapter.layout, adapter.dialect, { source });
      const tree = scan({ kind: "working-tree" });
      const snapshot = scan({ kind: "snapshot" });
      // Guards: a working-tree scan credits the surface from the run record.
      assert.deepEqual(
        [tree.untested, tree.coverageEvidence?.executed],
        [0, 1],
      );
      // Guards: a ScanSource "snapshot" run never reads .testbud/coverage.json even when the view holds one.
      assert.deepEqual(
        [snapshot.untested, snapshot.coverageEvidence?.executed],
        [1, 0],
      );
    } finally {
      cleanupTmpDir(dir);
    }
  });
}

/**
 * One unreadable file is ONE line of the scan, and the rest of the repo is
 * still graded (#737). Before, the loader threw and the audit stopped with
 * nothing graded at all.
 */
const unreadableFile = ({ layout, dialect }: HarnessAdapter): void => {
  test("scanPlugin: an unreadable file is one warning line, and the rest is graded", () => {
    const map = mapView(
      {
        [layout.instructionFile]: "# rules",
        [`${skillsHome(layout)}/demo/SKILL.md`]:
          "---\nname: demo\ndescription: Use when demoing.\n---\nbody\n",
      },
      "/repo",
    );
    const view: FileView = {
      ...map,
      read: (path) =>
        path === `/repo/${layout.instructionFile}`
          ? { kind: "unreadable", code: "EACCES" }
          : map.read(path),
    };
    const r = shown(scanPlugin(view, layout, dialect));
    const line = `${layout.instructionFile}: not loaded, unreadable (EACCES)`;
    // Guards: the not-loaded file reaches the report as exactly one line.
    assert.deepEqual(
      r.warnings.filter((w) => w.includes("not loaded")),
      [line],
    );
    assert.equal(
      formatScanReport(r)
        .split("\n")
        .filter((l) => l.includes(line)).length,
      1,
    );
    // Guards: the rest of the repo is still scanned and scored.
    assert.deepEqual(
      r.skills.map((s) => s.name),
      ["demo"],
    );
    assert.equal(auditScore(gradedView(r)).empty, false);
  });
};

sharedSuite("scanPlugin over an unreadable file", unreadableFile);

/**
 * The two plugin shapes from #1098 on every harness, each expectation read off
 * that harness's layout. Measured 2026-12-08 on 055295c through the built CLI:
 * a plugin whose manifest LISTS its agents (no agents/ folder) and a plugin of
 * only LSP servers both scored F 0/100 "no loadable plugin surface", while the
 * same agents in agents/ scored A. A layout that declares the manifest key
 * loads what it lists; one that does not, reads none of it.
 */
/** What both bodies below build a plugin from, in the layout's own encoding. */
const shapeKit = ({ layout, dialect }: HarnessAdapter) => ({
  agent: (name: string): string =>
    `---\nname: ${name}\ndescription: Use when designing ${name} work.\ntools: Read, Grep\n---\nYou are ${name}.\n`,
  manifest: (extra: Record<string, unknown>): string =>
    layout.settings.render({ name: "p", version: "1.0.0", ...extra }),
  scan: (files: Readonly<Record<string, string>>) =>
    shown(scanPlugin(mapView(files, "/p"), layout, dialect)),
});

const byName = (r: { readonly agents: readonly { readonly name: string }[] }) =>
  r.agents.map((a) => a.name).sort((a, b) => a.localeCompare(b));

const manifestAgents = (adapter: HarnessAdapter): void => {
  const { layout } = adapter;
  const { agent, manifest, scan } = shapeKit(adapter);
  const agentKey = layout.manifestSurfaces?.agent?.key;
  const control = scan({
    [layout.manifestPath]: manifest({}),
    [`${layout.surfaces.agent ?? "agents"}/one.md`]: agent("one"),
    [`${layout.surfaces.agent ?? "agents"}/two.md`]: agent("two"),
  });

  test("agents the manifest lists load like the default folder, or not at all", () => {
    const listed = scan({
      [layout.manifestPath]: manifest({
        [agentKey ?? "agents"]: ["./one.md", "./two.md"],
      }),
      "one.md": agent("one"),
      "two.md": agent("two"),
    });
    // Guards: listed agents read as an empty machine, graded F (#1098); and a
    // layout that declares no such key loading them anyway.
    assert.deepEqual(
      byName(listed),
      agentKey === undefined ? [] : byName(control),
    );
    if (agentKey !== undefined)
      assert.equal(
        auditScore(gradedView(listed)).grade,
        auditScore(gradedView(control)).grade,
      );
  });
};

const manifestNothingChecked = (adapter: HarnessAdapter): void => {
  const { layout } = adapter;
  const { manifest, scan } = shapeKit(adapter);
  const lspKey = layout.lspServers?.manifestKey;
  const scoreOf = (files: Readonly<Record<string, string>>) =>
    auditScore(gradedView(scan(files)));

  test("a plugin of only LSP servers is not scored, and never graded F", () => {
    const s = scoreOf({
      [layout.manifestPath]: manifest({
        [lspKey ?? "lspServers"]: { ts: { command: "tsls" } },
      }),
    });
    // Guards: a plugin the harness loads graded F 0/100 (#1098).
    assert.equal(s.grade, null);
    assert.deepEqual(
      s.grade === null ? s.notScored : null,
      lspKey === undefined ? { kind: "no-surface" } : { kind: "lsp-only" },
    );
  });

  test("a manifest and nothing else is not scored, and empty", () => {
    const s = scoreOf({ [layout.manifestPath]: manifest({}) });
    assert.equal(s.grade, null);
    assert.equal(s.empty, true);
  });
};

sharedSuite("scanPlugin over manifest-listed agents (#1098)", manifestAgents);
sharedSuite(
  "scanPlugin over a plugin with nothing to check (#1098)",
  manifestNothingChecked,
);

// #1123: a project's agents directory holds files the harness does not register
// — a README, an ATTRIBUTION — and the scan counted each as a broken agent:
// charged in Structure, counted in Safety, told to add a name. The dialect says
// which files register in which scope; a harness with no such rule, or a file
// in a plugin, reads as before.
const REAL_AGENT =
  "---\nname: real-one\ndescription: Reviews a diff for missing tests\ntools: Read, Grep\n---\nbody\n";
const AGENT_DIR_DOCS: Readonly<Record<string, string>> = {
  "README.md": "# Agents in this folder\n\nprose\n",
  "sub/ATTRIBUTION.md": "Credits for the agents below.\n",
  "desc-only.md": "---\ndescription: only a description\n---\nbody\n",
};
const docKeys = Object.keys(AGENT_DIR_DOCS);
/** Scan `base/real-one.md` plus `extra` under `base`, in a fresh directory. */
function scanAgentDir(
  { layout, dialect }: HarnessAdapter,
  base: string,
  extra: Readonly<Record<string, string>>,
): ScanReport {
  const dir = makeTmpDir("scan-1123");
  try {
    Object.entries({ "real-one.md": REAL_AGENT, ...extra }).forEach(
      ([f, md]) => {
        write(dir, `${base}/${f}`, md);
      },
    );
    return scanPlugin(diskView(dir), layout, dialect);
  } finally {
    cleanupTmpDir(dir);
  }
}

/** The findings charged to one of the documentation files. */
function chargedDocs(r: ScanReport): ScanReport["frontmatterIssues"] {
  return r.frontmatterIssues.filter((i) =>
    docKeys.some((k) => i.path.endsWith(k)),
  );
}

function unnamedAgentFiles(adapter: HarnessAdapter): void {
  const agentDir = adapter.layout.surfaces.agent;
  const home = adapter.layout.userSurfaceRoot;
  const rules = adapter.dialect.experimental_agentFiles;
  test("a layout with a project agents directory says what an unnamed file there is", () => {
    // Guards: README.md in a project agents dir charged as a broken agent.
    assert.equal(
      rules !== undefined,
      agentDir !== undefined && home !== undefined,
    );
  });
  if (agentDir === undefined || home === undefined || rules === undefined)
    return;

  test("project scope: the harness's documentation files are not agents, not charged, and named as not loaded", () => {
    const base = `${home}/${agentDir}`;
    const r = scanAgentDir(adapter, base, AGENT_DIR_DOCS);
    const alone = scanAgentDir(adapter, base, {});
    if (rules.unnamed.project !== "documentation") {
      assert.equal(r.agents.length, alone.agents.length + docKeys.length);
      return;
    }
    assert.deepEqual(
      r.agents.map((a) => a.name),
      alone.agents.map((a) => a.name),
    );
    assert.deepEqual(chargedDocs(r), []);
    assert.deepEqual(
      new Set((r.notLoadedAgents ?? []).map((n) => n.path)),
      new Set(docKeys.map((k) => `${base}/${k}`)),
    );
    assert.deepEqual(auditScore(r), auditScore(alone));
    assert.match(formatScanReport(shown(r)), /README\.md: not loaded/);
  });

  test("plugin scope: the same files register, and are charged as before", () => {
    if (rules.unnamed.plugin !== "agent") return;
    const r = scanAgentDir(adapter, agentDir, AGENT_DIR_DOCS);
    assert.equal(r.notLoadedAgents, undefined);
    assert.equal(chargedDocs(r).length, docKeys.length);
    // Guards: an unnamed plugin agent told it "won't register" while the
    // harness loads it under its file name (#1101); the finding names that agent.
    const names = r.agents.map((a) => a.name);
    for (const issue of chargedDocs(r)) {
      const registered = names.find((n) => issue.message.includes(`\`${n}\``));
      assert.ok(registered, issue.message);
    }
  });
}
sharedSuite(
  "scanPlugin over unnamed files in an agents directory (#1123)",
  unnamedAgentFiles,
);

function manifestListedAgent(adapter: HarnessAdapter): void {
  const agentDir = adapter.layout.surfaces.agent;
  const home = adapter.layout.userSurfaceRoot;
  const listed = adapter.layout.manifestSurfaces?.agent;
  const plugin = adapter.dialect.experimental_agentFiles?.unnamed.plugin;
  test("a project agents file the plugin manifest lists is the plugin's agent", () => {
    // Guards: scope read from the path dropped a plugin's listed agent from every check.
    if (!agentDir || !home || !listed || plugin !== "agent") return;
    const base = `${home}/${agentDir}`;
    const r = scanAgentDir(adapter, base, {
      ...AGENT_DIR_DOCS,
      [`../../${adapter.layout.manifestPath}`]: JSON.stringify({
        name: "pp",
        [listed.key]: [`./${base}/desc-only.md`],
      }),
    });
    assert.deepEqual(
      new Set((r.notLoadedAgents ?? []).map((n) => n.path)),
      new Set(
        docKeys.filter((k) => k !== "desc-only.md").map((k) => `${base}/${k}`),
      ),
    );
  });
}
sharedSuite(
  "scanPlugin over a manifest-listed project agent file (#1123)",
  manifestListedAgent,
);
