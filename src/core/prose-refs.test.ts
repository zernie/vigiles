/**
 * `proseRefs` — the references a markdown file's prose makes, decided by the
 * parse: what sits in code, raw HTML, a blockquote, a link's text or a quoted
 * example is not a pointer.
 */
import { describe, it, expect } from "vitest";

import { proseRefs } from "./prose-refs.js";

const values = (src: string): readonly string[] =>
  proseRefs(src).map((r) => r.value);

describe("proseRefs — what it reads", () => {
  it("a link destination, an image source and a code span, each with its line", () => {
    const src = [
      "# Title",
      "See [the guide](docs/guide.md).",
      "![logo](assets/logo.png)",
      "Run `scripts/build.sh` first.",
    ].join("\n");
    // Guards: kind, value and 1-based line are the contract the rule reports from.
    expect(proseRefs(src).map(({ prose: _, ...r }) => r)).toEqual([
      { kind: "link", value: "docs/guide.md", line: 2 },
      { kind: "link", value: "assets/logo.png", line: 3 },
      { kind: "code", value: "scripts/build.sh", line: 4 },
    ]);
  });

  it("decodes a destination the parser percent-encoded", () => {
    expect(values("[a](docs/my%20file.md) [b](<docs/план.md>)")).toEqual([
      "docs/my file.md",
      "docs/план.md",
    ]);
  });

  it("a lone percent sign round-trips", () => {
    expect(values("[a](docs/100%.md)")).toEqual(["docs/100%.md"]);
  });

  it("an escape that does not decode stays as the parser gave it", () => {
    // A truncated UTF-8 sequence: decodeURI throws on it.
    expect(values("[a](docs/%E0%A4%A.md)")).toEqual(["docs/%E0%A4%25A.md"]);
  });

  it("reads list items and table cells", () => {
    expect(values("- `src/a.ts`\n\n| x |\n|---|\n| `src/b.ts` |")).toEqual([
      "src/a.ts",
      "src/b.ts",
    ]);
  });
});

describe("proseRefs — what it leaves out", () => {
  it("a fenced block", () => {
    expect(values("```\n`src/a.ts` [x](b.md)\n```")).toEqual([]);
  });

  it("an indented code block", () => {
    expect(values("para\n\n    [x](src/a.md) `src/b.ts`\n")).toEqual([]);
  });

  it("an HTML block and an HTML comment", () => {
    expect(values("<div>\n[x](a.md)\n</div>")).toEqual([]);
    expect(values("<!--\n`src/a.ts`\n-->")).toEqual([]);
  });

  it("a blockquote", () => {
    expect(values("> see `src/a.ts` and [x](b.md)")).toEqual([]);
  });

  it("a code span that is a link's text — the destination is the reference", () => {
    expect(values("[`src/a.ts`](src/b.ts)")).toEqual(["src/b.ts"]);
  });

  it("a code span inside a double-quoted example, straight or curly", () => {
    expect(values('a rule saying "`scripts/check.sh` fails on Y"')).toEqual([]);
    expect(values("a rule saying “`scripts/check.sh` fails”")).toEqual([]);
    // Guards: the quote closes — a span after it is prose again.
    expect(values('"quoted" then `src/a.ts`')).toEqual(["src/a.ts"]);
  });

  it("an empty destination", () => {
    expect(values("[x]()")).toEqual([]);
  });
});

describe("proseRefs — opt-outs", () => {
  it("an inline vigiles:ignore silences its own line only", () => {
    const src = "`src/a.ts` <!-- vigiles:ignore -->\n`src/b.ts`";
    expect(values(src)).toEqual(["src/b.ts"]);
  });

  it("a vigiles:ignore-file block silences the file", () => {
    expect(values("<!-- vigiles:ignore-file -->\n\n`src/a.ts`")).toEqual([]);
  });

  it("a marker quoted in a code span is code, and silences nothing", () => {
    expect(values("`<!-- vigiles:ignore -->` and `src/a.ts`")).toEqual([
      "<!-- vigiles:ignore -->",
      "src/a.ts",
    ]);
  });

  it("another comment silences nothing", () => {
    expect(values("`src/a.ts` <!-- note -->")).toEqual(["src/a.ts"]);
  });
});

describe("proseRefs — the prose around each reference", () => {
  const prose = (src: string) => proseRefs(src).map((r) => r.prose);

  it("the block's words across a line break, code spans left out, and the words before", () => {
    const src =
      "`a/x.json` and the ledger,\n`b/y.json` (rows), are both deleted.";
    // Guards: the cue unit is the paragraph, so a word on the next line reaches both spans.
    expect(prose(src)).toEqual([
      {
        block: ["and", "the", "ledger", "rows", "are", "both", "deleted"],
        before: [],
        lead: [],
      },
      {
        block: ["and", "the", "ledger", "rows", "are", "both", "deleted"],
        before: ["and", "the", "ledger"],
        lead: [],
      },
    ]);
  });

  it("a list introduced by a paragraph ending in a colon carries its lead-in", () => {
    const src =
      "Example: when building a skill, it shows:\n\n1. Use it\n2. A `scripts/r.py` helps";
    // Guards: the lead-in reaches the list item.
    expect(prose(src)[0]?.lead).toEqual([
      "example",
      "when",
      "building",
      "a",
      "skill",
      "it",
      "shows",
    ]);
  });

  it("a paragraph after a bold lead-in carries it; one without a colon does not", () => {
    // Guards: both halves of the lead-in rule (a colon ends it).
    expect(prose("**Example for X:**\n\nFile: `docs/a.md`")[0]?.lead).toEqual([
      "example",
      "for",
      "x",
    ]);
    expect(prose("Example for X.\n\nFile: `docs/a.md`")[0]?.lead).toEqual([]);
  });

  it("a hard break moves to the next line; a lead-in of code alone carries no words", () => {
    // Guards: the line split follows both kinds of break, and an all-code paragraph leads nothing.
    expect(prose("gone  \n`a/b.md` here")[0]?.before).toEqual(["gone"]);
    expect(prose("`x`\n\nFile: `docs/a.md`")[1]?.lead).toEqual([]);
  });

  it("a table row is its own block", () => {
    const src = "| a | b |\n|---|---|\n| Deleting `x/y.yml` now | z |";
    // Guards: a table cell has no source map, so the row's line stands in for the block.
    expect(prose(src)).toEqual([
      { block: ["deleting", "now", "z"], before: ["deleting"], lead: [] },
    ]);
  });
});
