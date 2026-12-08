/**
 * Tests for manifest-listed surfaces (src/manifest-surfaces.ts), read through
 * the real loader and scanner (#1098).
 *
 * Measured 2026-12-08 on origin/main 055295c, through the built CLI
 * (`vigiles audit --json`): a plugin whose `plugin.json` lists its agents
 * (`"agents": ["./api-designer.md", …]`, no `agents/` dir) and a plugin with
 * only `lspServers` both scored grade F, 0/100, "no loadable plugin surface",
 * while the same agents moved into `agents/` scored A. Claude Code loads all
 * three. The tests below hold the fixed contract: listed files are loaded the
 * way the harness's own path rules say, and a plugin vigiles has nothing to
 * check in is not scored rather than failed.
 */
import { describe, expect, test } from "vitest";

import { describeNotLoaded, loadPlugin } from "./plugin-loader.js";
import { claudeCodeAdapter } from "./adapters/claude-code/adapter.js";
import { codexAdapter } from "./adapters/codex/adapter.js";
import { mapView } from "./core/map-view.js";
import { scanPlugin } from "./scan.js";
import { scoreReport } from "./score-core.js";
import { auditScore } from "./audit-score.js";

const { layout, dialect } = claudeCodeAdapter;
const MANIFEST = layout.manifestPath;
/** Where the loader keys a root-scope surface file: its materialize prefix. */
const under = (surface: string | undefined, rel: string): string =>
  `${layout.userSurfaceRoot ?? ""}/${surface ?? ""}/${rel}`;
const AGENT = (rel: string): string => under(layout.surfaces.agent, rel);
const SKILL = (rel: string): string => under(layout.surfaces.skill, rel);
const COMMAND = (rel: string): string => under(layout.surfaces.command, rel);
const keysUnder = (
  files: Readonly<Record<string, string>>,
  prefix: string,
): readonly string[] =>
  Object.keys(files)
    .filter((k) => k.startsWith(prefix))
    .sort();

const agent = (name: string): string =>
  `---\nname: ${name}\ndescription: Use when designing ${name} work.\ntools: Read, Grep\n---\nYou are ${name}.\n`;

const skill = (name: string): string =>
  `---\nname: ${name}\ndescription: Use when doing ${name} work.\n---\nDo ${name}.\n`;

const manifest = (extra: Record<string, unknown>): string =>
  JSON.stringify({ name: "p", version: "1.0.0", description: "d", ...extra });

/** The two plugin shapes from the issue, plus the positive control. */
const SHAPES = {
  // One of the official LSP plugins: nothing but a language server.
  lspOnly: {
    [MANIFEST]: manifest({
      lspServers: { typescript: { command: "typescript-language-server" } },
    }),
  },
  // A VoltAgent-style plugin: agents listed by path, no agents/ directory.
  listedAgents: {
    [MANIFEST]: manifest({
      agents: ["./api-designer.md", "./backend-developer.md"],
    }),
    "api-designer.md": agent("api-designer"),
    "backend-developer.md": agent("backend-developer"),
  },
  // The same agent files in the default directory: always scored.
  agentsDir: {
    [MANIFEST]: manifest({}),
    "agents/api-designer.md": agent("api-designer"),
    "agents/backend-developer.md": agent("backend-developer"),
  },
} as const;

const scan = (files: Readonly<Record<string, string>>) =>
  scanPlugin(mapView(files, "/p"), layout, dialect);

const loaded = (files: Readonly<Record<string, string>>) =>
  loadPlugin(mapView(files, "/p"), layout);

describe("the plugin shapes from #1098", () => {
  test("agents listed in plugin.json are loaded and scored like agents/", () => {
    const listed = scan(SHAPES.listedAgents);
    const control = scan(SHAPES.agentsDir);
    // Guards: listed agents read as an empty machine (F, 0/100).
    expect(listed.agents.map((a) => a.name).sort()).toEqual(
      control.agents.map((a) => a.name).sort(),
    );
    expect(listed.agents).toHaveLength(2);
    expect(scoreReport(listed).score).toBe(scoreReport(control).score);
    expect(auditScore(listed).grade).toBe(auditScore(control).grade);
    expect(auditScore(listed).grade).not.toBeNull();
  });

  test("a plugin with only LSP servers is not scored, and not called empty", () => {
    const r = scan(SHAPES.lspOnly);
    expect(r.lsp).toBe(true);
    const s = auditScore(r);
    // Guards: a plugin Claude Code loads graded F/0 "no loadable plugin surface".
    expect(s.grade).toBeNull();
    expect(s.overall).toBeNull();
    expect(s.empty).toBe(false);
    expect(scoreReport(r)).toEqual({
      score: null,
      issues: ["nothing vigiles checks: LSP servers only"],
    });
  });

  test("a .lsp.json at the plugin root declares LSP servers too", () => {
    const r = scan({
      [MANIFEST]: manifest({}),
      [layout.lspServers?.configFile ?? "missing"]: "{}",
    });
    expect(r.lsp).toBe(true);
  });

  test("a plugin with no surface at all is not scored, and is empty", () => {
    const s = auditScore(scan({ [MANIFEST]: manifest({}) }));
    expect(s.grade).toBeNull();
    expect(s.empty).toBe(true);
  });
});

describe("Claude Code's path rules", () => {
  test("a listed agents key REPLACES agents/", () => {
    const p = loaded({
      [MANIFEST]: manifest({ agents: ["./x.md"] }),
      "x.md": agent("x"),
      "agents/hidden.md": agent("hidden"),
    });
    // Guards: the default dir still read when the manifest replaced it.
    expect(keysUnder(p.files, AGENT(""))).toEqual([AGENT("x.md")]);
    expect(p.sources[AGENT("x.md")]).toBe("/p/x.md");
  });

  test("a listed skills key ADDS to skills/", () => {
    const p = loaded({
      [MANIFEST]: manifest({ skills: ["./extra/two"] }),
      "skills/one/SKILL.md": skill("one"),
      "extra/two/SKILL.md": skill("two"),
    });
    // Guards: an added skill dir hiding the default one, or keyed off its folder.
    expect(keysUnder(p.files, SKILL(""))).toEqual([
      SKILL("one/SKILL.md"),
      SKILL("two/SKILL.md"),
    ]);
  });

  test("a commands object maps names to a source file or inline content", () => {
    const p = loaded({
      [MANIFEST]: manifest({
        commands: {
          about: { content: "Say hello." },
          build: { source: "./cmd/build.md" },
        },
      }),
      "cmd/build.md": "Build it.",
    });
    expect(p.files[COMMAND("about.md")]).toBe("Say hello.");
    expect(p.files[COMMAND("build.md")]).toBe("Build it.");
    expect(p.sources[COMMAND("about.md")]).toBe(`/p/${MANIFEST}`);
  });

  test("paths the harness refuses are reported, never loaded", () => {
    const p = loaded({
      [MANIFEST]: manifest({
        agents: ["x.md", "./../outside.md", "./agents-dir", "./gone.md"],
      }),
      "x.md": agent("x"),
      "agents-dir/a.md": agent("a"),
    });
    // Guards: a path without ./, one leaving the plugin, a directory under a
    // files-only key, and a missing file each loading silently or vanishing.
    expect(keysUnder(p.files, AGENT(""))).toEqual([]);
    const reasons = p.notLoaded.map((n) => describeNotLoaded(n));
    expect(reasons).toHaveLength(4);
    expect(reasons.some((r) => r.includes("must start with ./"))).toBe(true);
    expect(reasons.some((r) => r.includes("leaves the plugin root"))).toBe(
      true,
    );
  });

  test("a skills entry naming a file, not a directory, is refused", () => {
    const p = loaded({
      [MANIFEST]: manifest({ skills: ["./SKILL.md"] }),
      "SKILL.md": skill("root"),
    });
    expect(p.notLoaded).toHaveLength(1);
  });

  test('a skills entry of "." loads the plugin root as one skill', () => {
    const p = loaded({
      [MANIFEST]: manifest({ skills: ["."] }),
      "SKILL.md": skill("p"),
    });
    expect(p.files[SKILL("p/SKILL.md")]).toBe(skill("p"));
  });
});

describe("a harness whose layout lists no manifest surfaces", () => {
  test("Codex ignores a plugin.json-style agents key", () => {
    const { layout: codex } = codexAdapter;
    // Guards: one harness's manifest semantics leaking into another's.
    expect(codex.manifestSurfaces).toBeUndefined();
    expect(codex.lspServers).toBeUndefined();
    const p = loadPlugin(
      mapView(
        {
          [codex.manifestPath]: manifest({ agents: ["./x.md"] }),
          "x.md": agent("x"),
        },
        "/p",
      ),
      codex,
    );
    expect(Object.values(p.files)).not.toContain(agent("x"));
    expect(p.notLoaded).toEqual([]);
  });
});
