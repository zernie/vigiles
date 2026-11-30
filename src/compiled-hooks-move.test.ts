/**
 * The move in `docs/compiled-hooks.md#move-a-hook-into-vigileshooks`, run step
 * by step on a repo laid out the way compile left it before hook sources had
 * one home: the source outside `.vigiles/hooks/`, its stamp sidecar by name
 * inside, the settings line naming the outside path.
 *
 * The proof is a relint (`a-fix-is-proven-by-relinting`): after the move the
 * repo lints exactly like one whose hook was compiled in place from the start,
 * AND its settings are the same. Both are needed: lint does not read a line
 * naming a path outside `.vigiles/hooks/` as vigiles's (it is hand-written to
 * it), so a forgotten step 3 leaves the lint identical and only the settings
 * comparison sees the dead line. Claude Code only: deleting the old entry here
 * is a JSON edit, and the Codex refusal itself is covered in `src/hook.test.ts`.
 */
import { test, expect } from "vitest";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";

import { z } from "zod";

import { makeTmpDir, cleanupTmpDir } from "./core/test-utils.js";
import { defaultAdapter } from "./adapter-registry.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const CLI = resolve(REPO_ROOT, "dist", "cli.js");
const INSIDE = ".vigiles/hooks/guard.hook.mjs";
const OUTSIDE = "tools/hooks/guard.hook.mjs";
/** Compile's default harness, which a bare `compile` wires. */
const SETTINGS = defaultAdapter.layout.settingsPath;

const GATE = `import { experimental_defineHook, deny, allow } from "vigiles/hook";
export default experimental_defineHook({
  on: "PreToolUse",
  decide: (e) =>
    e.command.runs("git push", { force: true }) ? deny("no force-push") : allow(),
});`;

const cli = (dir: string, ...args: string[]) =>
  spawnSync("node", [CLI, ...args], { cwd: dir, encoding: "utf-8" });

/** A repo with vigiles linked and the gate compiled in place. */
function compiledRepo(): string {
  const dir = makeTmpDir();
  mkdirSync(resolve(dir, "node_modules"), { recursive: true });
  symlinkSync(REPO_ROOT, resolve(dir, "node_modules", "vigiles"));
  mkdirSync(resolve(dir, dirname(INSIDE)), { recursive: true });
  writeFileSync(resolve(dir, INSIDE), GATE);
  expect(cli(dir, "compile").status).toBe(0);
  return dir;
}

/** Rewrite a compiled repo into the layout an older compile of {@link OUTSIDE} wrote. */
function toOldLayout(dir: string): void {
  mkdirSync(resolve(dir, dirname(OUTSIDE)), { recursive: true });
  renameSync(resolve(dir, INSIDE), resolve(dir, OUTSIDE));
  const swap = (file: string) => {
    const text = readFileSync(resolve(dir, file), "utf-8");
    writeFileSync(resolve(dir, file), text.replaceAll(INSIDE, OUTSIDE));
  };
  swap(SETTINGS);
  swap(`${INSIDE}.json`);
}

/** The part of a settings file this test edits; everything else passes through. */
const Settings = z
  .object({
    hooks: z.record(
      z.string(),
      z.array(
        z
          .object({ hooks: z.array(z.object({ command: z.string() }).loose()) })
          .loose(),
      ),
    ),
  })
  .loose();

/** Step 3 of the doc: delete the entry that names the old path. */
function deleteOldEntry(dir: string): void {
  const path = resolve(dir, SETTINGS);
  const settings = Settings.parse(JSON.parse(readFileSync(path, "utf-8")));
  const hooks = Object.fromEntries(
    Object.entries(settings.hooks).map(([event, groups]) => [
      event,
      groups
        .map((g) => ({
          ...g,
          hooks: g.hooks.filter((h) => !h.command.includes(OUTSIDE)),
        }))
        .filter((g) => g.hooks.length > 0),
    ]),
  );
  writeFileSync(path, `${JSON.stringify({ ...settings, hooks }, null, 2)}\n`);
}

const lintReport = (dir: string): unknown => {
  const r = cli(dir, "lint", "--json");
  return JSON.parse(r.stdout.replaceAll(dir, "<repo>"));
};
const settingsOf = (dir: string): unknown =>
  JSON.parse(readFileSync(resolve(dir, SETTINGS), "utf-8"));

test("the documented move ends where an in-place compile starts: same lint, same settings, one wired line", () => {
  const native = compiledRepo();
  const moved = compiledRepo();
  try {
    toOldLayout(moved);
    // Step 1: copy, never overwrite; step 2: compile the copy.
    copyFileSync(resolve(moved, OUTSIDE), resolve(moved, INSIDE));
    expect(cli(moved, "compile").status).toBe(0);
    // Guards: between steps 2 and 3 BOTH lines are wired, so a gate is never lost mid-move.
    const mid = readFileSync(resolve(moved, SETTINGS), "utf-8");
    expect(mid).toContain(INSIDE);
    expect(mid).toContain(OUTSIDE);
    // Steps 3 and 4: delete the old entry, then the old file.
    deleteOldEntry(moved);
    rmSync(resolve(moved, OUTSIDE));

    // Guards: the relint — nothing the move leaves behind reads differently.
    expect(lintReport(moved)).toEqual(lintReport(native));
    // Guards: one line, naming the new home, and no trace of the old path.
    expect(settingsOf(moved)).toEqual(settingsOf(native));
  } finally {
    cleanupTmpDir(native);
    cleanupTmpDir(moved);
  }
});
