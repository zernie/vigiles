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
    expect(proseRefs(src)).toEqual([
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
