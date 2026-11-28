/**
 * `proseCue` — each class of prose that says a path is not a pointer to an
 * existing file fires on its words, and its clean twin, the same path in a
 * plain sentence, stays a pointer.
 */
import { describe, it, expect } from "vitest";

import { proseCue, proseWords, type ProseContext } from "./prose-cues.js";

/** A context for a reference at the end of `before`, in a block of `before` + `after`. */
function at(before: string, after = "", lead = ""): ProseContext {
  const b = proseWords(before);
  return {
    block: [...b, ...proseWords(after)],
    before: b,
    lead: proseWords(lead),
  };
}

describe("proseWords", () => {
  it("lowercases, keeps e.g and hyphenated words, drops punctuation", () => {
    // Guards: the tokenizer the word lists are written against.
    expect(proseWords("Examples (e.g., a root-level): don't")).toEqual([
      "examples",
      "e.g",
      "a",
      "root-level",
      "don't",
    ]);
  });
});

describe("proseCue — fires", () => {
  const cases: readonly (readonly [string, ProseContext, string])[] = [
    [
      "example word in the block",
      at("- **Examples**: ", " for financial schemas"),
      "example",
    ],
    ["e.g. in the block", at("In your file (e.g., ", ")"), "example"],
    [
      "an example lead-in over a list",
      at(
        "2. A ",
        " script would help",
        "Example: when building a skill, the analysis shows:",
      ),
      "example",
    ],
    [
      "deleted, anywhere in the block",
      at("", " and the ledger are both deleted"),
      "gone",
    ],
    ["no longer", at("an older ", " directory; it no longer exists"), "gone"],
    ["gone", at("old advice about ", ". It is gone;"), "gone"],
    ["if present", at("", ", if present"), "conditional"],
    [
      "when that file exists",
      at("defaults to the tag in ", " when that file exists"),
      "conditional",
    ],
    ["coming soon", at("being formalized in ", " (coming soon)"), "future"],
    ["never commit", at("Never commit the plan or ", ""), "uncommitted"],
    ["add as the direct verb", at("Then add ", " and/or more"), "to-create"],
    [
      "add over a modifier",
      at("add a root-level ", " with tables"),
      "to-create",
    ],
  ];
  it.each(cases)("%s", (_, ctx, cue) => {
    // Guards: each word list is wired to its own class.
    expect(proseCue(ctx, "code")).toBe(cue);
  });
});

describe("proseCue — stays silent", () => {
  const plain: readonly (readonly [string, ProseContext])[] = [
    ["a plain pointer", at("Read the guide in ", " before you start.")],
    ["add with the file as the container", at("Add a row to ", ".")],
    [
      "add too far before the span",
      at("add the id when it is offered. Read the list from ", ""),
    ],
    [
      "when present without if",
      at("enforces that the field, when present, is set in ", ""),
    ],
    ["a lead-in that is no example", at("1. Run ", "", "Steps:")],
  ];
  it.each(plain)("%s", (_, ctx) => {
    // Guards: the twin of each class — a real pointer keeps its finding.
    expect(proseCue(ctx, "code")).toBeNull();
  });

  it("an example word does not silence a link", () => {
    // Guards: a link is the author's explicit pointer even inside an example.
    expect(proseCue(at("for example the ", " skill"), "link")).toBeNull();
  });

  it("a gone word silences a link too", () => {
    expect(proseCue(at("the old ", " was removed"), "link")).toBe("gone");
  });
});
