/**
 * `hookDirEntry` — the one answer to "is this reference directly in
 * `.vigiles/hooks/`?". `compile`'s refusal, the stamp repair line, the stale
 * stamp scan and the browser scan all read it; their own behaviour is asserted
 * beside each of them.
 */
import { describe, test, expect } from "vitest";

import { hookDirEntry, hookRef, HOOKS_DIR } from "./hook-paths.js";

describe("hookDirEntry", () => {
  test("a file directly in the directory is an entry, by its name", () => {
    // Guards: the plain case every reader depends on.
    expect(hookDirEntry(hookRef("a.hook.mjs"))).toBe("a.hook.mjs");
    // Guards: the stamp sidecar sits in the same directory and is an entry too.
    expect(hookDirEntry(hookRef("a.hook.mjs.json"))).toBe("a.hook.mjs.json");
  });

  test("either separator and a leading ./ name the same entry", () => {
    // Guards: a Windows spelling and a `./` spelling must not read as "outside".
    expect(hookDirEntry(`./${HOOKS_DIR}/a.hook.mjs`)).toBe("a.hook.mjs");
    expect(hookDirEntry(".vigiles\\hooks\\a.hook.mjs")).toBe("a.hook.mjs");
  });

  test.each([
    ["a subdirectory", `${HOOKS_DIR}/sub/a.hook.mjs`],
    ["another project's directory", `packages/p/${HOOKS_DIR}/a.hook.mjs`],
    ["a harness directory", "tools/hooks/a.hook.mjs"],
    ["a repo-root file", "a.hook.mjs"],
    ["the directory itself", `${HOOKS_DIR}/`],
    ["a parent step", `${HOOKS_DIR}/..`],
    ["a step out and back", `${HOOKS_DIR}/../hooks/a.hook.mjs`],
    [
      "a name that only starts like the directory",
      `${HOOKS_DIR}-old/a.hook.mjs`,
    ],
  ])("%s is not an entry", (_what, ref) => {
    // Guards: each shape a lenient copy of this check once accepted.
    expect(hookDirEntry(ref)).toBeUndefined();
  });
});
