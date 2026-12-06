/**
 * `vigiles audit` is a deterministic READ: it executes nothing, so it must not
 * load the sandbox runtime either. The sandbox runtime is a regular dependency
 * (every confined run needs it), which makes it one convenient top-level import
 * away from riding along into every `audit`. This pins the module graph of a
 * real `audit` run, the same way `src/hook-runtime-graph.test.ts` pins the hook
 * runtime's: a loader hook records every module the spawned CLI resolves.
 *
 * Both directions are asserted, so the "absent" check cannot pass because the
 * probe saw nothing: the audit module itself must be in the graph.
 */
import { afterAll, beforeAll, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { cleanupTmpDir, makeTmpDir } from "./core/test-utils.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const CLI = resolve(REPO_ROOT, "dist", "cli.js");

const HOOKS = `import { appendFileSync } from "node:fs";
export async function resolve(specifier, context, next) {
  const resolved = await next(specifier, context);
  appendFileSync(process.env.VIGILES_GRAPH_OUT, resolved.url + "\\n");
  return resolved;
}
`;

const PROBE = (
  hooks: string,
): string => `import { appendFileSync } from "node:fs";
import { createRequire, register } from "node:module";
register(${JSON.stringify(hooks)});
const cache = createRequire(import.meta.url).cache;
process.on("exit", () => {
  try {
    appendFileSync(process.env.VIGILES_GRAPH_OUT, Object.keys(cache).join("\\n") + "\\n");
  } catch {}
});
`;

let dir: string;
let probe: string;
let project: string;

beforeAll(() => {
  dir = makeTmpDir();
  const hooks = join(dir, "hooks.mjs");
  writeFileSync(hooks, HOOKS);
  probe = join(dir, "probe.mjs");
  writeFileSync(probe, PROBE(pathToFileURL(hooks).href));
  // An empty project: audit reads it and finds little, which is enough to
  // load the audit code path.
  project = join(dir, "project");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "README.md"), "# Project\n");
});

afterAll(() => {
  cleanupTmpDir(dir);
});

/** The module files a real `audit --json` run loaded. */
function auditGraph(): string[] {
  const out = join(dir, "graph.txt");
  const res = spawnSync(
    process.execPath,
    ["--import", pathToFileURL(probe).href, CLI, "audit", "--json"],
    {
      cwd: project,
      encoding: "utf-8",
      env: { ...process.env, VIGILES_GRAPH_OUT: out, CI: "1" },
    },
  );
  expect(res.error, "the audit run could not start").toBeUndefined();
  return [
    ...new Set(
      readFileSync(out, "utf-8")
        .split("\n")
        .filter((m) => m !== "" && !m.startsWith("node:"))
        .map((m) => (m.startsWith("file:") ? fileURLToPath(m) : m)),
    ),
  ];
}

test("a plain audit loads the audit code and never the sandbox runtime", () => {
  const graph = auditGraph();
  // Guards: the probe really observed an audit, so "absent" below means absent.
  expect(graph.some((m) => m.includes("audit-score.js"))).toBe(true);
  // Guards: audit is a read; the sandbox runtime is never loaded by it.
  expect(
    graph.filter((m) => m.includes("sandbox-runtime")),
    "a plain audit loaded @anthropic-ai/sandbox-runtime. Audit executes " +
      "nothing; keep the sandbox behind the run that needs it.",
  ).toEqual([]);
});
