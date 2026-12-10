/**
 * End-to-end `testbud audit` over the repo-shape matrix — driving the REAL built
 * CLI (`node dist/cli.js audit …`) the way a user does, across Claude Code,
 * Codex, mixed, instruction-only, and marketplace repos.
 *
 * Two fixture sources, by design:
 *   - DOGFOOD on real, SHA-pinned OSS plugins (test/dogfood/*) for the
 *     Claude Code surface — the grounded shapes that catch real-world bugs.
 *   - ARTIFICIAL fixtures for Codex / mixed / instruction-only / marketplace,
 *     which we have no vendored example of (built in a tmp dir, torn down after).
 *
 * Deterministic, model-free, offline → the FREE unit tier (like vendor.test.ts),
 * not the cap-gated e2e tier. It exercises the CLI WIRING the library-level
 * scan.test.ts can't: harness auto-detection, the ambiguity warning, the
 * `--harness=` override, the leaderboard branch, `--json`, and the exit code.
 */
import { describe, it, beforeAll, afterAll, expect } from "vitest";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  existsSync,
  rmSync,
} from "node:fs";
import { join, resolve, dirname } from "node:path";
import { tmpdir } from "node:os";
import { execSync, spawnSync } from "node:child_process";

import { VERBS } from "./cli-commands.js";
import { ADAPTERS, adapterForInstructionFile } from "./adapter-registry.js";
import type { HarnessAdapter } from "./core/adapter.js";
import { notYet, suite } from "./testing/harnesses.test-support.js";
import { skillsHome } from "./core/layout.js";
import { knownFlagsFor } from "./cli-flag-check.js";
import { adoptInstructionFileRemedy } from "./core/instruction-remedies.js";
import { z } from "zod";
import { RULES } from "./rules/index.js";
import { runCliInProcess, type CliResult } from "./host/cli-in-process.io.js";
import { AUDIT_SCHEMA_VERSION } from "./audit-report.js";

/** The part of `audit --json` the adoption tests read — parsed, not cast. */
const adoptableReport = z.object({
  adoptable: z
    .object({ surfaces: z.array(z.object({ path: z.string() })) })
    .optional(),
});

/** The `ungraded` blocks of `audit --json`, parsed rather than cast. */
const ungradedBlocks = z.object({
  ungraded: z
    .array(
      z.object({
        label: z.string(),
        rules: z.array(
          z.object({
            rule: z.string(),
            findings: z.array(
              z.object({
                kind: z.enum(["finding", "note"]),
                subject: z.string(),
                line: z.number().optional(),
                message: z.string(),
              }),
            ),
          }),
        ),
      }),
    )
    .optional(),
});

// __dirname is src/ when vitest resolves the .ts source → ".." is the repo root.
const CLI = resolve(import.meta.dirname, "..", "dist", "cli.js");

/**
 * The harness that reads `CLAUDE.md`, by name: for fixtures that hold no
 * harness's own file, where a headless run never guesses one (#1025).
 */
const MD_HARNESS = adapterForInstructionFile("CLAUDE.md")?.name ?? "";
const HARNESS = `--harness=${MD_HARNESS}`;
const agentsReader = adapterForInstructionFile("AGENTS.md");
const AGENTS_HARNESS = agentsReader?.name ?? "";
const AGENTS_MANIFEST = agentsReader?.layout.manifestPath ?? "";
const VENDOR = resolve(import.meta.dirname, "..", "test/dogfood");

async function run(
  args: string,
  cwd?: string,
  env?: Readonly<Record<string, string>>,
): Promise<CliResult> {
  // A default `audit` writes testbud-report.html + testbud-report.json into
  // `.testbud/report/` — suppress both here so the test run never drops an
  // artifact in the repo.
  // The dedicated write tests exercise those paths explicitly in a tmp cwd.
  const a =
    args.startsWith("audit ") && !args.includes("--json")
      ? `${args}${args.includes("--no-html") ? "" : " --no-html"}${args.includes("--no-json") ? "" : " --no-json"}`
      : args;
  return runCliInProcess(a.split(/\s+/).filter(Boolean), { cwd, env });
}

function vendored(prefix: string): string {
  const match = readdirSync(VENDOR, { withFileTypes: true }).find(
    (d) => d.isDirectory() && d.name.startsWith(prefix),
  );
  assert.ok(match, `no vendored plugin dir starting with "${prefix}"`);
  return join(VENDOR, match.name);
}

// --- Dogfood: real Claude Code OSS plugins -------------------------------------

describe("scan e2e — Claude Code (dogfood real OSS)", () => {
  it("reports a real multi-surface plugin (oh-my-claudecode)", async () => {
    const r = await run(`audit ${vendored("oh-my-claudecode")}`);
    assert.equal(r.exitCode, 0, "scan is read-only — always exits 0");
    assert.match(r.stdout, /Harness: claude-code \(from /);
    assert.match(r.stdout, /Skills \(\d+\)/);
    assert.match(r.stdout, /MCP servers: yes/); // it ships an MCP server
  });

  it("flags an inherits-all agent in a real plugin (wshobson-accessibility)", async () => {
    const r = await run(`audit ${vendored("wshobson-accessibility")}`);
    assert.equal(r.exitCode, 0);
    assert.match(r.stdout, /Harness: claude-code \(from /);
    // ships an agent with no `tools:` line → the inherits-all footgun
    assert.match(r.stdout, /inherits all — no contract/);
  });
});

// --- Artificial: the cc/codex/mixed/marketplace matrix -------------------------

/** A #1011 marketplace: the listing and one vendored member with one agent, paths from the listing harness's layout. */
function marketplaceWithAgent(
  mk: (rel: string, content: string) => void,
  name: string,
  memberManifest: boolean,
): void {
  const layout = adapterForInstructionFile("CLAUDE.md")?.layout;
  assert.ok(
    layout?.marketplacePath,
    "a harness declares a marketplace listing",
  );
  mk(
    join(name, layout.marketplacePath),
    JSON.stringify({
      name,
      plugins: [{ name: "team", source: "./plugins/team" }],
    }),
  );
  if (memberManifest)
    mk(
      join(name, "plugins/team", layout.manifestPath),
      JSON.stringify({ name: "team" }),
    );
  mk(
    `${name}/plugins/team/agents/planner.md`,
    "---\nname: planner\ndescription: plans work\ntools: Read, AskUserQuestion\n---\nbody\n",
  );
}

describe("scan e2e — artificial cc/codex/mixed/marketplace", () => {
  let root: string;
  const mk = (rel: string, content: string): void => {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  };
  const desc = (name: string): string =>
    `A skill ${name} that does varied work across many different cases here`;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "scan-e2e-"));

    // 1. A plain Claude Code repo: only a CLAUDE.md, no plugin surface.
    mk("normal/CLAUDE.md", "# Project\nRun the build before committing.\n");

    // 2. A Codex repo: AGENTS.md + TOML config (with MCP) + a skill.
    // The skill sits at `.agents/skills`, which is where Codex scans (vendor,
    // learn.chatgpt.com/docs/build-skills). It was at a root-level `skills/`
    // until 2026-09-21, i.e. this "real Codex repo" fixture was shaped like one
    // no Codex user has; the assertions below only mean something at the real path.
    mk("codex/AGENTS.md", "# Agent instructions\nUse `npm test`.\n");
    mk("codex/.codex/config.toml", "[mcp_servers]\n");
    mk(
      "codex/.agents/skills/foo/SKILL.md",
      `---\nname: foo\ndescription: ${desc("foo")}\n---\n# foo\n`,
    );

    // 2c. A Codex repo whose ONLY executable surface is its instruction file —
    // no skills, no MCP. Before #263 this repo was consent-INELIGIBLE (the
    // adoptability gate was `adapter.name === "claude-code" && …`) and was told
    // its preview was a Claude-Code-only follow-up.
    mk(
      "codexadopt/AGENTS.md",
      "# Agent instructions\nRun `npm test` before committing.\nSee `package.json`.\n",
    );
    mk("codexadopt/.codex/config.toml", 'model = "gpt-5"\n');

    // 2b. A Codex repo wired for `lint`: a TOML [hooks] line testbud did not write
    // (hand-written-hook, opted in, names it), an untested skill, and a subagent
    // rule that must report n/a (Codex has no subagents).
    mk("codexlint/AGENTS.md", "# Agent instructions\nUse `npm test`.\n");
    mk(
      "codexlint/.codex/config.toml",
      '[[hooks.PreToolUse]]\ncommand = "${PLUGIN_ROOT}/hooks/missing.sh"\n',
    );
    mk(
      "codexlint/.agents/skills/foo/SKILL.md",
      `---\nname: foo\ndescription: ${desc("foo")}\n---\n# foo\n`,
    );
    mk(
      "codexlint/.testbudrc.json",
      JSON.stringify({
        harnesses: { codex: {} },
        rules: {
          "hand-written-hook": "warn",
          "untested-skill": "warn",
          "subagent-tool-contract": "warn",
        },
      }),
    );

    // 3. A mixed repo: OWN files of both harnesses → ambiguous. CLAUDE.md +
    // AGENTS.md alone is not: AGENTS.md is shared, so it never decides (#1025);
    // the AGENTS.md reader's own manifest is what makes this repo both.
    mk("mixed/CLAUDE.md", "# CC\nRun `npm test`.\n");
    mk("mixed/AGENTS.md", "# Codex\nRun `make`.\n");
    mk(`mixed/${AGENTS_MANIFEST}`, "");

    // 3b. A repo that AUTO-DETECTS as claude-code (only a CLAUDE.md) but
    // config-DECLARES codex. Audit must honor the `.testbudrc.json` `harnesses`
    // key (dogfood A: it used to ignore it and scan as Claude Code).
    mk("cfgharness/CLAUDE.md", "# CC file\nRun `npm test`.\n");
    mk(
      "cfgharness/.testbudrc.json",
      JSON.stringify({ harnesses: { codex: {} } }),
    );

    // 3c. #240's repo SHAPE, end to end through the real binary: skills in a
    // dot-folder no harness reads (`.ai/`), with the instruction file at the
    // root belonging to the OTHER harness. Two fixtures, because the fix and
    // the symptom are the same tree with and without one config file.
    for (const d of ["vlad240", "vlad240cfg"]) {
      mk(`${d}/AGENTS.md`, "# Agent instructions\nRun `npm test` first.\n");
      mk(`${d}/.codex/config.toml`, 'model = "gpt-5"\n');
      for (const n of ["alpha", "beta"])
        mk(
          `${d}/.ai/skills/${n}/SKILL.md`,
          `---\nname: ${n}\ndescription: ${desc(n)}\n---\n# ${n}\n`,
        );
    }
    mk(
      "vlad240cfg/.testbudrc.json",
      JSON.stringify({
        harnesses: { "claude-code": { roots: [".ai"] }, codex: {} },
      }),
    );

    // 4. A marketplace: a marketplace.json over two member plugins.
    mk(
      "mp/.claude-plugin/marketplace.json",
      JSON.stringify({
        plugins: [
          { name: "alpha", source: "./plugins/alpha" },
          { name: "beta", source: "./plugins/beta" },
        ],
      }),
    );
    mk(
      "mp/plugins/alpha/skills/x/SKILL.md",
      `---\nname: x\ndescription: ${desc("x")}\n---\n# x\n`,
    );
    mk("mp/plugins/beta/.claude-plugin/plugin.json", '{"name":"beta"}\n');
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("CC instruction-only repo: detects claude-code + reports the instruction file", async () => {
    const r = await run(`audit ${join(root, "normal")}`);
    assert.equal(r.exitCode, 0);
    assert.match(r.stdout, /Harness: claude-code \(from /);
    assert.match(
      r.stdout,
      /Instructions: CLAUDE\.md \(hand-written, no spec\)/,
    );
    // 🔴 The sentence CHANGED with #240, and this fixture is the case it is about:
    // a repo with an instruction file and zero skills/agents/commands. `no structural
    // issues found` read as "I checked and it is clean" when nothing had been checked.
    // Asserted in both directions — the honest sentence present, the misleading one
    // gone — because a test that only looks for the new text would still pass if both
    // were printed.
    assert.match(
      r.stdout,
      /nothing to check — 0 skills, 0 agents, 0 commands were read/,
    );
    assert.doesNotMatch(r.stdout, /no structural issues found/);
  });

  it("Codex repo: detects codex, reports AGENTS.md + skill + TOML MCP", async () => {
    const r = await run(`audit ${join(root, "codex")}`);
    assert.equal(r.exitCode, 0);
    assert.match(r.stdout, /Harness: codex \(from /);
    assert.match(
      r.stdout,
      /Instructions: AGENTS\.md \(hand-written, no spec\)/,
    );
    assert.match(r.stdout, /Skills \(1\)/);
    assert.match(r.stdout, /MCP servers: yes/); // read from the TOML [mcp_servers]
  });

  /**
   * #263 END TO END, through `node dist/cli.js` and a real Codex repo.
   *
   * The adoptability preview — "what would testbud catch in YOUR repo?" — used
   * to be gated on `adapter.name === "claude-code"`, with a paired branch that
   * printed "adoptability preview … is Claude Code only for now — Codex support
   * is a follow-up". Reading `defaultDraft`, the reason was that its two
   * defaults ARE the two members of the Claude eval driver and nobody had
   * passed anything else: a TODO frozen into the report as if it were a vendor
   * fact. The drafter now takes the driving adapter's own eval driver, and the
   * VERIFIER was always deterministic and harness-free.
   *
   * 🔴 WHY THROUGH THE REAL BINARY AND NOT A UNIT TEST. What was deleted was a
   * WIRING decision in `cli-main.ts` — two branches and a printed sentence — and
   * a unit test of the drafter would have passed on either side of the change.
   * Both halves are asserted here: the sentence is gone, and the repo is now
   * consent-ELIGIBLE, which is the thing the gate actually denied.
   */
  it("#263: a Codex repo's instruction file is adoptability-eligible, and nothing is deferred to a follow-up", async () => {
    // `--no-interactive` keeps this a deterministic read: no consent prompt, no
    // model call, no `codex` binary needed. The eligibility is still observable,
    // because it decides whether the executing-checks nudge prints at all.
    const r = await run(`audit ${join(root, "codexadopt")} --no-interactive`);
    assert.equal(r.exitCode, 0);
    assert.match(r.stdout, /Harness: codex \(from /);

    // HALF ONE — the deferral sentence is gone. It named Claude Code as the
    // only supported harness for a tier that never needed one.
    assert.doesNotMatch(r.stdout, /Claude Code only/);
    assert.doesNotMatch(r.stdout, /adoptability preview/i);

    // HALF TWO — and it is gone because the tier is ELIGIBLE here, not because
    // the note was merely deleted. This fixture has NO skills and no repo-local
    // MCP, so the only thing that can make it consent-eligible is its
    // instruction file — exactly what `adoptableRefs` used to refuse on Codex.
    // With the gate in place this nudge did not print at all.
    assert.match(r.stdout, /Executing checks .* skipped/);
    assert.match(r.stdout, /AGENTS\.md/);
  });

  it("Codex repo: `lint` runs the layout-driven rules (shell hooks, untested) and reports subagent n/a", async () => {
    // `lint` operates on cwd, so run it INSIDE the fixture. Proves the
    // deterministic rules use the resolved Codex adapter (layout + dialect), not a
    // hard-coded Claude Code default.
    const r = await run("lint", join(root, "codexlint"));

    // The hook loaded from TOML [hooks] is one testbud did not write: the
    // shell-hooks rules ran for Codex and named it.
    assert.match(r.stdout, /Hand-written hooks:/);
    assert.match(r.stdout, /missing\.sh.*testbud did not write this line/);

    // untested-skill found the skill under the layout's skill dir.
    assert.match(r.stdout, /Untested surfaces:/);
    assert.match(r.stdout, /foo/);

    // A subagent rule is configured, but Codex has no subagents → n/a, not a
    // false pass and not a crash.
    assert.match(r.stdout, /Subagent tool-contract check:/);
    assert.match(r.stdout, /n\/a — codex has no subagents/);
  });

  it("mixed repo: warns it matches both harnesses, and --harness overrides", async () => {
    const auto = await run(`audit ${join(root, "mixed")}`);
    assert.equal(auto.exitCode, 0, auto.stdout + auto.stderr);
    // The stronger own file decides: a manifest outranks an instruction file.
    assert.match(
      auto.stdout,
      new RegExp(`Harness: ${AGENTS_HARNESS} \\(from ${AGENTS_MANIFEST}\\)`),
    );
    // The ambiguity notice now flows through the SAME resolveHarnessSelection
    // path as lint/compile (dogfood A) — it names both harnesses and points at
    // the config key / --harness override.
    assert.match(
      auto.stdout,
      new RegExp(`repo has files of ${AGENTS_HARNESS}, ${MD_HARNESS} `),
    );

    const forced = await run(`audit ${join(root, "mixed")} ${HARNESS}`);
    assert.match(forced.stdout, new RegExp(`Harness: ${MD_HARNESS} \\(from `));
    assert.doesNotMatch(forced.stdout, /repo has files of/); // override silences it
  });

  it("an unknown --harness fails with a clean message, not a stack trace (dogfood C2)", async () => {
    const r = await run(`audit ${join(root, "normal")} --harness=bogus`);
    assert.equal(r.exitCode, 2);
    assert.match(r.stderr, /Unknown harness "bogus"/);
    assert.match(r.stderr, /claude-code, codex/); // lists the known harnesses
    // A user-facing failure must NOT dump a Node stack trace.
    assert.doesNotMatch(r.stderr, /^\s+at .+\(.*\)/m);
  });

  it("honors the .testbudrc.json `harnesses` key (audit no longer ignores config)", async () => {
    // dogfood A: this repo auto-detects as claude-code (only a CLAUDE.md), but
    // config declares codex. Audit must scan as codex — before the fix it
    // ignored the declaration and reported claude-code. Config resolves from the
    // cwd (like `lint`), so run audit from INSIDE the fixture.
    const r = await run("audit .", join(root, "cfgharness"));
    // Exit 2, not 0: scanned AS CODEX this fixture holds no AGENTS.md and no
    // codex surface, so there is nothing to measure — which `audit` now reports
    // as a distinct outcome instead of a silent grade F at exit 0. The harness
    // resolution (the point of this test) is unchanged and still printed.
    assert.equal(r.exitCode, 2);
    assert.match(r.stdout, /Harness: codex \(from /);
    // A single configured harness is unambiguous → no override notice.
    assert.doesNotMatch(r.stdout, /repo matches/);
  });

  /**
   * #240 END TO END, through `node dist/cli.js` and a real `.testbudrc.json`.
   *
   * scan.test.ts already asserts the SCAN reads both halves in either order,
   * but it hands `scanPlugin` a `harnesses` array built in code. That leaves
   * the seam a user actually walks unasserted: writing the key into the file
   * and having it reach discovery. Both halves of the check live here — the
   * symptom without the file, the fix with it, same tree otherwise.
   */
  it("#240: `.ai/` skills are NAMED without config, and GRADED once declared", async () => {
    // Half one — no config. The tree is found and reported rather than silently
    // skipped, which is the part of #240 worth having on its own ("a scan that
    // opened no skill … should say so instead of grading it 100").
    const bare = await run(`audit ${join(root, "vlad240")}`);
    assert.match(bare.stdout, /Surfaces no harness reads/);
    assert.match(bare.stdout, /\.ai\/skills\//);
    // …and it points at the fix rather than only at moving the files.
    assert.match(bare.stdout, /roots/);
    // Not graded as a clean A: nothing readable was read.
    assert.doesNotMatch(bare.stdout, /Harness health: A \(100\/100\)/);

    // Half two — the SAME tree plus one config file. Config resolves from cwd,
    // so run from inside the fixture the way a user does.
    const cfg = await run("audit .", join(root, "vlad240cfg"));
    assert.match(cfg.stdout, /alpha/);
    assert.match(cfg.stdout, /beta/);
    // The instruction file belongs to the OTHER declared harness and is still
    // read — this is the half that vanished under `harness` + `surfaceRoots`.
    assert.match(cfg.stdout, /AGENTS\.md/);
    // And the finding is gone, because the tree now has a reader.
    assert.doesNotMatch(cfg.stdout, /Surfaces no harness reads/);
  });

  it("marketplace root: expands members into a ranked leaderboard", async () => {
    const r = await run(`audit ${join(root, "mp")}`);
    assert.equal(r.exitCode, 0);
    assert.match(r.stdout, /2 plugins detected → leaderboard mode/);
    assert.match(
      r.stdout,
      /Full report for any plugin: npx testbud audit <dir>/,
    );
    assert.match(r.stdout, /alpha/);
    assert.match(r.stdout, /beta/);
  });

  it("marketplace --json emits a versioned leaderboard envelope (not a bare array)", async () => {
    // Regression: the leaderboard path used to print a raw, unversioned array,
    // inconsistent with the single-plugin AuditReport contract. Now it's a
    // versioned object with a `kind:"leaderboard"` discriminant + `plugins[]`.
    const r = await run(`audit ${join(root, "mp")} --json`);
    assert.equal(r.exitCode, 0);
    const j = JSON.parse(r.stdout) as {
      meta: { tool: string; kind: string; schemaVersion: number };
      plugins: unknown[];
    };
    assert.equal(Array.isArray(j), false);
    assert.equal(j.meta.tool, "testbud");
    assert.equal(j.meta.kind, "leaderboard");
    assert.equal(typeof j.meta.schemaVersion, "number");
    assert.equal(Array.isArray(j.plugins), true);
    assert.equal(j.plugins.length, 2);
  });

  it("curated marketplace (all external members): reports honestly, not 'empty'", async () => {
    // obra/superpowers-marketplace, anthropics/claude-plugins-community shape —
    // every member is an external git/url plugin, nothing on disk.
    mk(
      "curated/.claude-plugin/marketplace.json",
      JSON.stringify({
        name: "curated",
        plugins: [
          { name: "p1", source: { source: "url", url: "https://x/1.git" } },
          { name: "p2", source: { source: "url", url: "https://x/2.git" } },
        ],
      }),
    );
    const r = await run(`audit ${join(root, "curated")}`);
    // Exit 2, not 0. This directory was NOT measured, and this repo's own rule
    // is that 1 means "I measured, and it's bad" while 2 means "I could not do
    // what you asked". At exit 0 an unscanned repo was byte-indistinguishable
    // from a clean one, which is how a suppressed audit went unnoticed.
    assert.equal(r.exitCode, 2);
    const out = r.stdout + r.stderr;
    assert.match(out, /marketplace "curated": 2 plugin\(s\), all external/i);
    assert.match(out, /[Cc]lone a member plugin/);
    assert.doesNotMatch(out, /no structural issues found/);
    assert.doesNotMatch(out, /nothing was loaded/);
  });

  it("a marketplace root with an AGENTS.md still reads its plugins' agents (#1011)", async () => {
    marketplaceWithAgent(mk, "mpagents", true);
    mk("mpagents/AGENTS.md", "# Agents\n");
    const r = await run(`audit ${join(root, "mpagents")}`);
    const out = r.stdout + r.stderr;
    // Guards: the planner agent is read, so its unavailable tool is reported instead of an A on nothing read.
    assert.match(out, /AskUserQuestion/);
    assert.doesNotMatch(out, /no skill, agent or command was read/);
  });

  it("a member listed by a marketplace is read as that marketplace's harness, not re-detected (#1011)", async () => {
    // A member with no manifest of its own (a marketplace-defined plugin) and its own AGENTS.md.
    marketplaceWithAgent(mk, "mpmember", false);
    mk("mpmember/plugins/team/AGENTS.md", "# Agents\n");
    const r = await run(`audit ${join(root, "mpmember")}`);
    const out = r.stdout + r.stderr;
    // Guards: the member's AGENTS.md does not turn a listed plugin into another harness's repo.
    assert.match(out, /AskUserQuestion/);
    assert.doesNotMatch(out, /no skill, agent or command was read/);
  });

  it("a directory that is BOTH a plugin and an external-member marketplace is still audited", async () => {
    // nyldn/claude-octopus shape: `.claude-plugin/` holds a `marketplace.json`
    // whose only member points at a url, AND a `plugin.json` naming this very
    // directory — which also ships real surfaces. The marketplace listing is a
    // statement about OTHER directories; it must not suppress this one.
    mk(
      "selfmarket/.claude-plugin/marketplace.json",
      JSON.stringify({
        name: "selfmarket",
        plugins: [
          { name: "me", source: { source: "url", url: "https://x/me.git" } },
        ],
      }),
    );
    mk(
      "selfmarket/.claude-plugin/plugin.json",
      JSON.stringify({ name: "me", version: "0.1.0", description: "me" }),
    );
    mk(
      "selfmarket/agents/worker.md",
      "---\nname: worker\ndescription: A worker subagent used by this fixture.\ntools: Read\n---\nbody\n",
    );
    const r = await run(`audit ${join(root, "selfmarket")}`);
    assert.equal(r.exitCode, 0);
    // The surfaces are reported, and a grade is produced.
    assert.match(r.stdout, /Agents \(1\)/);
    assert.match(r.stdout, /Harness health: [A-F]/);
    // And it is NOT mistaken for a curated marketplace with nothing to scan.
    assert.doesNotMatch(r.stdout + r.stderr, /nothing to audit/i);
  });

  it("--json emits the versioned AuditReport (harness + inventory)", async () => {
    const r = await run(`audit ${join(root, "codex")} --json`);
    assert.equal(r.exitCode, 0);
    const report = JSON.parse(r.stdout) as {
      meta: { schemaVersion: number; harness: string };
      inventory: { skills: number; mcp: boolean };
    };
    assert.equal(report.meta.schemaVersion, AUDIT_SCHEMA_VERSION);
    assert.equal(report.meta.harness, "codex");
    assert.equal(report.inventory.skills, 1);
    assert.equal(report.inventory.mcp, true);
  });
});

// --- folded deterministic fixes in the default `audit` report (was --explain/--fix-plan)

describe("a marketplace member's inherited harness (#1011)", () => {
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "mp-roots-"));
  });
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("does not erase the roots the config declares", async () => {
    const layout = adapterForInstructionFile("CLAUDE.md")?.layout;
    assert.ok(layout?.marketplacePath);
    const put = (rel: string, content: string): void => {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), content);
    };
    put(
      layout.marketplacePath,
      JSON.stringify({ name: "mp", plugins: [{ name: "self", source: "./" }] }),
    );
    put(
      ".ai/skills/alpha/SKILL.md",
      "---\nname: alpha\ndescription: A skill alpha that does varied work across many different cases here\n---\n# alpha\n",
    );
    put(
      ".testbudrc.json",
      JSON.stringify({ harnesses: { [layout.name]: { roots: [".ai"] } } }),
    );
    const r = await run("audit .", root);
    // Guards: the declared `.ai` root is still read when the member inherits the marketplace's harness.
    assert.doesNotMatch(r.stdout, /Surfaces no harness reads/);
    assert.match(r.stdout, /alpha/);
  });
});

describe("audit default — folds the deterministic fix into the report", () => {
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "audit-fixes-e2e-"));
    mkdirSync(join(root, "demo", ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(root, "demo", ".claude-plugin", "plugin.json"),
      '{"name":"demo"}\n',
    );
    mkdirSync(join(root, "demo", "agents"), { recursive: true });
    // A subagent whose `tools:` names "Reed" — a close typo of the real "Read",
    // so it's silently dropped: the subagent-tool-contract cause, with a
    // did-you-mean fix the default report now surfaces inline.
    writeFileSync(
      join(root, "demo", "agents", "rev.md"),
      `---\nname: rev\ndescription: Reviews code changes for correctness and style across the whole repo here\ntools: Reed\n---\n# rev\nReview stuff.\n`,
    );
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("the default report carries the health score + the ranked FIX with the detector + one-line fix", async () => {
    const r = await run(`audit ${join(root, "demo")}`);
    assert.equal(r.exitCode, 0);
    assert.match(r.stdout, /Harness health: [A-F] \(\d+\/100\)/);
    assert.match(r.stdout, /\[FIX\] rev/);
    assert.match(r.stdout, /\[subagent-tool-contract\]/);
    assert.match(r.stdout, /change the tool "Reed" to "Read"/);
  });

  it("--json emits the versioned AuditReport (the upload/CI contract)", async () => {
    const r = await run(`audit ${join(root, "demo")} --json`);
    assert.equal(r.exitCode, 0);
    const report = JSON.parse(r.stdout) as {
      meta: { schemaVersion: number; tool: string; dir: string };
      score: { overall: number; grade: string };
      recommendations: { surface: string }[];
    };
    assert.equal(report.meta.schemaVersion, AUDIT_SCHEMA_VERSION);
    assert.equal(report.meta.tool, "testbud");
    assert.ok(report.meta.dir, "meta.dir present");
    assert.ok(
      typeof report.score.overall === "number",
      "score.overall present",
    );
    assert.doesNotMatch(r.stdout, /\[FIX\]/);
  });
});

/** A tmp repo with a CLAUDE.md and the user's own `.gitignore`; `run` gets its root. */
function withAuditRepo(
  userIgnore: string,
  run: (root: string, sh: (cmd: string) => string) => void,
): void {
  const root = mkdtempSync(join(tmpdir(), "audit-repo-e2e-"));
  const sh = (cmd: string): string =>
    execSync(cmd, { cwd: root, encoding: "utf-8" });
  try {
    writeFileSync(join(root, "CLAUDE.md"), "# Rules\n\n- Never use eval().\n");
    writeFileSync(join(root, ".gitignore"), userIgnore);
    run(root, sh);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("audit leaves the repo as it found it (#762)", () => {
  // Guards: the README's promise that `audit` changes nothing you commit. A
  // git repo shows the same `git status` before and after a default audit, and
  // the user's own `.gitignore` is byte-identical — the report lands in
  // `.testbud/report/`, which `.testbud/.gitignore` keeps out of git.
  it("a default audit writes its report under .testbud/report/ and git status does not change", () => {
    withAuditRepo("node_modules/\n", (root, sh) => {
      sh("git init -q && git add -A");
      const gitStatus = (): string =>
        sh("git status --porcelain --untracked-files=all");
      const before = gitStatus();
      sh(`node ${CLI} audit . --no-open`);
      sh(`node ${CLI} audit . --no-open`);
      const report = join(root, ".testbud", "report");
      assert.ok(existsSync(join(report, "testbud-report.json")), "json");
      assert.ok(existsSync(join(report, "testbud-report.html")), "html");
      assert.ok(!existsSync(join(root, "testbud-report.json")), "not at root");
      assert.equal(
        readFileSync(join(root, ".gitignore"), "utf-8"),
        "node_modules/\n",
      );
      assert.equal(gitStatus(), before);
    });
  });

  it("--out=<dir> writes where the user says and leaves .gitignore alone", () => {
    withAuditRepo("", (root, sh) => {
      sh(`node ${CLI} audit . --out=reports --no-open`);
      assert.ok(existsSync(join(root, "reports", "testbud-report.json")));
      assert.equal(readFileSync(join(root, ".gitignore"), "utf-8"), "");
    });
  });
});

describe("audit → adoption — adoptable-surfaces nudge + JSON data", () => {
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "audit-adopt-e2e-"));
    const demo = join(root, "demo");
    mkdirSync(join(demo, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(demo, ".claude-plugin", "plugin.json"),
      '{"name":"demo"}\n',
    );
    // A model-invocable skill with NO spec → both adoptable (no .spec.ts) and a
    // triggerable surface (described, not user-invoked) → the two nudges fire.
    mkdirSync(join(demo, "skills", "deploy"), { recursive: true });
    writeFileSync(
      join(demo, "skills", "deploy", "SKILL.md"),
      `---\nname: deploy\ndescription: Deploys the application to production environments reliably and safely here\n---\n# deploy\nDeploy stuff.\n`,
    );
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("the terminal audit prints the adoptable-surfaces nudge + a behavioral nudge", async () => {
    const r = await run(`audit ${join(root, "demo")}`);
    assert.equal(r.exitCode, 0);
    // The adoption nudge — value-framed (why a spec), with the per-surface command.
    assert.match(r.stdout, /could be spec-managed/);
    assert.match(r.stdout, /npx testbud init/);
    assert.match(r.stdout, /--target=skills\/deploy\/SKILL\.md/);
    // The small behavioral "do your skills fire?" nudge.
    assert.match(r.stdout, /actually fire/);
    assert.match(r.stdout, /measureTriggerRate/);
  });

  it("--json carries adoptable surfaces + commands (no nudge text)", async () => {
    const r = await run(`audit ${join(root, "demo")} --json`);
    assert.equal(r.exitCode, 0);
    const report = JSON.parse(r.stdout) as {
      adoptable?: {
        createAllCommand: string;
        surfaces: { path: string; command: string }[];
      };
    };
    assert.ok(report.adoptable, "adoptable present in JSON");
    assert.equal(report.adoptable?.createAllCommand, "npx testbud init");
    const paths = report.adoptable?.surfaces.map((s) => s.path) ?? [];
    assert.ok(
      paths.includes("skills/deploy/SKILL.md"),
      "the un-spec'd skill is adoptable",
    );
    const deploy = report.adoptable?.surfaces.find(
      (s) => s.path === "skills/deploy/SKILL.md",
    );
    assert.equal(
      deploy?.command,
      "npx testbud init --target=skills/deploy/SKILL.md",
    );
    // JSON stays machine-clean — no human nudge text.
    assert.doesNotMatch(r.stdout, /could be spec-managed/);
    assert.doesNotMatch(r.stdout, /actually fire/);
  });
});

// Measured on a repo with six hand-written CLAUDE.md files (root + five nested):
// audit said "1 surface could be spec-managed" — it looked at the root file only,
// while `lint` warned about all six. Every hand-written instruction file counts,
// nested ones included; a spec-managed or opted-out one does not.
describe("audit → every hand-written instruction file, nested included", () => {
  let root: string;
  const handWritten = ["CLAUDE.md", "docs/AGENTS.md", "pkg/CLAUDE.md"];

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "audit-nested-instr-"));
    const put = (rel: string, text: string): void => {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    };
    for (const rel of handWritten) put(rel, `# ${rel}\n\nHand-written.\n`);
    put(
      "opt/CLAUDE.md",
      "<!-- testbud-disable require-instructions-spec -->\n# Mine\n",
    );
    put("managed/CLAUDE.md", "# Managed\n");
    put("managed/CLAUDE.md.spec.ts", "export default {};\n");
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("--json counts exactly the hand-written ones", async () => {
    const r = await run(`audit ${root} --json`);
    const report = adoptableReport.parse(JSON.parse(r.stdout));
    const paths = (report.adoptable?.surfaces ?? []).map((s) => s.path).sort();
    assert.deepEqual(paths, [...handWritten].sort());
  });

  it("the terminal lists each one and names how to adopt it", async () => {
    const r = await run(`audit ${root}`);
    for (const rel of handWritten)
      assert.match(r.stdout, new RegExp(`• ${rel.replace(".", "\\.")}\\n`));
    assert.doesNotMatch(r.stdout, /• opt\/CLAUDE\.md/);
    assert.doesNotMatch(r.stdout, /• managed\/CLAUDE\.md/);
    // The nudge indents the shared remedy, so compare line by line.
    for (const line of adoptInstructionFileRemedy("<path>").split("\n"))
      assert.ok(r.stdout.includes(line.trim()), line);
  });
});

describe("audit → a repo that declined specs (#766)", () => {
  it("still declines nested files once the rule is off by default", async () => {
    const declined = mkdtempSync(join(tmpdir(), "audit-declined-instr-"));
    try {
      mkdirSync(join(declined, "pkg"));
      writeFileSync(
        join(declined, "pkg", "CLAUDE.md"),
        "# Notes\n\nHand-written.\n",
      );
      // The gate-only setup is the real decline: it writes the rule off.
      const init = await run(`init --ci-only --no-plugin ${HARNESS}`, declined);
      assert.equal(init.exitCode, 0, init.stdout + init.stderr);
      const r = await run("audit --json", declined);
      const report = adoptableReport.parse(JSON.parse(r.stdout));
      // Guards: the adoption list follows the user's own decline, never the
      // rule's default (off since #766, yet zero-config still lists files).
      assert.deepEqual(
        (report.adoptable?.surfaces ?? []).map((s) => s.path),
        [],
      );
    } finally {
      rmSync(declined, { recursive: true, force: true });
    }
  });
});

// --- generate-harness: the whole-harness typed registry ------------------------
//
// Drives the REAL built CLI to emit `harness.gen.ts` over a dir of real specs.
// The fixture lives UNDER the repo root and the CLI runs with cwd = repo root,
// so both `testbud/spec` (the spec imports + the gen file's KnownAgentName) and
// the gen file's sibling `*.spec.ts` imports resolve. Covers the CLI wiring the
// library-level generate-harness.test.ts can't: spec loading, the duplicate
// non-zero exit, and the emitted file.
describe("generate-harness CLI", () => {
  const REPO = resolve(import.meta.dirname, "..");
  let dir = "";

  const PLANNER = `import { experimental_agent } from "testbud/spec";\nconst { result } = experimental_agent;
export default experimental_agent({
  name: "planner",
  description: "Break the request into an ordered plan. Dispatch first.",
  tools: ["Read", "Grep", "Glob"],
  output: result({ steps: "string[]" }, { reason: "string" }),
});
`;
  const IMPLEMENTER = `import { experimental_agent } from "testbud/spec";
export default experimental_agent({
  name: "implementer",
  description: "Implement the plan and prove the build passes.",
  tools: ["Read", "Edit", "Write", "Bash"],
});
`;

  beforeAll(() => {
    dir = mkdtempSync(join(REPO, ".tmp-genh-cli-"));
  });
  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("emits harness.gen.ts over a dir of specs (exit 0)", async () => {
    writeFileSync(join(dir, "planner.spec.ts"), PLANNER);
    writeFileSync(join(dir, "implementer.spec.ts"), IMPLEMENTER);
    writeFileSync(
      join(dir, "ship.spec.ts"),
      `import { experimental_agent } from "testbud/spec";\nconst { railway, delegate } = experimental_agent;
export default railway({ name: "ship", steps: [delegate("planner"), delegate("implementer")] });
`,
    );
    const out = join(dir, "harness.gen.ts");
    const r = await run(`generate harness ${dir} ${out} ${HARNESS}`, REPO);
    assert.equal(r.exitCode, 0, r.stdout);
    assert.ok(existsSync(out));
    const gen = readFileSync(out, "utf-8");
    assert.match(gen, /export const registry =/);
    assert.match(gen, /export type AgentName =/);
    assert.match(gen, /_edge_0: KnownAgentName<"planner", AgentName, "ship">/);
    assert.match(gen, /export const harnessCapabilities =/);
    // --check on the just-written file is a no-op (up to date)
    const chk = await run(
      `generate harness ${dir} ${out} --check ${HARNESS}`,
      REPO,
    );
    assert.equal(chk.exitCode, 0);
    assert.match(chk.stdout, /up to date/);
  });

  it("exits non-zero on a duplicate agent name", async () => {
    const dupDir = mkdtempSync(join(REPO, ".tmp-genh-dup-"));
    try {
      writeFileSync(join(dupDir, "a.spec.ts"), PLANNER);
      writeFileSync(
        join(dupDir, "b.spec.ts"),
        PLANNER.replace("Break the request", "A second planner colliding"),
      );
      const r = await run(
        `generate harness ${dupDir} ${join(dupDir, "harness.gen.ts")} ${HARNESS}`,
        REPO,
      );
      assert.notEqual(r.exitCode, 0);
      assert.match(r.stdout, /duplicate agent name "planner"/);
      assert.ok(!existsSync(join(dupDir, "harness.gen.ts")));
    } finally {
      rmSync(dupDir, { recursive: true, force: true });
    }
  });
});

// --- compile keeps an existing harness.gen.ts fresh ----------------------------
//
// The whole-harness registry tracks specs as a side effect of `compile`, so the
// user never hand-runs `generate-harness`. Opt-in: compile refreshes a registry
// that already exists (committed like a lockfile), never imposes one.
describe("compile refreshes harness.gen.ts", () => {
  const REPO = resolve(import.meta.dirname, "..");
  const SPECS: Record<string, string> = {
    "planner.md.spec.ts": `import { experimental_agent } from "testbud/spec";\nconst { result } = experimental_agent;
export default experimental_agent({ name: "planner", description: "Break the request into an ordered plan. Dispatch first.", tools: ["Read", "Grep", "Glob"], purity: "pure", output: result({ steps: "string[]" }, { reason: "string" }) });
`,
    "implementer.md.spec.ts": `import { experimental_agent } from "testbud/spec";
export default experimental_agent({ name: "implementer", description: "Implement the plan and prove the build passes.", tools: ["Read", "Edit", "Write", "Bash"], purity: "dangerously-unrestricted" });
`,
    "ship.md.spec.ts": `import { experimental_agent } from "testbud/spec";\nconst { railway, delegate } = experimental_agent;
export default railway({ name: "ship", steps: [delegate("planner"), delegate("implementer")] });
`,
  };

  function seed(): string {
    const dir = mkdtempSync(join(REPO, ".tmp-compile-genh-"));
    for (const [name, src] of Object.entries(SPECS))
      writeFileSync(join(dir, name), src);
    // Its own config makes the fixture its own project: a bare `compile` run
    // inside a checkout otherwise works on the checkout's root (#371). It
    // declares the harness: refreshing a registry never guesses one (#1025).
    writeFileSync(
      join(dir, ".testbudrc.json"),
      JSON.stringify({ harnesses: { [MD_HARNESS]: {} } }),
    );
    return dir;
  }

  it("refreshes a STALE harness.gen.ts on compile", async () => {
    const dir = seed();
    try {
      const out = join(dir, "harness.gen.ts");
      writeFileSync(out, "// stale\n");
      const r = await run("compile", dir);
      assert.equal(r.exitCode, 0, r.stdout);
      const gen = readFileSync(out, "utf-8");
      assert.match(gen, /export const registry =/);
      assert.match(gen, /KnownAgentName<"planner"/);
      assert.match(r.stdout, /refreshed harness\.gen\.ts/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does NOT create harness.gen.ts when absent (opt-in)", async () => {
    const dir = seed();
    try {
      const r = await run("compile", dir);
      assert.equal(r.exitCode, 0, r.stdout);
      assert.ok(!existsSync(join(dir, "harness.gen.ts")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- scan --capability-diff e2e (the moat #2 PR-comment surface) ---------------

/**
 * The capability lattice counts subagent `tools:` only, so the body runs on a
 * harness with a subagent surface; every fixture path is read off the injected
 * adapter's layout. A harness without subagents has nothing to diff until the
 * lattice reads its other surfaces (#747).
 */
const capabilityDiffE2e = (adapter: HarnessAdapter): void => {
  const agentsDir = adapter.layout.surfaces.agent;
  if (agentsDir === undefined)
    throw new Error(`${adapter.name} has no subagent surface to diff`);
  const manifest = adapter.layout.manifestPath;
  const plugin = JSON.stringify({ name: "demo" });
  const agent = (name: string, tools: string) =>
    `---\nname: ${name}\ndescription: A ${name} agent\ntools: ${tools}\n---\nbody\n`;

  // before: a read-only worker; after: the same worker GAINS Bash (blast radius up).
  function versions(): { before: string; after: string; root: string } {
    const root = mkdtempSync(join(tmpdir(), "testbud-capdiff-"));
    const mk = (sub: string, tools: string) =>
      tree(root, sub, {
        [manifest]: plugin,
        [`${agentsDir}/worker.md`]: agent("worker", tools),
      });
    return {
      before: mk("before", "Read, Grep"),
      after: mk("after", "Read, Grep, Bash"),
      root,
    };
  }

  it("flags a widened blast radius and exits 0 by default (informational)", async () => {
    const { before, after, root } = versions();
    try {
      const r = await run(`audit ${after} --capability-diff=${before}`);
      assert.equal(r.exitCode, 0, "widening is informational by default");
      assert.match(r.stdout, /WIDENED/);
      assert.match(r.stdout, /side-effecting: Bash/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("exits 1 on a widening with --fail-on-widen (the opt-in CI gate)", async () => {
    const { before, after, root } = versions();
    try {
      const r = await run(
        `audit ${after} --capability-diff=${before} --fail-on-widen`,
      );
      assert.equal(r.exitCode, 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reports no change when the surface is identical", async () => {
    const { after, root } = versions();
    try {
      const r = await run(
        `audit ${after} --capability-diff=${after} --fail-on-widen`,
      );
      assert.equal(r.exitCode, 0, "no widening → no gate trip");
      assert.match(r.stdout, /unchanged/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // The diff counts what the HARNESS loads, so both trees are read the same bare
  // way: `.testbudrc.json#exclude` and declared surface roots are grading scope,
  // and the harness loads an excluded agent regardless.

  it("an exclude added in the head cannot hide a widening", async () => {
    const root = mkdtempSync(join(tmpdir(), "testbud-capdiff-"));
    try {
      const before = tree(root, "before", {
        [manifest]: plugin,
        [`${agentsDir}/worker.md`]: agent("worker", "Read, Grep"),
      });
      const after = tree(root, "after", {
        [manifest]: plugin,
        [`${agentsDir}/worker.md`]: agent("worker", "Read, Grep"),
        [`${agentsDir}/evil.md`]: agent("evil", "Read, Bash"),
        ".testbudrc.json": JSON.stringify({
          exclude: [`${agentsDir}/evil.md`],
        }),
      });
      const r = await run(
        `audit . --capability-diff=${before} --fail-on-widen`,
        after,
      );
      // Guards: the exclude is grading scope; the harness still loads evil.md.
      assert.match(r.stdout, /WIDENED/);
      assert.equal(r.exitCode, 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("an excluded agent identical in both trees is unchanged (#481)", async () => {
    const root = mkdtempSync(join(tmpdir(), "testbud-capdiff-"));
    try {
      const files = {
        [manifest]: plugin,
        [`${agentsDir}/worker.md`]: agent("worker", "Read, Grep"),
        [`${agentsDir}/vendored.md`]: agent("vendored", "Read, Bash"),
      };
      const before = tree(root, "before", files);
      const after = tree(root, "after", {
        ...files,
        ".testbudrc.json": JSON.stringify({
          exclude: [`${agentsDir}/vendored.md`],
        }),
      });
      const r = await run(
        `audit . --capability-diff=${before} --fail-on-widen`,
        after,
      );
      // Guards: no false "narrowed (removed)" from an exclude on one side only.
      assert.match(r.stdout, /unchanged/);
      assert.doesNotMatch(r.stdout, /removed/);
      assert.equal(r.exitCode, 0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a declared surface root identical in both trees is unchanged", async () => {
    const root = mkdtempSync(join(tmpdir(), "testbud-capdiff-"));
    try {
      const files = {
        [manifest]: plugin,
        [`${agentsDir}/worker.md`]: agent("worker", "Read, Grep"),
        [`.ai/${agentsDir}/extra.md`]: agent("extra", "Read, Bash"),
        ".testbudrc.json": JSON.stringify({
          harnesses: { [adapter.name]: { roots: [".ai"] } },
        }),
      };
      const before = tree(root, "before", files);
      const after = tree(root, "after", files);
      const r = await run(
        `audit . --capability-diff=${before} --fail-on-widen`,
        after,
      );
      // Guards: a declared root is read on neither side, so it cannot widen.
      assert.match(r.stdout, /unchanged/);
      assert.equal(r.exitCode, 0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
};

suite("scan --capability-diff e2e", {
  "claude-code": capabilityDiffE2e,
  codex: notYet("#747"),
});

/** A tree of `files` under `root/sub`. */
function tree(
  root: string,
  sub: string,
  files: Readonly<Record<string, string>>,
): string {
  const dir = join(root, sub);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  return dir;
}

// ---------------------------------------------------------------------------
// audit → read-vs-run (env-gated; deterministic via explicit env). A plain
// `audit` is a deterministic READ; the executing checks are opt-in. These run
// non-TTY (execSync pipes), so they're headless — `audit` never PROMPTS, it
// stays a read + a loud nudge. The interactive ask-once path is unit-tested via
// decideExecute.
// ---------------------------------------------------------------------------

describe("audit: read-vs-run (executing checks are opt-in)", () => {
  let dir: string;
  const MODEL_ENV_KEYS = [
    "ANTHROPIC_API_KEY",
    "CLAUDECODE",
    "CLAUDE_CODE_ENTRYPOINT",
  ];

  function runEnv(
    args: string,
    env: Record<string, string | undefined>,
  ): string {
    // Start from a copy with all model-access signals stripped, then apply env.
    const base: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!(MODEL_ENV_KEYS as readonly string[]).includes(k)) base[k] = v;
    }
    try {
      return execSync(`node ${CLI} ${args}`, {
        encoding: "utf-8",
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 30000,
        cwd: dir,
        env: { ...base, ...env } as NodeJS.ProcessEnv,
      });
    } catch (e: unknown) {
      return (e as { stdout?: string }).stdout ?? "";
    }
  }

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "testbud-scan-nudge-"));
    mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(dir, ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: "nudge-demo" }),
    );
    mkdirSync(join(dir, "skills", "do-thing"), { recursive: true });
    writeFileSync(
      join(dir, "skills", "do-thing", "SKILL.md"),
      "---\nname: do-thing\ndescription: Does a thing when the user asks to do the thing.\n---\n\nBody.\n",
    );
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("a headless run stays a READ + a nudge (points to interactive + the API, no flag)", () => {
    const out = runEnv("audit .", { CLAUDECODE: "1" });
    assert.ok(out.includes("Executing checks"), "read-vs-run nudge");
    assert.ok(out.includes("interactively"), "points at the interactive path");
    assert.ok(!out.includes("--measure"), "no execution flag exists");
  });

  it("the nudge is model-agnostic — it's about execution, shown with or without a model", () => {
    const out = runEnv("audit .", {}); // all model signals stripped
    assert.ok(out.includes("Executing checks"), "nudge still shown");
  });

  it("stays silent under --json (machine output — no human nudge)", () => {
    const out = runEnv("audit . --json", { CLAUDECODE: "1" });
    assert.ok(!out.includes("Executing checks"), "no nudge in json mode");
  });

  it("--no-interactive never prompts (loud nudge only)", () => {
    const out = runEnv("audit . --no-interactive", { CLAUDECODE: "1" });
    assert.ok(out.includes("Executing checks"), "nudge shown, not a prompt");
  });

  it("a saved `audit.measure: true` is ignored with one warning and never rewritten", () => {
    const rc = join(dir, ".testbudrc.json");
    const saved = JSON.stringify({ audit: { measure: true } });
    writeFileSync(rc, saved);
    try {
      const r = spawnSync("node", [CLI, "audit", "."], {
        encoding: "utf-8",
        timeout: 30000,
        cwd: dir,
      });
      // Guards: the stale yes is named on stderr, once.
      expect(r.stderr.split("audit.measure: true").length - 1).toBe(1);
      // Guards: the stale yes does not run anything: the read still ends in the skip nudge.
      expect(r.stdout).toContain("Executing checks");
      // Guards: the audit never writes a yes (the file is byte-identical).
      expect(readFileSync(rc, "utf-8")).toBe(saved);
    } finally {
      rmSync(rc, { force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Health-score header in default single-dir scan output
// ---------------------------------------------------------------------------

describe("scan default output — health score header", () => {
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "scan-score-"));
    // A clean plugin — CLAUDE.md + one well-formed skill (nothing broken).
    mkdirSync(join(root, "skills", "greet"), { recursive: true });
    writeFileSync(join(root, "CLAUDE.md"), "# Project\nRun the build.\n");
    writeFileSync(
      join(root, "skills", "greet", "SKILL.md"),
      "---\nname: greet\ndescription: Greets the user warmly with a personalised message\n---\nGreet them.\n",
    );
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("prints a Harness health: <grade> (<score>/100) line before the report", async () => {
    const r = await run(`audit ${root}`);
    assert.equal(r.exitCode, 0);
    // The score header must appear.
    assert.match(r.stdout, /Harness health: [A-F] \(\d+\/100\)/);
    // The report body still follows.
    assert.match(r.stdout, /Scan:/);
  });

  it("score header is absent under --json (machine output)", async () => {
    const r = await run(`audit ${root} --json`);
    assert.equal(r.exitCode, 0);
    assert.doesNotMatch(r.stdout, /Harness health:/);
    // But the JSON still parses as the versioned AuditReport.
    const report = JSON.parse(r.stdout) as { meta: { dir: string } };
    assert.ok(report.meta.dir, "json has meta.dir");
  });

  it("a plain (headless) audit is a deterministic read — nothing executes", async () => {
    // A plain audit is a READ; the executing checks (live MCP + skill firing) are
    // opt-in. `root` ships a skill, so a headless run nudges toward them but runs
    // nothing. There is no safety battery in `audit` at all (it's a testing-API
    // capability now), so its section never appears.
    const r = await run(`audit ${root}`);
    assert.equal(r.exitCode, 0);
    assert.doesNotMatch(r.stdout, /Safety battery/);
    assert.match(r.stdout, /Executing checks/);
  });
});

// ---------------------------------------------------------------------------
// Default artifacts: testbud-report.html + testbud-report.json (the upload boundary)
// ---------------------------------------------------------------------------

describe("audit default artifacts (html + json) written to .testbud/report/", () => {
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "audit-artifacts-"));
    mkdirSync(join(root, "skills", "greet"), { recursive: true });
    writeFileSync(join(root, "CLAUDE.md"), "# Project\n");
    writeFileSync(
      join(root, "skills", "greet", "SKILL.md"),
      "---\nname: greet\ndescription: Greets the user warmly with a personalised message\n---\nGreet.\n",
    );
  });
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  // Run with cwd INSIDE the tmp dir (raw, not the suppressing `run` helper) so the
  // artifacts land in tmp (cleaned), and assert both are written + valid.
  it("writes a self-contained HTML report and a versioned JSON artifact", () => {
    execSync(`node ${CLI} audit .`, { cwd: root, encoding: "utf-8" });
    const html = join(root, ".testbud", "report", "testbud-report.html");
    const jsonPath = join(root, ".testbud", "report", "testbud-report.json");
    assert.ok(existsSync(html), "testbud-report.html written");
    assert.ok(existsSync(jsonPath), "testbud-report.json written");
    assert.match(readFileSync(html, "utf-8"), /^<!doctype html>/);
    const report = JSON.parse(readFileSync(jsonPath, "utf-8")) as {
      meta: { schemaVersion: number; generatedAt?: string };
      score: { overall: number };
    };
    assert.equal(report.meta.schemaVersion, AUDIT_SCHEMA_VERSION);
    assert.ok(report.meta.generatedAt, "json artifact is timestamped");
    assert.ok(typeof report.score.overall === "number");
  });

  it("--no-html --no-json suppresses both", () => {
    const report = join(root, ".testbud", "report");
    rmSync(report, { recursive: true, force: true });
    execSync(`node ${CLI} audit . --no-html --no-json`, {
      cwd: root,
      encoding: "utf-8",
    });
    assert.ok(!existsSync(join(report, "testbud-report.html")), "no html");
    assert.ok(!existsSync(join(report, "testbud-report.json")), "no json");
  });
});

describe("lint scopes surface checks to an explicit directory (P0-2)", () => {
  let repo: string;
  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "vig-lint-scope-"));
    // pkgA ships a subagent with a typo'd tool → subagent-tool-contract fires.
    mkdirSync(join(repo, "pkgA", "agents"), { recursive: true });
    writeFileSync(
      join(repo, "pkgA", "agents", "bad.md"),
      "---\nname: bad\ndescription: A reviewer subagent for pkgA here\ntools: Reat\n---\nReview.\n",
    );
    // pkgB is clean.
    mkdirSync(join(repo, "pkgB", "agents"), { recursive: true });
    writeFileSync(
      join(repo, "pkgB", "agents", "ok.md"),
      "---\nname: ok\ndescription: A clean reviewer subagent for pkgB here\ntools: Read\n---\nReview.\n",
    );
    writeFileSync(
      join(repo, ".testbudrc.json"),
      JSON.stringify({
        harnesses: { [MD_HARNESS]: {} },
        rules: { "subagent-tool-contract": "warn" },
      }),
    );
  });
  afterAll(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it("lint pkgA reports pkgA's typo'd subagent tool", async () => {
    const r = await run("lint pkgA", repo);
    assert.match(r.stdout, /Reat/, "the scoped dir's own issue is reported");
  });

  it("lint pkgB does NOT leak pkgA's issue (scoped away)", async () => {
    const r = await run("lint pkgB", repo);
    assert.ok(
      !/Reat/.test(r.stdout),
      "a surface outside the passed dir must never enter the report",
    );
  });
});

// #382 through the real binary: a skill ref that exists only at the repo root is
// a NOTE on every surface — audit text, audit JSON, lint line, CI annotation —
// and never fails lint, while a ref that exists nowhere still does. Skill
// location is a layout fact, so every registered adapter with skills runs.
describe("a skill ref that resolves only from the repo root is a note (#382)", () => {
  const repos: string[] = [];
  /** A repo whose one skill runs `scripts/leak.py`; `withScript` puts it at the root. */
  function makeRepo(skillsDir: string, withScript: boolean): string {
    const dir = mkdtempSync(join(tmpdir(), "vig-382-"));
    repos.push(dir);
    mkdirSync(join(dir, skillsDir, "rca"), { recursive: true });
    writeFileSync(
      join(dir, skillsDir, "rca", "SKILL.md"),
      "---\nname: rca\ndescription: runs the repository leak scanner before a commit\n---\nRun `scripts/leak.py` first.\n",
    );
    writeFileSync(
      join(dir, ".testbudrc.json"),
      JSON.stringify({ rules: { "skill-resource-resolves": "error" } }),
    );
    if (withScript) {
      mkdirSync(join(dir, "scripts"));
      writeFileSync(join(dir, "scripts", "leak.py"), "# repo root only\n");
    }
    return dir;
  }
  afterAll(() => {
    for (const d of repos) rmSync(d, { recursive: true, force: true });
  });

  for (const adapter of ADAPTERS) {
    const skillsDir = skillsHome(adapter.layout);
    if (skillsDir === null) continue;
    const harness = `--harness=${adapter.name}`;

    it(`${adapter.name}: audit prints the note, not a missing resource`, async () => {
      const r = await run(`audit ${harness}`, makeRepo(skillsDir, true));
      assert.match(
        r.stdout,
        /ℹ \S+SKILL\.md:5: rca: bundled resource "scripts\/leak\.py" resolves only from the repo root/,
      );
      assert.match(
        r.stdout,
        /add "scripts" to sharedDirs in \.testbudrc\.json/,
      );
      assert.doesNotMatch(r.stdout, /is referenced but missing/);
    });

    it(`${adapter.name}: audit --json carries the note in the ungraded block`, async () => {
      const r = await run(`audit ${harness} --json`, makeRepo(skillsDir, true));
      const blocks = ungradedBlocks
        .parse(JSON.parse(r.stdout))
        .ungraded?.flatMap((g) => g.rules);
      // zod drops the keys the schema does not name, so this compares exactly
      // the fields that locate the note.
      assert.deepEqual(blocks, [
        {
          rule: "skill-resource-resolves",
          findings: [
            {
              kind: "note",
              subject: "rca",
              line: 5,
              message:
                blocks?.[0]?.findings[0]?.message ??
                "(no message: fails below)",
            },
          ],
        },
      ]);
      assert.match(
        blocks?.[0]?.findings[0]?.message ?? "",
        /^bundled resource "scripts\/leak\.py" resolves only from the repo root/,
      );
    });

    it(`${adapter.name}: lint at "error" passes on the note and annotates it as a notice`, async () => {
      const r = await run(`lint ${harness}`, makeRepo(skillsDir, true), {
        GITHUB_ACTIONS: "true",
      });
      assert.equal(r.exitCode, 0, r.stdout);
      assert.ok(
        r.stdout.includes(
          `::notice file=${skillsDir}/rca/SKILL.md,line=5::rca: bundled resource "scripts/leak.py" resolves only from the repo root`,
        ),
        r.stdout,
      );
      assert.doesNotMatch(r.stdout, /::error/);
    });

    it(`${adapter.name}: lint at "error" still fails when the file exists nowhere`, async () => {
      const r = await run(`lint ${harness}`, makeRepo(skillsDir, false));
      assert.notEqual(r.exitCode, 0, r.stdout);
      assert.match(
        r.stdout,
        /SKILL\.md:5: rca: bundled resource "scripts\/leak\.py" is referenced but missing/,
      );
      assert.doesNotMatch(r.stdout, /resolves only from the repo root/);
    });
  }
});

// The rule map is an unscored experimental preview, so it follows the same
// switch as the "Experimental — not graded" blocks (#441): absent from a
// default audit on every surface, present once `--preset=experimental` is on.
describe("the rule map follows the ungraded switch", () => {
  let dir = "";
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "vig-rulemap-"));
    writeFileSync(
      join(dir, "CLAUDE.md"),
      "# Rules\n\n- Never use console.log in source files.\n- Do not use any in TypeScript.\n- Run npm test before every commit.\n",
    );
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const routing = z.object({ ruleRouting: z.unknown().optional() });

  it("a default audit prints no rule map and its JSON has no ruleRouting", async () => {
    assert.doesNotMatch(
      (await run("audit", dir)).stdout,
      /Rule map|⚙ \d+ custom/,
    );
    const json: unknown = JSON.parse((await run("audit --json", dir)).stdout);
    assert.equal(routing.parse(json).ruleRouting, undefined);
  });

  it("an ungraded-enabled audit prints the rule map and carries ruleRouting", async () => {
    assert.match(
      (await run("audit --preset=experimental", dir)).stdout,
      /Rule map \[experimental\]/,
    );
    const json: unknown = JSON.parse(
      (await run("audit --json --preset=experimental", dir)).stdout,
    );
    assert.notEqual(routing.parse(json).ruleRouting, undefined);
  });
});

// The `experimental` rule group through the real binary, on every adapter
// with skills: off by default (no finding, no block, score untouched),
// `--preset=experimental` turns it on at warn for one run (lint exits 0), a
// config entry turns it on with no flag, and whichever turned it on, the
// findings sit in the "Experimental — not graded" block and the score is the
// score of the same repo without the bad reference.
describe("the experimental rule group (skill-resource-resolves)", () => {
  const repos: string[] = [];
  /** A repo whose one skill reads `references/<ref>`; `bad` leaves it missing. */
  function makeRepo(
    skillsDir: string,
    bad: boolean,
    config?: Readonly<Record<string, unknown>>,
  ): string {
    const dir = mkdtempSync(join(tmpdir(), "vig-exp-"));
    repos.push(dir);
    mkdirSync(join(dir, skillsDir, "pdf", "references"), { recursive: true });
    writeFileSync(
      join(dir, skillsDir, "pdf", "SKILL.md"),
      "---\nname: pdf\ndescription: extracts text from a PDF with the bundled notes\n---\nRead [the notes](references/notes.md) first.\n",
    );
    // A sibling keeps `references/` non-empty: `instruction-reference-resolves`
    // reads an empty directory as a submodule not checked out and stays silent
    // under it, which would hide a double report of the missing notes.
    writeFileSync(
      join(dir, skillsDir, "pdf", "references", "forms.md"),
      "# forms\n",
    );
    if (!bad)
      writeFileSync(
        join(dir, skillsDir, "pdf", "references", "notes.md"),
        "# notes\n",
      );
    if (config !== undefined)
      writeFileSync(join(dir, ".testbudrc.json"), JSON.stringify(config));
    return dir;
  }
  /** The graded half of `audit --json`: what the experimental block must not move. */
  const graded = z.object({
    score: z.object({ overall: z.number().nullable(), grade: z.string() }),
    verdict: z.object({ sentence: z.string() }),
  });
  afterAll(() => {
    for (const d of repos) rmSync(d, { recursive: true, force: true });
  });

  for (const adapter of ADAPTERS) {
    const skillsDir = skillsHome(adapter.layout);
    if (skillsDir === null) continue;
    const harness = `--harness=${adapter.name}`;
    const graderOf = async (args: string, dir: string) =>
      graded.parse(
        JSON.parse((await run(`audit ${harness} --json ${args}`, dir)).stdout),
      );

    it(`${adapter.name}: off by default — lint and audit say nothing, the score is untouched`, async () => {
      const dir = makeRepo(skillsDir, true);
      const lint = await run(`lint ${harness}`, dir);
      assert.equal(lint.exitCode, 0, lint.stdout);
      assert.doesNotMatch(lint.stdout, /bundled resource/);
      const audit = await run(`audit ${harness}`, dir);
      assert.doesNotMatch(audit.stdout, /references\/notes\.md/);
      assert.doesNotMatch(audit.stdout, /Experimental — not graded/);
      const json: unknown = JSON.parse(
        (await run(`audit ${harness} --json`, dir)).stdout,
      );
      assert.equal(ungradedBlocks.parse(json).ungraded, undefined);
      assert.deepEqual(
        graded.parse(json),
        await graderOf("", makeRepo(skillsDir, false)),
      );
    });

    it(`${adapter.name}: --preset=experimental turns it on at warn — lint reports and exits 0`, async () => {
      const r = await run(
        `lint ${harness} --preset=experimental`,
        makeRepo(skillsDir, true),
      );
      assert.equal(r.exitCode, 0, r.stdout);
      assert.match(
        r.stdout,
        /⚠ \[skill-resource-resolves\] \S+SKILL\.md:5: pdf: bundled resource "references\/notes\.md" is referenced but missing/,
      );
    });

    it(`${adapter.name}: audit --preset=experimental shows the not-graded block, score unmoved`, async () => {
      const dir = makeRepo(skillsDir, true);
      const text = (await run(`audit ${harness} --preset=experimental`, dir))
        .stdout;
      assert.match(text, /Experimental — not graded:/);
      assert.match(
        text,
        /✗ \S+SKILL\.md:5: pdf: bundled resource "references\/notes\.md" is referenced but missing/,
      );
      const json: unknown = JSON.parse(
        (await run(`audit ${harness} --json --preset=experimental`, dir))
          .stdout,
      );
      const reporters = (ungradedBlocks.parse(json).ungraded ?? [])
        .flatMap((g) => g.rules)
        .filter((b) => b.findings.length > 0)
        .map((b) => b.rule);
      // Guards: the dead resource is reported once, by its owning rule — any
      // other experimental rule that reads the same SKILL.md stays silent on it.
      assert.deepEqual(reporters, ["skill-resource-resolves"]);
      assert.deepEqual(
        graded.parse(json),
        await graderOf("--preset=experimental", makeRepo(skillsDir, false)),
      );
    });

    it(`${adapter.name}: a config entry turns it on with no flag`, async () => {
      const dir = makeRepo(skillsDir, true, {
        rules: { "skill-resource-resolves": "warn" },
      });
      const lint = await run(`lint ${harness}`, dir);
      assert.equal(lint.exitCode, 0, lint.stdout);
      assert.match(lint.stdout, /is referenced but missing/);
      assert.match(
        (await run(`audit ${harness}`, dir)).stdout,
        /Experimental — not graded:/,
      );
      const viaExtends = makeRepo(skillsDir, true, {
        extends: "testbud:experimental",
      });
      assert.match(
        (await run(`lint ${harness}`, viaExtends)).stdout,
        /is referenced but missing/,
      );
    });

    it(`${adapter.name}: an explicit "off" in rules beats --preset=experimental`, async () => {
      const dir = makeRepo(skillsDir, true, {
        rules: { "skill-resource-resolves": "off" },
      });
      const r = await run(`lint ${harness} --preset=experimental`, dir);
      assert.doesNotMatch(r.stdout, /bundled resource/);
    });
  }

  it("an unknown preset is refused, exit 2, naming the valid ones", async () => {
    const r = await run(`lint --preset=strict`, makeRepo("skills", true));
    assert.equal(r.exitCode, 2);
    assert.match(r.stderr, /--preset: unknown preset "strict"/);
    assert.match(r.stderr, /Known: recommended, experimental\./);
  });

  it("--preset is a flag of audit and lint only", async () => {
    const r = await run(
      `compile --preset=experimental`,
      makeRepo("skills", true),
    );
    assert.equal(r.exitCode, 2);
    assert.match(r.stderr, /unknown flag "--preset=experimental"/);
  });
});

describe("lint of a foreign repo does not satisfy target refs from the caller's cwd", () => {
  let caller: string;
  let target: string;
  beforeAll(() => {
    // The CALLER's repo declares sharedDirs and HAS scripts/foo.py.
    caller = mkdtempSync(join(tmpdir(), "vig-caller-"));
    mkdirSync(join(caller, "scripts"), { recursive: true });
    writeFileSync(join(caller, "scripts", "foo.py"), "# caller's file\n");
    writeFileSync(
      join(caller, ".testbudrc.json"),
      JSON.stringify({
        sharedDirs: ["scripts"],
        rules: { "skill-resource-resolves": "warn" },
      }),
    );
    // The TARGET repo (elsewhere) has a skill referencing scripts/foo.py, which
    // is MISSING in the target. The caller's file must not satisfy it.
    target = mkdtempSync(join(tmpdir(), "vig-target-"));
    mkdirSync(join(target, "skills", "rca"), { recursive: true });
    writeFileSync(
      join(target, "skills", "rca", "SKILL.md"),
      "---\nname: rca\ndescription: references a shared script\n---\nRun `scripts/foo.py`.\n",
    );
  });
  afterAll(() => {
    rmSync(caller, { recursive: true, force: true });
    rmSync(target, { recursive: true, force: true });
  });

  it("flags the target's missing scripts/foo.py (not satisfied by the caller's copy)", async () => {
    const r = await run(`lint ${target} ${HARNESS}`, caller);
    assert.match(
      r.stdout,
      /foo\.py/,
      "a foreign-repo lint resolves shared refs against the TARGET, not the caller's cwd",
    );
  });
});

describe("audit share-link only for a whole-repo audit (Codex review)", () => {
  it("suppresses the share link for a SUBDIRECTORY audit (parent origin ≠ audited target)", async () => {
    const root = mkdtempSync(join(tmpdir(), "scan-sharelink-"));
    try {
      // A git repo with a github origin; the plugin lives in a subdir.
      execSync(
        "git init -q && git remote add origin https://github.com/foo/bar.git",
        {
          cwd: root,
          stdio: "ignore",
        },
      );
      writeFileSync(join(root, "CLAUDE.md"), "# repo root\nRun the build.\n");
      mkdirSync(join(root, "plugin"), { recursive: true });
      writeFileSync(
        join(root, "plugin", "CLAUDE.md"),
        "# plugin\nRun tests.\n",
      );

      // Whole-repo audit (target IS the git toplevel) → the share link is shown.
      const whole = await run("audit .", root);
      assert.match(whole.stdout, /Share this grade → .*foo\/bar/);

      // Subdir audit → git origin belongs to the PARENT, so the owner/repo link
      // would rerun a different audit → suppressed.
      const sub = await run("audit plugin", root);
      assert.doesNotMatch(sub.stdout, /Share this grade/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// ── Argument handling: refuse what we didn't understand ──────────────────────
// MEASURED before the fix:
//   $ npx testbud audit --this-flag-does-not-exist
//   Detected harness: claude-code … a complete audit … EXIT=0
// audit's flags decide what LEAVES the machine (--no-html, --no-json, --out=,
// --serve), so `--no-htlm` silently wrote the HTML report the author believed
// they had suppressed.

describe("unknown flags are refused, not swallowed", () => {
  it("audit: an unknown flag stops the run with a non-zero exit and names it", async () => {
    const r = await run("audit --this-flag-does-not-exist");
    assert.equal(r.exitCode, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /unknown flag "--this-flag-does-not-exist"/);
    assert.doesNotMatch(
      r.stdout,
      /^Harness: /m,
      "nothing may run before the argument is understood",
    );
  });

  it("audit: a TYPO of a real flag suggests the real one", async () => {
    const r = await run("audit --no-htlm");
    assert.equal(r.exitCode, 2);
    assert.match(r.stderr, /Did you mean `--no-html`\?/);
  });

  it("the hole is closed on every verb, not only audit", async () => {
    // Run from a THROWAWAY cwd. If this guard ever regresses, `init
    // --definitely-not-a-flag` runs a real `testbud init`, which writes specs, a
    // workflow and a config into whatever directory the test happened to be in —
    // observed once, in this repo, while proving the fix by reverting it.
    const sandbox = mkdtempSync(join(tmpdir(), "scan-flags-"));
    try {
      for (const verb of ["lint", "test", "eval", "compile", "eject", "init"]) {
        const r = await run(`${verb} --definitely-not-a-flag`, sandbox);
        assert.equal(
          r.exitCode,
          2,
          `${verb} accepted an unknown flag: ${r.stdout}${r.stderr}`,
        );
        assert.match(r.stderr, /unknown flag "--definitely-not-a-flag"/);
      }
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it("real flags still work (the fix must not over-reject)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "scan-flagok-"));
    try {
      writeFileSync(join(dir, "CLAUDE.md"), "# repo\nRun `npm test`.\n");
      const audit = await run(`audit ${dir} --no-open --harness=claude-code`);
      assert.equal(audit.exitCode, 0, audit.stdout + audit.stderr);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("`testbud <verb> --help` prints help instead of running the verb", () => {
  it("audit --help does not audit", async () => {
    const r = await run("audit --help");
    assert.equal(r.exitCode, 0, r.stderr);
    assert.match(r.stdout, /testbud audit \[dir\.\.\.\]/);
    assert.match(r.stdout, /^Flags: /m);
    assert.doesNotMatch(
      r.stdout,
      /^Harness: /m,
      "asking what a flag is called must not run the command",
    );
  });

  it("every verb answers --help", async () => {
    // Same throwaway cwd for the same reason: a regression here means the verb
    // RUNS, and `init` running is a side effect on whatever dir we are in.
    const sandbox = mkdtempSync(join(tmpdir(), "scan-help-"));
    try {
      for (const verb of ["init", "compile", "eject", "lint", "test", "eval"]) {
        const r = await run(`${verb} --help`, sandbox);
        assert.equal(r.exitCode, 0, `${verb} --help: ${r.stderr}`);
        assert.match(r.stdout, new RegExp(`testbud ${verb}`));
      }
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});

describe("`nothing to audit here` is a distinct outcome, not a grade of F", () => {
  // The measured trap: `testbud audit --json /some/path` — `--json` takes no
  // value, so the PATH became the positional scan dir, the audit ran over a
  // directory with no harness, and printed `skills: 0`, grade F, EXIT 0. That is
  // indistinguishable from a real audit of a repo that scores badly.
  it("an empty target exits non-zero and says there was nothing to measure", async () => {
    const root = mkdtempSync(join(tmpdir(), "scan-empty-"));
    try {
      // Told its harness: with none named, an empty dir is refused earlier,
      // for want of a harness (#1025) — same exit, no score either way.
      const r = await run(`audit ${root} ${HARNESS}`);
      assert.equal(r.exitCode, 2, r.stdout + r.stderr);
      assert.match(r.stderr, /nothing to audit in/);
      assert.match(r.stderr, /NOT a grade/);
      assert.doesNotMatch(
        r.stdout,
        /Overall|Grade/i,
        "no score may be printed for a target that was never measurable",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a real-but-bad harness still grades, and still exits 0", async () => {
    // The other side of the distinction: `audit` remains a read, so a repo that
    // scores badly is NOT an error — only "there was nothing here" is.
    const root = mkdtempSync(join(tmpdir(), "scan-bad-"));
    try {
      writeFileSync(join(root, "CLAUDE.md"), "# repo\nSee docs/nope.md\n");
      const r = await run(`audit ${root}`);
      assert.equal(r.exitCode, 0, r.stdout + r.stderr);
      assert.doesNotMatch(r.stderr, /nothing to audit/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("--json still emits the report for an empty target (machine contract kept)", async () => {
    const root = mkdtempSync(join(tmpdir(), "scan-empty-json-"));
    try {
      const r = await run(`audit --json ${root} ${HARNESS}`);
      assert.equal(r.exitCode, 2);
      const parsed = JSON.parse(r.stdout) as { score: { empty: boolean } };
      assert.equal(parsed.score.empty, true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a path that does not EXIST says so, instead of 'no surface was found'", async () => {
    // A directory that isn't there and a directory with nothing in it are
    // different facts, and only one of them is about the repo's harness. The
    // exit code was already 2; the wording made a typo'd dir in a multi-dir
    // leaderboard run read as a legitimately empty repo.
    const missing = join(tmpdir(), "testbud-definitely-absent-xyz123");
    const r = await run(`audit ${missing}`);
    assert.equal(r.exitCode, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /does not exist/);
    assert.doesNotMatch(
      r.stderr,
      /no claude-code surface .* was found there/,
      "a nonexistent path was never looked at, so nothing was 'found there'",
    );
  });
});

describe("the flag registry and the help text can't drift apart", () => {
  it("every flag the help text advertises is accepted by some verb", async () => {
    // The registry is derived from what the HANDLERS read. This is the other
    // direction: a flag we document but forgot to register would now be
    // rejected in a user's face, so fail here instead.
    const help = (await run("--help")).stdout;
    const advertised = new Set(help.match(/--[a-z][a-z0-9-]*/g) ?? []);
    // Top-level, handled before dispatch (not a verb flag).
    advertised.delete("--version");
    const accepted = new Set<string>();
    for (const verb of VERBS)
      for (const spec of knownFlagsFor(verb))
        accepted.add(spec.endsWith("=") ? spec.slice(0, -1) : spec);
    const missing = [...advertised].filter((f) => !accepted.has(f));
    assert.deepEqual(
      missing,
      [],
      `documented but unregistered: ${String(missing)}`,
    );
  });
});

/**
 * 🔴 A COVERAGE CAVEAT THAT ONLY `lint` PRINTS IS A CAVEAT NOBODY READS.
 *
 * `formatUntestedReport` (the `lint` renderer) gained two qualifier lines — the
 * retired `testbud:covers` marker, and a run record older than the text it
 * measured. `audit` assembles its own fact block from the SAME report and
 * carried neither, so the note that exists to explain a silent migration was
 * itself silent for anyone whose habit is `audit`. Measured 2026-08-18 before
 * the fix: `lint` named the file, `audit` printed `Untested surfaces: 0`.
 *
 * Both halves, because an advisory line cannot be noticed missing: it FIRES on a
 * repo that has the marker, and is SILENT on one that does not.
 */
describe("audit carries the coverage caveats, not just lint", () => {
  const skill = (name: string): string =>
    `---\nname: ${name}\ndescription: A skill ${name} that does varied work across many different cases here\n---\n\n# ${name}\n`;

  it("names a test file still carrying the retired `testbud:covers` marker", async () => {
    const root = mkdtempSync(join(tmpdir(), "audit-caveat-"));
    try {
      mkdirSync(join(root, ".claude/skills/foo"), { recursive: true });
      writeFileSync(join(root, ".claude/skills/foo/SKILL.md"), skill("foo"));
      writeFileSync(
        join(root, ".claude/skills/foo/foo.harness.mjs"),
        "// testbud:covers skills/foo\n",
      );
      const r = await run(`audit ${root}`);
      assert.match(r.stdout, /still carry the retired `testbud:covers` marker/);
      assert.match(r.stdout, /foo\.harness\.mjs/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("says nothing extra about coverage when there is nothing to say", async () => {
    const root = mkdtempSync(join(tmpdir(), "audit-caveat-clean-"));
    try {
      mkdirSync(join(root, ".claude/skills/foo"), { recursive: true });
      writeFileSync(join(root, ".claude/skills/foo/SKILL.md"), skill("foo"));
      writeFileSync(
        join(root, ".claude/skills/foo/foo.harness.mjs"),
        "console.log('ok');\n",
      );
      const r = await run(`audit ${root}`);
      assert.doesNotMatch(r.stdout, /testbud:covers/);
      assert.doesNotMatch(r.stdout, /measured, but not this version/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/**
 * The same list, one caveat later. `retiredTestNames` was added to
 * `coverageCaveats` and wired nowhere else; this asserts it reached the product
 * — `audit`, not just `lint` — because "it is on the shared list, so it must
 * render" is the reasoning that lost the other two caveats for a release.
 */
describe("a newly added coverage caveat reaches audit through the shared list", () => {
  it("names a `<surface>.test.*` sitting beside an untested skill", async () => {
    const root = mkdtempSync(join(tmpdir(), "audit-retired-suffix-"));
    try {
      mkdirSync(join(root, ".claude/skills/foo"), { recursive: true });
      writeFileSync(
        join(root, ".claude/skills/foo/SKILL.md"),
        `---\nname: foo\ndescription: A skill foo that does varied work across many different cases here\n---\n\n# foo\n`,
      );
      writeFileSync(
        join(root, ".claude/skills/foo/foo.test.mjs"),
        "// a skill test, misnamed\n",
      );
      const r = await run(`audit ${root}`);
      assert.match(r.stdout, /foo\.test\.mjs/);
      assert.match(r.stdout, /vitest\/jest/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// One answer to "is this rule on?" (`applyRules`): `audit` shows what a rule
// found only when the config turns the rule on — the answer `lint` gets. The
// rule is found by the scan field it declares, not by spelling its id.
describe("audit → a rule that is off shows nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "testbud-audit-off-"));
  const hookRule = RULES.find(
    (r) => "legacy" in r && r.legacy.scanField === "handWrittenHooks",
  );
  const withRule = async (severity: string): Promise<string> => {
    writeFileSync(
      join(dir, ".testbudrc.json"),
      JSON.stringify({ rules: { [hookRule?.id ?? ""]: severity } }),
    );
    return (await run("audit . --no-interactive", dir)).stdout;
  };

  beforeAll(() => {
    mkdirSync(join(dir, "hooks"), { recursive: true });
    writeFileSync(join(dir, "CLAUDE.md"), "# Instructions\nRun `npm test`.\n");
    writeFileSync(
      join(dir, "hooks", "hooks.json"),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            { hooks: [{ type: "command", command: "./hooks/guard.sh" }] },
          ],
        },
      }),
    );
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("a hook line testbud did not write is shown when its rule is on…", async () => {
    expect(hookRule).toBeDefined();
    expect(await withRule("warn")).toMatch(/guard\.sh.*testbud did not write/);
  });

  it("…and not shown when the rule is off", async () => {
    expect(await withRule("off")).not.toMatch(/testbud did not write/);
  });
});
