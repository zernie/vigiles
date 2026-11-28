/**
 * `referenceCandidate` — which markdown references are a path into the
 * repository at all. Every shape that is not one has a fixture that stays
 * silent, next to the path-shaped twin that is kept.
 */
import { describe, it, expect } from "vitest";

import { isUnderOutputDir, referenceCandidate } from "./reference-shape.js";

const code = (v: string, line = `see \`${v}\``) =>
  referenceCandidate(v, "code", { line });
const link = (v: string, line = `see [x](${v})`) =>
  referenceCandidate(v, "link", { line });

describe("referenceCandidate — kept", () => {
  it("a code span with a directory and a known extension, gated", () => {
    // Guards: the whole value, not only that something came back.
    expect(code("docs/setup.md")).toEqual({
      token: "docs/setup.md",
      path: "docs/setup.md",
      via: "code",
      gated: true,
    });
  });

  it("a code span ending in a slash is a directory reference, gated", () => {
    expect(code("src/core/")).toEqual({
      token: "src/core/",
      path: "src/core/",
      via: "code",
      gated: true,
    });
  });

  it("a relative link of any shape, ungated", () => {
    expect(link("guide")).toEqual({
      token: "guide",
      path: "guide",
      via: "link",
      gated: false,
    });
  });

  it("strips a leading ./, an anchor, a link query and a :line suffix", () => {
    expect(link("./docs/a.md#usage")?.path).toBe("docs/a.md");
    expect(link("docs/a.md?plain=1")?.path).toBe("docs/a.md");
    expect(code("src/a.ts:12")?.path).toBe("src/a.ts");
    expect(code("src/a.ts:12:3")?.path).toBe("src/a.ts");
    expect(code("docs/a.md#heading")?.path).toBe("docs/a.md");
  });

  it("a link destination may hold a plain space; a code span with one is a command", () => {
    // Guards: `[x](<docs/my file.md>)` arrives decoded and is still a path.
    expect(link("docs/my file.md", "see [x](<docs/my file.md>)")).toEqual({
      token: "docs/my file.md",
      path: "docs/my file.md",
      via: "link",
      gated: false,
    });
    expect(code("docs/my file.md")).toBeNull();
    expect(link("docs/my\tfile.md")).toBeNull();
  });

  it("a file named in another script is a path", () => {
    expect(code("заметки/план.md")?.path).toBe("заметки/план.md");
  });

  it("trims the span", () => {
    expect(code(" docs/a.md ")?.token).toBe("docs/a.md");
  });
});

describe("referenceCandidate — silent", () => {
  it.each([
    ["a URL", "https://example.com/a.md"],
    ["mailto", "mailto:someone@example.com"],
    ["a node builtin", "node:fs/promises"],
    ["an npm specifier", "npm:left-pad/index.js"],
    ["a bare anchor", "#install"],
    ["an absolute path", "/etc/hosts.conf"],
    ["a home path", "~/notes/a.md"],
    ["a variable", "$HOME/a.md"],
    ["a braced variable", "${ROOT}/a.md"],
    ["a Windows variable", "%APPDATA%/a.json"],
    ["a glob", "src/**/*.ts"],
    ["a brace glob", "src/{a,b}.ts"],
    ["a placeholder", "docs/<name>.md"],
    ["path/to", "path/to/file.md"],
    ["a date placeholder", "logs/YYYY-MM-DD.md"],
    ["a number placeholder", "docs/NNN-title.md"],
    ["an xxx placeholder", "notes/xxx.md"],
    ["a title-case Xxx slot", "src/hooks/useXxxConfig.ts"],
    ["an ellipsis", "docs/.../a.md"],
    ["a foo segment", "foo/bar.md"],
    ["a baz file", "src/baz.ts"],
    ["a scoped package", "@scope/pkg/index.js"],
    ["a dist path", "dist/cli.js"],
    ["a build path", "build/out.js"],
    ["coverage", "coverage/lcov.info.json"],
    ["node_modules", "node_modules/x/package.json"],
    [".next", ".next/server/app.js"],
    [".vigiles", ".vigiles/runs.jsonl"],
    ["target", "target/debug/main.rs"],
    ["a local-only settings file", ".config/settings.local.json"],
    ["a local-only env file", "app/.env.local"],
    ["a call", "src/a.ts(x)"],
    ["an empty span", ""],
    ["a dot", "."],
    ["a parent", ".."],
  ])("%s: %s", (_name, value) => {
    expect(code(value)).toBeNull();
    expect(link(value)).toBeNull();
  });
});

describe("referenceCandidate — silent code spans (a link of the same shape is kept)", () => {
  it.each([
    ["a slash-less file name — a kind of file, not a pointer", "biome.json"],
    ["a suffix", ".spec.ts"],
    ["a git branch", "origin/main"],
    ["a feature branch", "feat/new-rule"],
    ["a MIME type", "application/json"],
    ["an owner/repo", "octo/widgets"],
    ["and/or", "and/or"],
    ["an RPC method", "tools/list"],
    ["dotted code", "process.env.X"],
    ["a method call", "foo.bar()"],
    ["a slash-less directory", "src/"],
    ["a path symbol reference (refs.ts owns it)", "src/a.ts#parse"],
    ["an HTTP route", "GET /health"],
    ["a command", "npm run build.sh"],
    ["a route", "/health"],
    ["an extension outside the list", "logs/run.log"],
    ["a single-character glob (in a link, `?` starts a query)", "src/a?.ts"],
  ])("code span — %s: %s", (_name, value) => {
    expect(code(value)).toBeNull();
  });
});

describe("referenceCandidate — the produced-file cue", () => {
  it.each([
    ["docs/api.md", "the generated `docs/api.md` lists every export"],
    ["out2/report.json", "the build writes `out2/report.json`"],
    ["notes/today.md", "a `notes/today.md` is created on first run"],
    ["cache2/state.json", "`cache2/state.json` is gitignored"],
  ])("a line saying the file is produced: %s", (value, line) => {
    expect(code(value, line)).toBeNull();
    // Guards: the cue decides, not the path — the same path on a plain line is kept.
    expect(code(value, `see \`${value}\``)).not.toBeNull();
  });
});

describe("isUnderOutputDir", () => {
  it("is true through any output segment, or for a local-only name", () => {
    expect(isUnderOutputDir("pkg/dist/a.js")).toBe(true);
    expect(isUnderOutputDir("CLAUDE.local.md")).toBe(true);
    expect(isUnderOutputDir("docs/distribution.md")).toBe(false);
    expect(isUnderOutputDir("docs/localization.md")).toBe(false);
  });
});

describe("referenceCandidate — slots, placeholder links and prose cues", () => {
  it("a template's slot segment is no path", () => {
    // Guards: each spelling of a slot the SLOT_SEGMENT pattern names.
    expect(
      [
        "packages/ui/src/elements/ComponentName/",
        "docs/versions/MAJOR.MINOR.mdx",
        "site/docs/plugins/myplugin.md",
        "skills/my-skill/SKILL.md",
      ].map((v) => code(v)),
    ).toEqual([null, null, null, null]);
    // Guards: a word that merely ends in "name" is no slot.
    expect(code("src/rename/hostname.ts")?.path).toBe("src/rename/hostname.ts");
  });

  it("the clean twin: capitals that are no version word stay a path", () => {
    // Guards: a real upper-case file name is not taken for a slot.
    expect(code("references/WORKSPACES.md")?.path).toBe(
      "references/WORKSPACES.md",
    );
    expect(code("src/mysql/conn.ts")?.path).toBe("src/mysql/conn.ts");
  });

  it("a placeholder link destination is no path; a real one-word link is", () => {
    // Guards: both halves of PLACEHOLDER_LINKS.
    expect(link("link")).toBeNull();
    expect(link("CHANGELOG")?.path).toBe("CHANGELOG");
  });

  it("a fetched or materialized file on the line is produced", () => {
    // Guards: the produced words added for files a build or a script brings in.
    expect(
      code("apps/kb/content/", "fetched into `apps/kb/content/`"),
    ).toBeNull();
    expect(code("apps/kb/content/", "lives in `apps/kb/content/`")?.path).toBe(
      "apps/kb/content/",
    );
  });

  it("a prose cue drops the candidate; without one it is kept", () => {
    const cue = { block: ["examples"], before: ["examples"], lead: [] };
    const none = { block: ["see"], before: ["see"], lead: [] };
    // Guards: referenceCandidate reads the prose it is handed.
    expect(
      referenceCandidate("references/finance.md", "code", {
        line: "",
        prose: cue,
      }),
    ).toBeNull();
    expect(
      referenceCandidate("references/finance.md", "code", {
        line: "",
        prose: none,
      })?.path,
    ).toBe("references/finance.md");
  });
});
