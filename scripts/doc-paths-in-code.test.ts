/**
 * The root half of the doc-pointer check (`doc-paths-in-code.ts`): src, skills
 * and typedoc.json. site/src is checked by the site suite
 * (`site/scripts/check-doc-paths.ts`), never from here — see the module header.
 */
import { describe, expect, test } from "vitest";
import { resolve } from "node:path";
import {
  anchorsOf,
  checkDocPaths,
  deadRefs,
  docRefsIn,
  EXAMPLE_PATHS,
  isSource,
  walk,
} from "./doc-paths-in-code.ts";

const ROOT = resolve(__dirname, "..");

/** The files whose doc pointers this test owns. */
function scannedFiles(): string[] {
  return [
    ...walk(ROOT, "src", isSource),
    ...walk(ROOT, "skills", (rel) => rel.endsWith(".md")),
    "typedoc.json",
  ];
}

describe("doc paths named in code", () => {
  test("every docs/<path>.md[#anchor] in src, skills and typedoc.json resolves", () => {
    const verdict = checkDocPaths(ROOT, scannedFiles(), EXAMPLE_PATHS);
    expect(verdict.refs).toBeGreaterThan(0);
    expect(verdict.pointers).toBeGreaterThan(0);
    expect(verdict.dead).toEqual([]);
  });

  test("the example list names no page that exists", () => {
    // A listed path that became a real page would silently exempt real pointers.
    expect(checkDocPaths(ROOT, [], EXAMPLE_PATHS).liveExamples).toEqual([]);
  });

  // Guards: the check is not inert. A dead path and a dead anchor are each caught,
  // and a live path with a live anchor is not.
  test("fires on a dead path and a dead anchor, stays silent on a live one", () => {
    const live = docRefsIn(
      "see docs/cli.md#exit-codes and docs/cli.md",
      "fixture.ts",
    );
    expect(deadRefs(live, ROOT)).toEqual([]);

    const dead = docRefsIn(
      "see docs/no-such-page.md and docs/cli.md#no-such-heading-anywhere",
      "fixture.ts",
    );
    expect(deadRefs(dead, ROOT)).toEqual([
      "fixture.ts: docs/no-such-page.md does not exist",
      "fixture.ts: docs/cli.md has no heading for #no-such-heading-anywhere",
    ]);
  });

  // Guards: an example path that is a real page is reported, so the exemption
  // list cannot hide a live pointer.
  test("reports an example path that names a real page", () => {
    expect(
      checkDocPaths(ROOT, [], new Set(["docs/cli.md", "docs/no-such.md"]))
        .liveExamples,
    ).toEqual(["docs/cli.md"]);
  });

  test("placeholders and globs are not references", () => {
    expect(
      docRefsIn("docs/rules/<id>.md docs/**/*.md docs/${x}.md", "f"),
    ).toEqual([]);
  });

  test("repeated headings get GitHub's numeric suffixes", () => {
    expect([...anchorsOf("# A\n\n## Same\n\n## Same\n")]).toEqual([
      "a",
      "same",
      "same-1",
    ]);
  });
});
