/**
 * Faithful adoption suite — the deterministic markdown → spec converter.
 *
 * The load-bearing claim is ROUND-TRIP fidelity: `compile(adopt(file)) ≈ file`.
 * So beyond the structural unit checks, the `round-trip` block adopts a file,
 * compiles the resulting spec via the REAL `compileInstructionFile`, and asserts the
 * original content is reproduced with no compile errors.
 */
import { describe, it, expect, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

import {
  adoptMarkdown,
  adoptToSpec,
  renderSection,
  sectionParts,
  type PathKind,
} from "./adopt.js";
import { compileInstructionFile } from "./compile.js";
import {
  REQUIRE_INSTRUCTIONS_SPEC_DISABLE,
  ejectMarkdown,
} from "./integrity.js";
import {
  REPO_ROOT,
  cleanupTmpDir,
  humanCliEnv,
  makeTmpDir,
} from "./test-utils.js";

/** Compile an adopted file the way `vigiles init` does, returning the markdown
 *  + errors. Pure (sections-only specs touch no linter/fs). */
async function recompile(markdown: string, target = "CLAUDE.md") {
  const spec = adoptToSpec(markdown, target);
  return await compileInstructionFile(
    {
      _specType: "claude",
      target: spec.target,
      layout: "verbatim",
      sections: spec.sections,
      maxSectionLines: spec.maxSectionLines,
      rules: {},
    },
    { basePath: REPO_ROOT, specFile: `${target}.spec.ts` },
  );
}

/** What `eject` must hand back for `original`: the file, plus the one marker line. */
const ejectedFrom = (original: string): string =>
  `${REQUIRE_INSTRUCTIONS_SPEC_DISABLE}\n${original}`;

describe("adoptToSpec — structure", () => {
  it("starts a section at every # and ## heading, heading line included", () => {
    const md = `# My Project Guide

Intro.

## Positioning

What this does.

## Commands

- \`npm test\` — run tests
`;
    const spec = adoptToSpec(md, "CLAUDE.md");
    expect(Object.keys(spec.sections)).toEqual([
      "My Project Guide",
      "Positioning",
      "Commands",
    ]);
    // Guards: #1163 the title h1 being dropped or replaced by the file name.
    expect(spec.sections["My Project Guide"]).toBe(
      "# My Project Guide\n\nIntro.\n",
    );
    // "Commands" is kept as a faithful prose section (verbatim), NOT routed to
    // the structured commands field — adoption never validates, just reproduces.
    expect(spec.sections["Commands"]).toBe(
      "## Commands\n\n- `npm test` — run tests\n",
    );
  });

  it("partitions the file: the sections joined by a newline are the file", () => {
    const md =
      "Lead-in.\n# Title\n\n\n## A\nbody  \n\n\n## B\nno final newline";
    const spec = adoptToSpec(md, "CLAUDE.md");
    expect(Object.keys(spec.sections)).toEqual(["Preamble", "Title", "A", "B"]);
    expect(Object.values(spec.sections).join("\n")).toBe(md);
  });

  it("keeps ### subheadings INSIDE a section body", () => {
    const md = `## Rules

### No console

Use the logger.
`;
    const spec = adoptToSpec(md, "CLAUDE.md");
    expect(Object.keys(spec.sections)).toEqual(["Rules"]);
    expect(spec.sections["Rules"]).toContain("### No console");
  });

  it("capitalizes a reserved lowercase heading key (no compile clash)", () => {
    const spec = adoptToSpec(`# CLAUDE.md\n\n## rules\n\nx\n`, "CLAUDE.md");
    expect(Object.keys(spec.sections)).toEqual(["CLAUDE.md", "Rules"]);
    expect(spec.sections["Rules"]).toBe("## rules\n\nx\n");
  });

  it("labels a heading JavaScript would reorder or swallow, keeping the order", () => {
    const md = "## Setup\n\na\n## 2\n\nb\n## __proto__\n\nc\n";
    const spec = adoptToSpec(md, "CLAUDE.md");
    // Guards: an array-index key moving to the front, `__proto__` vanishing.
    expect(Object.keys(spec.sections)).toEqual([
      "Setup",
      "Section 2",
      "Section __proto__",
    ]);
    expect(Object.values(spec.sections).join("\n")).toBe(md);
  });

  it("does NOT split on a ## inside a fenced code block", () => {
    const md = `## Shell

\`\`\`sh
## not a heading
echo hi
\`\`\`
`;
    const spec = adoptToSpec(md, "CLAUDE.md");
    expect(Object.keys(spec.sections)).toEqual(["Shell"]);
    expect(spec.sections["Shell"]).toContain("## not a heading");
  });

  it("does NOT mis-split on a ## inside a NESTED / UNBALANCED fence (the toggle-bug regression)", () => {
    // A stray single ``` inside a 4-backtick block is an ODD number of
    // fence-looking lines — the old naive `inFence = !inFence` toggle flipped to
    // "outside" and promoted the following `##` to a bogus section, swallowing
    // the real `## Rules` after it. The shared markdown-it oracle keeps the whole
    // outer block fenced, so only Setup + Rules are real sections.
    const md = `## Setup

\`\`\`\`markdown
To open a code block, type:
\`\`\`
## Heading INSIDE the outer block
\`\`\`\`

## Rules

Be nice.
`;
    const spec = adoptToSpec(md, "CLAUDE.md");
    expect(Object.keys(spec.sections)).toEqual(["Setup", "Rules"]);
    expect(spec.sections["Setup"]).toContain(
      "## Heading INSIDE the outer block",
    );
    expect(spec.sections["Rules"]).toBe("## Rules\n\nBe nice.\n");
  });

  it("dedupes duplicate headings instead of dropping content", () => {
    const md = `## Notes\n\nfirst\n\n## Notes\n\nsecond\n`;
    const spec = adoptToSpec(md, "CLAUDE.md");
    expect(Object.keys(spec.sections)).toEqual(["Notes", "Notes (2)"]);
    expect(spec.sections["Notes (2)"]).toBe("## Notes\n\nsecond\n");
  });

  it("does not collide the preamble with a literal ## Preamble heading", () => {
    const spec = adoptToSpec(`Lead-in.\n\n## Preamble\n\nbody\n`, "CLAUDE.md");
    expect(Object.keys(spec.sections)).toEqual(["Preamble", "Preamble (2)"]);
  });

  /**
   * Adoption must not fail on prose the user already has, so the guard is
   * raised — but to EXACTLY the longest section, never above it. The old
   * `longest + 50` pre-approved the next fifty lines of growth for the one
   * population whose file is already oversized, which is the opposite of what
   * a guard is for. Asserting the exact value is the whole point: any headroom
   * at all is the defect.
   */
  it("raises maxSectionLines to exactly the longest section, with no headroom", () => {
    const long = Array.from({ length: 220 }, (_, i) => `line ${i}`).join("\n");
    const spec = adoptToSpec(`## Small\n\nx\n## Big\n\n${long}\n`, "CLAUDE.md");
    expect(spec.maxSectionLines).toBe(spec.sections["Big"].split("\n").length);
  });

  it("leaves the guard alone when every section fits", () => {
    const spec = adoptToSpec(`# CLAUDE.md\n\n## Small\n\nshort\n`, "CLAUDE.md");
    expect(spec.maxSectionLines).toBeUndefined();
  });
});

describe("adoptMarkdown — generated source", () => {
  /**
   * The raised guard ships with its debt in words. A bare number reads as a
   * considered setting; without the comment nobody can tell that the value was
   * accepted as-is, or by how much it exceeds the budget.
   */
  it("renders the raised guard as a stated debt, not a bare number", () => {
    // 257 body lines + the heading, a blank and the final empty line: 260.
    const long = Array.from({ length: 257 }, (_, i) => `line ${i}`).join("\n");
    const { source } = adoptMarkdown(`## Big\n\n${long}\n`, "CLAUDE.md");
    expect(source).toContain("maxSectionLines: 260,");
    expect(source).toContain("Adopted as-is");
    expect(source).toContain("60 over the 200-line budget");
    expect(source).toContain("it is a debt, not a setting");
  });

  it("emits a target line only for a non-CLAUDE.md target", () => {
    expect(
      adoptMarkdown(`# CLAUDE.md\n\n## A\n\nx\n`, "CLAUDE.md").source,
    ).not.toContain("target:");
    expect(
      adoptMarkdown(`# AGENTS.md\n\n## A\n\nx\n`, "AGENTS.md").source,
    ).toContain('target: "AGENTS.md"');
  });

  it("declares the verbatim layout, emits empty rules, and never infers a rule", () => {
    const { source } = adoptMarkdown(`# CLAUDE.md\n\n## A\n\nx\n`, "CLAUDE.md");
    expect(source).toContain('import { instructionFile } from "vigiles/spec"');
    expect(source).toContain('layout: "verbatim",');
    expect(source).toContain("rules: {},");
    // No rule is INFERRED: no enforce/guidance import.
    expect(source).not.toContain('"vigiles/spec";\nimport');
  });

  it("escapes backticks, ${} and carriage returns in the template literal", () => {
    const md = "## Cmds\r\n\r\nRun `npm test` and `${X}` now.\r\n";
    const { source } = adoptMarkdown(md, "CLAUDE.md");
    expect(source).toContain("\\`npm test\\`");
    expect(source).toContain("\\${X}");
    // Guards: a raw CR in a template literal reads back as LF, losing CRLF.
    expect(source).not.toContain("\r");
    expect(source).toContain("\\r\n");
  });
});

/**
 * The round-trip contract (#1163): `adopt → compile → eject` gives the file
 * back byte for byte, plus the one documented marker line. Each fixture below
 * breaks a different assumption a headed layout made: a title other than the
 * file name, no title, text before the title, a second `#`, blank-line runs,
 * trailing spaces, no final newline, CRLF, an empty file. A file led by YAML
 * frontmatter comes back with no marker, since one there would displace it.
 */
const ROUND_TRIP: Readonly<Record<string, string>> = {
  "a title that is not the file name":
    "# My Project\n\n## Rules\n\n- Be nice.\n",
  "no title at all": "- Always use `eqeqeq`.\n",
  "text before the title": "<!-- generated -->\n# Guide\n\nIntro.\n",
  "a second h1 and lowercase headings":
    "# One\n\n## setup\nx\n# Two\n\n## commands\n\ny\n",
  "blank-line runs and trailing spaces":
    "## A  \n\n\n\nbody  \n\n\n\n## B\n\n\n",
  "no final newline": "# T\n\n## A\n\nlast line",
  "closing hashes and odd spacing": "#   Title ##\n##    Spaced   \n\nbody\n",
  "CRLF line endings": "# T\r\n\r\n## A\r\n\r\nbody\r\n",
  "an empty file": "",
  "a heading JavaScript would reorder": "## B\n\nb\n## 2\n\ntwo\n## 1\n\none\n",
  "every template-literal hazard":
    "## X\n\n`a` \\` ${HOME} \\${x} \\\n```\n${y}\n```\n",
  "frontmatter first": "---\ntitle: x\n---\n\n# T\n\nbody\n",
};

describe("round-trip — eject(compile(adopt(file))) is the file", () => {
  for (const [what, md] of Object.entries(ROUND_TRIP))
    it(`gives back ${what}`, async () => {
      const out = await recompile(md);
      expect(out.errors).toEqual([]);
      const back = ejectMarkdown(out.markdown)?.markdown;
      const expected = md.startsWith("---\n") ? md : ejectedFrom(md);
      // Guards: #1163 any step of adopt, compile or eject changing a byte.
      expect(back).toBe(expected);
    });
});

/** The vendored real instruction files: every `*.md` of the dogfood corpus folder. */
const CORPUS = join(REPO_ROOT, "test", "dogfood", "instruction-files");

describe("round-trip — the vendored real instruction files", () => {
  const files = readdirSync(CORPUS).filter((f) => f.endsWith(".md"));
  it("has files to read", () => {
    // Guards: an empty corpus folder turning every case below into a silent pass.
    expect(files).not.toEqual([]);
  });
  for (const f of files)
    it(`gives back ${f}`, async () => {
      const md = readFileSync(join(CORPUS, f), "utf-8");
      const back = ejectMarkdown((await recompile(md)).markdown)?.markdown;
      // Guards: #1163 a real file losing a byte through adopt, compile and eject.
      expect(back).toBe(ejectedFrom(md));
    });
});

/* ── adoption extracts refs that RESOLVE (2026-09-02) ──────────────────────── */
/*
 * The measured problem: adoption transcribed faithfully and extracted NOTHING, so
 * the price (build artifact, blocked hand edits, escaped backticks) was paid at
 * once while the payoff waited on a manual pass nobody ran. The filter is not a
 * heuristic about what LOOKS like our path — it is whether the path RESOLVES here
 * and now, which is exactly what makes a described third-party repo's path
 * unemittable rather than a false positive.
 */
describe("adoption emits verified refs for paths that resolve", () => {
  const here = new Set(["docs/guide.md", "scripts/lint.sh"]);
  const kindOf = (p: string): PathKind => (here.has(p) ? "file" : "missing");

  it("emits file() for a backticked path that resolves today", () => {
    const r = adoptMarkdown(
      "## Setup\n\nRead `docs/guide.md` first.\n",
      "CLAUDE.md",
      { kindOf },
    );
    expect(r.source).toMatch(/\$\{file\("docs\/guide\.md"\)\}/);
    expect(r.adoptedRefs).toEqual(["docs/guide.md"]);
    expect(r.source).toMatch(/import \{ instructionFile, prose, file \}/);
  });

  it("leaves a path that does NOT resolve as inert prose", () => {
    // The 907-unresolvable half of the adopter's corpus: paths inside the repo a
    // skill DESCRIBES. Emitting these is what would make compile start red.
    const r = adoptMarkdown(
      "## X\n\nSee `internal/checkout/service.go`.\n",
      "CLAUDE.md",
      { kindOf },
    );
    expect(r.source).not.toMatch(/\$\{file\(/);
    expect(r.adoptedRefs).toEqual([]);
    expect(r.source).toMatch(/import \{ instructionFile \}/);
  });

  it("never emits a URL, an absolute path, a home path or an escape", () => {
    const md =
      "## X\n\n`https://ex.com/a/b` `/etc/passwd` `~/.ssh/id_rsa` `../../etc/x`\n";
    const r = adoptMarkdown(md, "CLAUDE.md", { kindOf: () => "file" });
    expect(r.adoptedRefs).toEqual([]);
  });

  it("ignores a path inside a fenced block — it is example code, not a claim", () => {
    // The path inside the fence is BACKTICKED — a markdown example. Without that
    // the matcher never reaches it and the fence guard is not exercised at all
    // (measured: a mutation removing the guard stayed green on the earlier fixture).
    const md =
      "## X\n\n````md\nSee `docs/guide.md` in the guide\n````\n\nAnd `docs/guide.md` in prose.\n";
    const r = adoptMarkdown(md, "CLAUDE.md", { kindOf });
    // Exactly one: the prose mention, never the fenced one.
    expect(r.adoptedRefs).toEqual(["docs/guide.md"]);
  });

  it("without a kindOf probe the behaviour is unchanged (extract nothing)", () => {
    const r = adoptMarkdown("## X\n\nRead `docs/guide.md`.\n", "CLAUDE.md");
    expect(r.source).not.toMatch(/\$\{file\(/);
    expect(r.source).toMatch(/import \{ instructionFile \}/);
  });
});

/* ── an adopted spec COMPILES (#1160) ───────────────────────────────────────── */
/*
 * Adoption used to write `${file("…")}` into a plain template literal, which
 * stringifies the ref to "[object Object]"; compile refused the output and
 * `init`'s own next step failed on any file that backticked a real path. No
 * test had ever compiled an adopted spec, so these run the real CLI on one.
 */
describe("renderSection picks the template form from the parts", () => {
  it("tags any section holding a ref with prose, and leaves pure text plain", () => {
    const withRef = renderSection([
      { kind: "text", text: "See " },
      { kind: "dir", path: "health/" },
    ]);
    expect(withRef.source.startsWith("prose`")).toBe(true);
    expect([...withRef.helpers]).toEqual(["dir"]);
    const plain = renderSection([{ kind: "text", text: "See `x/y`" }]);
    expect(plain.source.startsWith("`")).toBe(true);
    expect(plain.helpers.size).toBe(0);
  });

  it("emits dir() for a directory and imports only the helpers it used", () => {
    const kindOf = (p: string): PathKind =>
      p === "health/" ? "dir" : "missing";
    const { source, adoptedRefs } = adoptMarkdown(
      "## X\n\nNotes live in `health/`.\n",
      "CLAUDE.md",
      { kindOf },
    );
    expect(source).toContain('${dir("health/")}');
    expect(source).toContain(
      'import { instructionFile, prose, dir } from "vigiles/spec";',
    );
    expect(adoptedRefs).toEqual(["health/"]);
  });

  it("splits a section into text and ref parts, fences left as text", () => {
    const kindOf = (p: string): PathKind =>
      p === "src/a.ts" ? "file" : "missing";
    expect(
      sectionParts("Use `src/a.ts`.\n```\n`src/a.ts`\n```", kindOf),
    ).toEqual([
      { kind: "text", text: "Use " },
      { kind: "file", path: "src/a.ts" },
      { kind: "text", text: ".\n```\n`src/a.ts`\n```" },
    ]);
  });
});

const CLI = resolve(REPO_ROOT, "dist", "cli.js");
const BT = "`";
// Every escape hazard a template literal has, in prose and in a fence.
const MD = [
  "# CLAUDE.md",
  "",
  `Intro pointing at ${BT}src/a.ts${BT}.`,
  "",
  "## Paths",
  "",
  `- Entry: ${BT}src/a.ts${BT}, notes in ${BT}health/${BT}.`,
  `- Missing: ${BT}src/gone.ts${BT} stays prose.`,
  `- Windows: ${BT}C:\\Users\\x${BT} and C:\\Users\\y`,
  `- Escapes: \\u00zz \\x1 \${HOME} \\${BT} and ${BT}\\x1${BT}`,
  "- Trailing backslash \\",
  "",
  "## Example",
  "",
  "```md",
  `See ${BT}src/a.ts${BT} and \${X}`,
  "```",
  "Ends with a backslash\\",
  "",
].join("\n");

const kindOf =
  (dir: string) =>
  (p: string): PathKind => {
    const st = statSync(join(dir, p), { throwIfNoEntry: false });
    if (st === undefined) return "missing";
    return st.isDirectory() ? "dir" : "file";
  };

const dirs: string[] = [];
afterAll(() => {
  dirs.forEach(cleanupTmpDir);
});

/** A project with vigiles linked, one file and one directory the MD names. */
function project(): string {
  const dir = makeTmpDir("adopt-compile");
  dirs.push(dir);
  writeFileSync(join(dir, "package.json"), '{ "name": "fixture" }\n');
  mkdirSync(join(dir, "node_modules"));
  symlinkSync(REPO_ROOT, join(dir, "node_modules", "vigiles"), "dir");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "a.ts"), "export {};\n");
  mkdirSync(join(dir, "health"));
  writeFileSync(join(dir, "health", "n.md"), "n\n");
  return dir;
}

/** Write `source` as the spec, compile it, and return the exit + output. */
function compile(dir: string, source: string) {
  writeFileSync(join(dir, "CLAUDE.md.spec.ts"), source);
  const r = spawnSync(process.execPath, [CLI, "compile", "CLAUDE.md.spec.ts"], {
    cwd: dir,
    encoding: "utf-8",
    env: humanCliEnv(process.env),
  });
  return {
    status: r.status,
    out: r.stdout + r.stderr,
    md: () => readFileSync(join(dir, "CLAUDE.md"), "utf-8"),
  };
}

describe("an adopted spec compiles through the real CLI", () => {
  it("compiles to the same bytes, header hash included, as the ref-free adoption", () => {
    const dir = project();
    const adopted = adoptMarkdown(MD, "CLAUDE.md", { kindOf: kindOf(dir) });
    // The adoption really holds refs of both kinds; otherwise the oracle is idle.
    expect(adopted.adoptedRefs).toEqual(["src/a.ts", "src/a.ts", "health/"]);
    const tagged = compile(dir, adopted.source);
    expect(tagged.status, tagged.out).toBe(0);
    const taggedMd = tagged.md();
    const plain = compile(dir, adoptMarkdown(MD, "CLAUDE.md").source);
    expect(plain.status, plain.out).toBe(0);
    // Guards: a ref in a section never changes what the section compiles to.
    expect(taggedMd).toBe(plain.md());
    expect(taggedMd).not.toContain("[object Object]");
  });

  it("refuses a hand-written ref in an untagged template and names the prose cure", () => {
    // What `init` wrote before #1160; specs adopted then still exist.
    const dir = project();
    const r = compile(
      dir,
      'import { instructionFile, file } from "vigiles/spec";\n' +
        "export default instructionFile({\n" +
        '  sections: { A: `See ${file("src/a.ts")}.` },\n' +
        "  rules: {},\n" +
        "});\n",
    );
    expect(r.status, r.out).toBe(2);
    expect(r.out).toContain("[object Object]");
    expect(r.out).toContain("prose`");
  });
});

describe("an adopted ref stays live after adoption", () => {
  it("goes red when a referenced file is deleted", () => {
    const dir = project();
    const { source } = adoptMarkdown(MD, "CLAUDE.md", { kindOf: kindOf(dir) });
    rmSync(join(dir, "src", "a.ts"));
    const r = compile(dir, source);
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain("[stale-file]");
  });

  it("goes red when a referenced directory is replaced by a file", () => {
    const dir = project();
    const { source } = adoptMarkdown(MD, "CLAUDE.md", { kindOf: kindOf(dir) });
    rmSync(join(dir, "health"), { recursive: true });
    writeFileSync(join(dir, "health"), "now a file\n");
    const r = compile(dir, source);
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain("[stale-ref]");
  });
});
