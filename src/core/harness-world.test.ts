/**
 * The world plan of one harness-test run: which paths a project and its
 * extensions may name, where each lands in the run directory, and where the
 * throwaway HOME sits. Pure: no disk is read.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { join } from "node:path";

import { planHarnessWorld, type WorldPlan } from "./harness-world.js";
import type { Project } from "./project.js";
import type { WorkspaceRefusal } from "./workspace.js";

const RUN = "/runs/r1";
const BASE = "/work";

const plan = (
  project: Project,
  extensions: readonly {
    kind: string;
    dir: string;
    includeIgnored?: readonly string[];
  }[] = [],
) => planHarnessWorld({ project, extensions, runDir: RUN }, BASE);

const refusal = (r: ReturnType<typeof plan>): WorkspaceRefusal | undefined =>
  r.kind === "refused" ? r.refusal : undefined;

const planned = (r: ReturnType<typeof plan>): WorldPlan => {
  if (r.kind !== "plan") throw new Error(`refused: ${r.refusal.kind}`);
  return r.plan;
};

test("a path that leaves the copy is refused in every field that names one", () => {
  // Guards: a fixture key, an overlay key or an includeIgnored entry can
  // never write or read outside the run directory.
  const cases: readonly (readonly [Project, string])[] = [
    [{ files: { "../x": "" } }, "files"],
    [{ files: { "/etc/x": "" } }, "files"],
    [{ dir: ".", includeIgnored: ["../x"] }, "includeIgnored"],
    [{ dir: ".", overlay: { "/abs": "" } }, "overlay"],
  ];
  for (const [project, field] of cases) {
    const r = refusal(plan(project));
    assert.equal(r?.kind, "path-outside-copy", field);
    assert.equal(r?.kind === "path-outside-copy" ? r.field : "", field);
  }
  const ext = refusal(
    plan({ files: {} }, [
      { kind: "plugin", dir: "/p", includeIgnored: ["/x"] },
    ]),
  );
  assert.equal(ext?.kind, "path-outside-copy");
});

test("HOME is a sibling of the project copy, never inside it", () => {
  // Guards: the agent's cwd never contains its own HOME, so the copy's
  // digest and the agent's view of the project are free of user-layer files.
  const p = planned(plan({ files: { "a.txt": "x" } }));
  assert.equal(p.layout.projectDir, join(RUN, "project"));
  assert.equal(p.layout.homeDir, join(RUN, "home"));
  assert.ok(!p.layout.homeDir.startsWith(p.layout.projectDir + "/"));
});

test("an extension inside the project dir loads from the project copy", () => {
  // Guards: one snapshot, one digest, and the plugin root is inside the copy,
  // never the real repo.
  const p = planned(
    plan({ dir: ".", includeIgnored: ["dist"] }, [
      { kind: "plugin", dir: "./", includeIgnored: ["node_modules"] },
      { kind: "plugin", dir: "./plugins/a", includeIgnored: ["build"] },
    ]),
  );
  assert.deepEqual(
    p.extensions.map((e) => e.loadDir),
    [join(RUN, "project"), join(RUN, "project", "plugins/a")],
  );
  assert.ok(p.extensions.every((e) => e.placement === "in-project"));
  // An in-project extension's ignored paths are carried by the project copy.
  assert.equal(p.project.kind, "repo");
  if (p.project.kind === "repo")
    assert.deepEqual(
      [...p.project.includeIgnored].sort((a, b) => a.localeCompare(b)),
      ["dist", "node_modules", "plugins/a/build"],
    );
});

test("an extension elsewhere gets its own snapshot under ext/<n>", () => {
  // Guards: each foreign extension is copied apart and numbered in order.
  const p = planned(
    plan({ files: {} }, [
      { kind: "plugin", dir: "/plugins/one" },
      { kind: "plugin", dir: "../two" },
    ]),
  );
  assert.deepEqual(
    p.extensions.map((e) => [e.placement, e.source, e.loadDir]),
    [
      ["own-snapshot", "/plugins/one", join(RUN, "ext", "0")],
      ["own-snapshot", "/two", join(RUN, "ext", "1")],
    ],
  );
});

test("the project dir resolves against the caller's base", () => {
  // Guards: { dir: "." } names the directory the test runs from.
  const p = planned(plan({ dir: "sub" }));
  assert.equal(p.project.kind === "repo" ? p.project.dir : "", "/work/sub");
});
