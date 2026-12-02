/**
 * The plugin's shell hooks run vigiles only where the project already has it
 * (#751; the guard is `hooks/lib/vigiles-local.sh`). The plugin is installed per
 * machine, so these hooks fire in every repository; a bare `npx vigiles` there
 * downloads the package. Each test puts a recording `npx` first on PATH, so the
 * assertion is what the hook ASKED npx to do, offline.
 */
import { describe, it, expect } from "vitest";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { join, resolve } from "node:path";

import { runHook } from "../../run-hook.js";
import { makeTmpDir, cleanupTmpDir } from "../../core/test-utils.js";

const HOOKS = resolve(process.cwd(), "hooks");
const BOM = "﻿";

/** A hook script and the event that makes it reach its npx call. */
interface Hook {
  readonly script: string;
  readonly event: Parameters<typeof runHook>[1];
}

const edit = (file: string): Hook["event"] => ({
  hook_event_name: "PostToolUse",
  tool_name: "Edit",
  tool_input: { file_path: file },
});

const ALL: readonly (readonly [string, Hook])[] = [
  ["refs-nudge", { script: "refs-nudge.sh", event: edit("CLAUDE.md") }],
  ["eval-lock-nudge", { script: "eval-lock-nudge.sh", event: edit("x.md") }],
  [
    "post-edit (types)",
    { script: "post-edit.sh", event: edit("package.json") },
  ],
  ["post-edit (compile)", { script: "post-edit.sh", event: edit("a.spec.ts") }],
  [
    "session-start",
    {
      script: "session-start.sh",
      event: { hook_event_name: "SessionStart", source: "startup" },
    },
  ],
];

/** What one run saw: the npx argv lines, stderr, exit code, files after. */
interface Seen {
  readonly npx: readonly string[];
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly files: readonly string[];
}

/** Run `hook` with cwd `cwd` inside `root`, recording every npx call. */
function run(root: string, cwd: string, hook: Hook): Seen {
  const bin = join(root, ".fake-bin");
  const log = join(root, ".npx.log");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "npx"), `#!/usr/bin/env bash\necho "$*" >> ${log}\n`);
  chmodSync(join(bin, "npx"), 0o755);
  const r = runHook(join(HOOKS, hook.script), hook.event, {
    cwd,
    timeoutMs: 30000,
    env: { PATH: `${bin}:${process.env["PATH"] ?? ""}` },
  });
  const npx = existsSync(log)
    ? readFileSync(log, "utf8").trim().split("\n")
    : [];
  const files = readdirSync(cwd).filter((f) => !f.startsWith("."));
  return { npx, stderr: r.stderr, exitCode: r.exitCode, files };
}

/** A repo at a fresh tmp dir holding `files` (path → text). */
function repo(files: Readonly<Record<string, string>>): string {
  const root = makeTmpDir("plugin-hooks-local");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
    // A package bin is executable, as npm links it.
    if (path.includes(".bin/")) chmodSync(join(root, path), 0o755);
  }
  return root;
}

/** Run `hook` in a repo of `files`, from `sub` below its root, then clean up. */
function seen(
  files: Readonly<Record<string, string>>,
  hook: Hook,
  sub = ".",
): Seen {
  const root = repo(files);
  try {
    return run(root, join(root, sub), hook);
  } finally {
    cleanupTmpDir(root);
  }
}

const pkg = (body: object): string => JSON.stringify({ name: "app", ...body });
const BIN = "node_modules/.bin/vigiles";
const REFS = ALL[0][1];

describe("a repository without vigiles", () => {
  it.each(ALL)("%s never calls npx and writes nothing", (_n, hook) => {
    const s = seen({ "package.json": pkg({}), "a.spec.ts": "" }, hook);
    // Guards: #751 — the first edit in any Node repo downloaded vigiles.
    expect(s.npx).toEqual([]);
    expect(s.exitCode).toBe(0);
    expect(s.files).toEqual(["a.spec.ts", "package.json"]);
  });
});

describe("a repository that has vigiles", () => {
  it.each(ALL)("%s calls npx with --no-install", (_n, hook) => {
    const s = seen(
      { "package.json": pkg({}), [BIN]: "", "a.spec.ts": "" },
      hook,
    );
    // Guards: a hook never asks npx to download, even where vigiles is present.
    expect(s.npx.length).toBeGreaterThan(0);
    expect(s.npx.every((a) => a.startsWith("--no-install vigiles "))).toBe(
      true,
    );
  });

  it.each([
    // Guards: the review's P0 — a workspace package whose root holds the bin.
    ["a workspace package below the root", "packages/a"],
    // Guards: the root of a workspace that declares vigiles in one package.
    ["the workspace root", "."],
  ])("runs in %s", (_w, sub) => {
    const files = {
      "package.json": pkg({ workspaces: ["packages/*"] }),
      "packages/a/package.json": pkg({ devDependencies: { vigiles: "*" } }),
      [BIN]: "",
    };
    expect(seen(files, REFS, sub).npx).toEqual([
      "--no-install vigiles hook-runtime refs",
    ]);
  });

  it("runs in vigiles's own repository", () => {
    // Guards: the review's P0 — npx resolves the package by its own name.
    const s = seen(
      { "package.json": JSON.stringify({ name: "vigiles" }) },
      REFS,
    );
    expect(s.npx).toEqual(["--no-install vigiles hook-runtime refs"]);
  });
});

describe("vigiles declared but not installed", () => {
  it.each([
    ["devDependencies", pkg({ devDependencies: { vigiles: "*" } })],
    ["peerDependencies", pkg({ peerDependencies: { vigiles: "*" } })],
    // Guards: the review's P1 — a BOM made JSON.parse throw into "not declared".
    ["a BOM-prefixed file", BOM + pkg({ dependencies: { vigiles: "*" } })],
  ])("skips and names npm install, read from %s", (_w, text) => {
    const s = seen({ "package.json": text }, REFS);
    // Guards: "No Silent Skips" — the skip is the user's to fix.
    expect(s.npx).toEqual([]);
    expect(s.exitCode).toBe(0);
    expect(s.stderr).toContain("npm install");
  });
});
