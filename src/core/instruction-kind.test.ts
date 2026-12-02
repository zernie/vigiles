// The four conditions of `instructionKindOf`, over FAKE loaders shaped like the
// three kinds of harness (#765): one that follows `@` imports, one that loads
// a file and does not, and one whose loading of a name depends on its folder.
// Each adapter's real shape is tested in its own `redirect-kind.test.ts`.
import { describe, it, expect } from "vitest";
import {
  instructionKindOf,
  type InstructionLoader,
} from "./instruction-kind.js";

const NAMES = ["CLAUDE.md", "AGENTS.md"];

/** Loads CLAUDE.md; a file of `@` lines only is a redirect to them. */
const FOLLOWER: InstructionLoader = {
  loads: (_folder, name) => name === "CLAUDE.md",
  redirectTargets: (text) => {
    const lines = text.split("\n").filter((l) => l !== "");
    const all = lines.length > 0 && lines.every((l) => l.startsWith("@"));
    return all ? lines.map((l) => l.slice(1)) : undefined;
  },
};
/** Loads AGENTS.md and reads it as text: no imports. */
const LITERAL: InstructionLoader = {
  loads: (_folder, name) => name === "AGENTS.md",
};
/** Loads CLAUDE.md only when no AGENTS.md sits beside it. */
const FALLBACK: InstructionLoader = {
  loads: (folder, name) => name === "CLAUDE.md" && !("AGENTS.md" in folder),
};

interface Repo {
  readonly files: Readonly<Record<string, string>>;
  readonly loaders: readonly InstructionLoader[];
  readonly unlinted?: readonly string[];
}

const kindIn = (repo: Repo, path: string) =>
  instructionKindOf(
    {
      loaders: repo.loaders,
      read: (p) => repo.files[p],
      isLinted: (p) => p in repo.files && !(repo.unlinted ?? []).includes(p),
      names: NAMES,
    },
    path,
    repo.files[path] ?? "",
  );

const REAL = "Run the package tests before commit.\n";

describe("a redirect: a pointer whose obligation moves to a linted target", () => {
  it.each([
    ["root", "CLAUDE.md", "AGENTS.md"],
    ["nested", "packages/a/CLAUDE.md", "packages/a/AGENTS.md"],
  ])("a %s pointer, resolved from its own folder", (_w, path, target) => {
    const files = { [path]: "@AGENTS.md\n", [target]: REAL };
    // Guards: the #765 shape, with a harness that does not load the pointer beside.
    expect(kindIn({ files, loaders: [FOLLOWER, LITERAL] }, path)).toEqual({
      kind: "redirect",
      to: [target],
    });
  });

  it("a harness whose fallback is suppressed by the file beside does not own it", () => {
    const files = { "CLAUDE.md": "@AGENTS.md\n", "AGENTS.md": REAL };
    // Guards: ownership comes from the load model at that folder, not a list of names.
    expect(
      kindIn({ files, loaders: [FOLLOWER, FALLBACK] }, "CLAUDE.md").kind,
    ).toBe("redirect");
  });
});

describe("every doubt is INSTRUCTIONS (the spec demand stays)", () => {
  it("a harness that loads it and does not follow imports vetoes", () => {
    // No AGENTS.md at the root, so the fallback loads CLAUDE.md as plain text.
    const files = { "CLAUDE.md": "@x/AGENTS.md\n", "x/AGENTS.md": REAL };
    // Guards: the follower alone WOULD call it a redirect; only the veto flips it.
    expect(kindIn({ files, loaders: [FOLLOWER] }, "CLAUDE.md").kind).toBe(
      "redirect",
    );
    expect(
      kindIn({ files, loaders: [FOLLOWER, FALLBACK] }, "CLAUDE.md").kind,
    ).toBe("instructions");
  });

  it("a file no declared harness loads", () => {
    const files = { "AGENTS.md": "@CLAUDE.md\n", "CLAUDE.md": REAL };
    expect(kindIn({ files, loaders: [FOLLOWER] }, "AGENTS.md").kind).toBe(
      "instructions",
    );
  });

  it("a file the follower reads as content", () => {
    const files = {
      "CLAUDE.md": "@AGENTS.md\nNever force-push.\n",
      "AGENTS.md": REAL,
    };
    expect(kindIn({ files, loaders: [FOLLOWER] }, "CLAUDE.md").kind).toBe(
      "instructions",
    );
  });

  it.each([
    ["is missing", { "CLAUDE.md": "@AGENTS.md\n" }, []],
    [
      "is not linted (excluded, fixture, rule off)",
      { "CLAUDE.md": "@AGENTS.md\n", "AGENTS.md": REAL },
      ["AGENTS.md"],
    ],
    [
      "is itself a redirect (two pointers, no instructions)",
      { "CLAUDE.md": "@x/CLAUDE.md\n", "x/CLAUDE.md": "@../CLAUDE.md\n" },
      [],
    ],
    ["leaves the repository", { "CLAUDE.md": "@../AGENTS.md\n" }, []],
    ["is the file itself", { "CLAUDE.md": "@CLAUDE.md\n" }, []],
    [
      "is not an instruction file (a linted skill owes no instructions spec)",
      { "CLAUDE.md": "@skills/x/SKILL.md\n", "skills/x/SKILL.md": REAL },
      [],
    ],
  ])("the target %s", (_w, files, unlinted) => {
    const repo = { files, loaders: [FOLLOWER], unlinted };
    expect(kindIn(repo, "CLAUDE.md").kind).toBe("instructions");
  });
});
