import { describe, it, expect } from "vitest";
import { resolve } from "node:path";
import { analyzerOptions, judge } from "./check-pr-title.ts";

const options = analyzerOptions(resolve(import.meta.dirname, ".."));

describe("check-pr-title judge", () => {
  // Guards: the gate reads a header the way the release does, so a breaking
  // marker the gate accepts is one the release turns into a major.
  it("accepts feat! and reports the major it ships", async () => {
    expect(await judge("feat!: drop a public name", options)).toEqual({
      kind: "ok",
      release: "major",
    });
  });

  it("accepts a scoped fix as a patch and a docs title as no release", async () => {
    expect(await judge("fix(audit): count once", options)).toEqual({
      kind: "ok",
      release: "patch",
    });
    expect(await judge("docs: reword", options)).toEqual({
      kind: "ok",
      release: null,
    });
  });

  // Guards: a prose title (the default from a non-CLI flow) is refused, not passed.
  it("refuses a title with no type", async () => {
    const v = await judge("Make the guide compile", options);
    expect(v.kind).toBe("refused");
  });

  it("refuses a type the repo does not accept", async () => {
    const v = await judge("feature: add a thing", options);
    expect(v.kind).toBe("refused");
  });
});
