/**
 * `referenceSources` — which files the dead-reference detector reads, assembled
 * from what the scan loaded: the instruction files either view loads, and the
 * surfaces the classifier recognises, each at its real path.
 */
import { describe, it, expect } from "vitest";

import {
  EMPTY_CHAIN,
  type InstructionViews,
  type LoadedInstruction,
} from "./core/instruction-chain.js";
import {
  outsideBundles,
  referenceSources,
  type ReferenceSourceInput,
} from "./reference-sources.js";
import type { SurfaceClassifier } from "./scan-core.js";

const under =
  (dir: string) =>
  (f: string): boolean =>
    f.startsWith(`${dir}/`);

const CLS: SurfaceClassifier = {
  isSkill: under("skills"),
  isAgent: under("agents"),
  isCommand: under("commands"),
  agentName: () => null,
  isRule: () => false,
};

const loaded = (path: string): LoadedInstruction => ({
  path,
  role: "root",
  scope: "repo",
});

const views = (
  effective: readonly string[],
  committed: readonly string[],
): InstructionViews => ({
  effective: { ...EMPTY_CHAIN, loaded: effective.map(loaded) },
  committed: { ...EMPTY_CHAIN, loaded: committed.map(loaded) },
});

const input = (more: Partial<ReferenceSourceInput>): ReferenceSourceInput => ({
  files: {},
  cls: CLS,
  root: "/repo",
  instructionFiles: {},
  views: views([], []),
  skills: [],
  ...more,
});

describe("referenceSources", () => {
  it("reads the instruction files either view loads, and no other", () => {
    const sources = referenceSources(
      input({
        instructionFiles: { "A.md": "a", "B.md": "b", "C.md": "c" },
        views: views(["A.md"], ["B.md"]),
      }),
    );
    // Guards: a file neither view loads is not the harness's, so it is not read.
    expect(sources).toEqual([
      { path: "A.md", text: "a" },
      { path: "B.md", text: "b" },
    ]);
  });

  it("reads skills, subagents and commands; ignores any other loaded file", () => {
    const sources = referenceSources(
      input({
        files: {
          "skills/a/SKILL.md": "s",
          "agents/b.md": "g",
          "commands/c.md": "c",
          "plugin.json": "{}",
        },
      }),
    );
    expect(sources.map((s) => s.path)).toEqual([
      "skills/a/SKILL.md",
      "agents/b.md",
      "commands/c.md",
    ]);
  });

  it("blanks the frontmatter but keeps every line number", () => {
    const text = "---\nname: b\n---\n\nsee [x](y.md)";
    const [s] = referenceSources(input({ files: { "agents/b.md": text } }));
    expect(s?.text.split("\n")).toHaveLength(text.split("\n").length);
    expect(s?.text).not.toContain("name: b");
    expect(s?.text.split("\n")[4]).toBe("see [x](y.md)");
  });

  it("blanks a loaded instruction file's frontmatter the same way", () => {
    const text = "---\npaths: [docs/gone.md]\n---\n\nsee [x](y.md)";
    const [s] = referenceSources(
      input({
        instructionFiles: { "rules/a.md": text },
        views: views(["rules/a.md"], []),
      }),
    );
    // Guards: an instruction file's YAML is not prose either; every source
    // kind is read through the same blanking.
    expect(s?.text.split("\n")).toEqual(["", "", "", "", "see [x](y.md)"]);
  });
});

describe("referenceSources — skills and moved surfaces", () => {
  it("a skill brings its directory and the tokens the resource rule owns", () => {
    const [s] = referenceSources(
      input({
        files: { "skills/a/SKILL.md": "s" },
        skills: [
          { path: "skills/a/SKILL.md", resourceIssues: [{ ref: "run.sh" }] },
        ],
      }),
    );
    expect(s?.roots).toEqual(["skills/a"]);
    expect([...(s?.owned ?? [])]).toEqual(["run.sh"]);
  });

  it("a skill the scan has no record of owns nothing", () => {
    const [s] = referenceSources(
      input({ files: { "skills/a/SKILL.md": "s" } }),
    );
    expect([...(s?.owned ?? [])]).toEqual([]);
  });

  it("a surface the loader moved is reported at its path on disk", () => {
    const [moved, outside] = referenceSources(
      input({
        files: { "skills/a/SKILL.md": "s", "skills/b/SKILL.md": "t" },
        sources: {
          "skills/a/SKILL.md": "/repo/tools/a/SKILL.md",
          "skills/b/SKILL.md": "/elsewhere/b/SKILL.md",
        },
      }),
    );
    expect(moved?.path).toBe("tools/a/SKILL.md");
    expect(moved?.roots).toEqual(["tools/a"]);
    // Guards: a path outside the scanned root keeps the loader's key.
    expect(outside?.path).toBe("skills/b/SKILL.md");
  });

  it("a skill at the root has no directory of its own", () => {
    const cls = { ...CLS, isSkill: (f: string) => f === "SKILL.md" };
    const [s] = referenceSources(input({ cls, files: { "SKILL.md": "s" } }));
    expect(s?.roots).toEqual([]);
  });
});

describe("referenceSources — folder instruction files", () => {
  it("reads each folder's own file after the launch files, before the surfaces", () => {
    const sources = referenceSources(
      input({
        instructionFiles: { "AGENTS.md": "root" },
        views: views(["AGENTS.md"], []),
        files: { "skills/a/SKILL.md": "s" },
        folderFiles: {
          "web/AGENTS.md": "web",
          "web/.tool/rules/x.md": "---\npaths: ['*.ts']\n---\nrule",
        },
      }),
    );
    // Guards: an on-demand file is read, with its frontmatter blanked so its
    // line numbers stay the file's own.
    expect(sources.map((s) => [s.path, s.text])).toEqual([
      ["AGENTS.md", "root"],
      ["web/AGENTS.md", "web"],
      ["web/.tool/rules/x.md", "\n\n\nrule"],
      ["skills/a/SKILL.md", "s"],
    ]);
  });

  it.each([
    "vendor/lib/AGENTS.md",
    "pkg/third_party/x/CLAUDE.md",
    "test/fixtures/repo/AGENTS.md",
    "src/__fixtures__/a/CLAUDE.md",
    "go/testdata/AGENTS.md",
    "dist/AGENTS.md",
  ])("skips %s, which belongs to another tree", (path) => {
    const sources = referenceSources(input({ folderFiles: { [path]: "x" } }));
    // Guards: a vendored, fixture or build copy is not this repository's instruction.
    expect(sources).toEqual([]);
  });

  it("a folder file the launch read already holds is read once", () => {
    const sources = referenceSources(
      input({
        instructionFiles: { "docs/CLAUDE.md": "a" },
        views: views(["docs/CLAUDE.md"], []),
        folderFiles: { "docs/CLAUDE.md": "a" },
      }),
    );
    expect(sources.map((s) => s.path)).toEqual(["docs/CLAUDE.md"]);
  });
});

describe("outsideBundles", () => {
  it("drops the folder files a nested bundle reads itself, and keeps the rest", () => {
    const files = {
      "web/CLAUDE.md": "w",
      "plugins/p/CLAUDE.md": "p",
      "plugins/p/docs/CLAUDE.md": "d",
      "plugins/pp/CLAUDE.md": "q",
    };
    // Guards: a nested bundle's files leave, a sibling sharing its prefix stays.
    expect(Object.keys(outsideBundles(files, ["plugins/p"]))).toEqual([
      "web/CLAUDE.md",
      "plugins/pp/CLAUDE.md",
    ]);
    expect(outsideBundles(files, [])).toEqual(files);
  });
});
