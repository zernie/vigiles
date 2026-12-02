// Which skills come from an installed package (#752): a wrong "installed" is a
// silent Safety green, so every own-code shape must stay own.
import { describe, it, expect } from "vitest";

import type { FileView, ReadOutcome } from "./file-view.js";
import { installedPackageOf } from "./installed-package.js";

const ROOT = "/repo";
const LINK = `${ROOT}/skills-home/x`;

/** A case: where the linked skill really lives, and the files around it. */
interface Case {
  readonly real: string;
  readonly files: Readonly<Record<string, string>>;
}

/** The answer for a case, read through a view built from its two maps. */
function packageFor({ real, files }: Case): string | undefined {
  const view: Pick<FileView, "read" | "realpath"> = {
    realpath: (p) => (p === LINK ? real : p),
    read: (p): ReadOutcome =>
      p in files
        ? { kind: "text", text: files[p] ?? "" }
        : { kind: "missing" },
  };
  return installedPackageOf(view, ROOT, LINK);
}

const pkg = (dir: string, name: string): Record<string, string> => ({
  [`${dir}/package.json`]: JSON.stringify({ name }),
});

describe("installedPackageOf: installed", () => {
  const store = `${ROOT}/node_modules/.pnpm/vigiles@1.0.0/node_modules/vigiles`;
  it.each([
    ["an npm install", `${ROOT}/node_modules/vigiles`, "vigiles"],
    ["a scoped package", `${ROOT}/node_modules/@acme/kit`, "@acme/kit"],
    ["a pnpm store path", store, "vigiles"],
  ])("names the package for %s", (_w, dir, name) => {
    expect(packageFor({ real: `${dir}/skills/x`, files: pkg(dir, name) })).toBe(
      name,
    );
  });
});

describe("installedPackageOf: the repo's own", () => {
  it.each([
    // Guards: the review's P0 — a workspace link resolves into the repo's own tree.
    ["an own workspace package", `${ROOT}/packages/ops`],
    // Guards: the review's P0 — a committed folder that only spells node_modules.
    ["a committed tools/node_modules folder", `${ROOT}/tools/node_modules/t`],
    // Guards: a hoisted workspace root lies outside the scanned root.
    ["an install outside the root", "/elsewhere/node_modules/vigiles"],
  ])("keeps %s as the repo's own", (_w, dir) => {
    const files = pkg(dir, "some-name");
    expect(packageFor({ real: `${dir}/skills/x`, files })).toBeUndefined();
  });

  it("keeps node_modules with no package.json as the repo's own", () => {
    // Guards: nothing says it was installed, so it stays graded.
    const real = `${ROOT}/node_modules/x`;
    expect(packageFor({ real, files: {} })).toBeUndefined();
  });
});
