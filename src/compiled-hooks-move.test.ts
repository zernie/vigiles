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
 * it), so a forgotten step 4 leaves the lint identical and only the settings
 * comparison sees the dead line. Run on every registered harness, compiled for
 * it with `--harness=`, its settings read and written through its own codec.
 */
import { it, expect } from "vitest";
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

import { makeTmpDir, cleanupTmpDir } from "./core/test-utils.js";
import type { HarnessAdapter } from "./core/adapter.js";
import { sharedSuite } from "./testing/harnesses.test-support.js";
import { experimental_hookState } from "./hook-state-store.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const CLI = resolve(REPO_ROOT, "dist", "cli.js");
const INSIDE = ".vigiles/hooks/guard.hook.mjs";
const OUTSIDE = "tools/hooks/guard.hook.mjs";
/** A once-only fact the hook at OUTSIDE recorded before the move. */
const FACT = "guard.seen";
/**
 * Step 2 of the doc, with this test's old directory. Run through `sh`, so the
 * command a reader pastes is the one that runs, not a Node rewrite of it.
 */
const COPY_STATE =
  "if [ -d .vigiles/state/tools/hooks ]; then mkdir -p .vigiles/state/.vigiles/hooks && cp -Rn -- .vigiles/state/tools/hooks/. .vigiles/state/.vigiles/hooks/; fi";
/** What the hook at `file` reads for {@link FACT}, through the runtime's own reader. */
const seen = (dir: string, file: string): boolean =>
  experimental_hookState(file, { cwd: dir }).read(FACT).recorded;

const GATE = `import { experimental_defineHook, deny, allow } from "vigiles/hook";
export default experimental_defineHook({
  on: "PreToolUse",
  decide: (e) =>
    e.command.runs("git push", { force: true }) ? deny("no force-push") : allow(),
});`;

const cli = (dir: string, ...args: string[]) =>
  spawnSync("node", [CLI, ...args], { cwd: dir, encoding: "utf-8" });
/** `compile` for one harness, wiring its own settings file. */
const compileFor = (dir: string, adapter: HarnessAdapter) =>
  cli(dir, "compile", `--harness=${adapter.name}`);

/** A repo with vigiles linked and the gate compiled in place. */
function compiledRepo(adapter: HarnessAdapter): string {
  const dir = makeTmpDir();
  mkdirSync(resolve(dir, "node_modules"), { recursive: true });
  symlinkSync(REPO_ROOT, resolve(dir, "node_modules", "vigiles"));
  mkdirSync(resolve(dir, dirname(INSIDE)), { recursive: true });
  writeFileSync(resolve(dir, INSIDE), GATE);
  expect(compileFor(dir, adapter).status).toBe(0);
  return dir;
}

/** Rewrite a compiled repo into the layout an older compile of {@link OUTSIDE} wrote. */
function toOldLayout(dir: string, adapter: HarnessAdapter): void {
  mkdirSync(resolve(dir, dirname(OUTSIDE)), { recursive: true });
  renameSync(resolve(dir, INSIDE), resolve(dir, OUTSIDE));
  const swap = (file: string) => {
    const text = readFileSync(resolve(dir, file), "utf-8");
    writeFileSync(resolve(dir, file), text.replaceAll(INSIDE, OUTSIDE));
  };
  swap(adapter.layout.settingsPath);
  swap(`${INSIDE}.json`);
  experimental_hookState(OUTSIDE, { cwd: dir }).seed(FACT);
}

/** One settings value after pruning: kept (maybe smaller) or dropped whole. */
type Pruned =
  | { readonly kind: "keep"; readonly value: unknown }
  | { readonly kind: "drop" };

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const kept = (p: Pruned): unknown[] => (p.kind === "keep" ? [p.value] : []);

/** A record whose `hooks` list held entries and holds none after pruning. */
const emptiedGroup = (
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
): boolean =>
  Array.isArray(before.hooks) &&
  before.hooks.length > 0 &&
  Array.isArray(after.hooks) &&
  after.hooks.length === 0;

/**
 * Drop each entry whose `command` names the old path, and a group whose
 * `hooks` list that emptied. Shape-agnostic on purpose: one harness nests the
 * command in a group's `hooks` list, another puts it on the event's entry.
 */
function prune(value: unknown): Pruned {
  if (Array.isArray(value))
    return { kind: "keep", value: value.map(prune).flatMap(kept) };
  if (!isRecord(value)) return { kind: "keep", value };
  if (typeof value.command === "string" && value.command.includes(OUTSIDE))
    return { kind: "drop" };
  const out = Object.fromEntries(
    Object.entries(value).flatMap(([k, v]) =>
      kept(prune(v)).map((p) => [k, p]),
    ),
  );
  return emptiedGroup(value, out)
    ? { kind: "drop" }
    : { kind: "keep", value: out };
}

/** Step 4 of the doc: delete the entry that names the old path. */
function deleteOldEntry(dir: string, adapter: HarnessAdapter): void {
  const { settingsPath, settings: codec } = adapter.layout;
  const path = resolve(dir, settingsPath);
  const pruned = prune(codec.parse(readFileSync(path, "utf-8")));
  if (pruned.kind !== "keep" || !isRecord(pruned.value))
    throw new Error(`${settingsPath}: pruning dropped the whole file`);
  writeFileSync(path, codec.render({ ...pruned.value }));
}

const lintReport = (dir: string): unknown => {
  const r = cli(dir, "lint", "--json");
  return JSON.parse(r.stdout.replaceAll(dir, "<repo>"));
};
const settingsOf = (dir: string, adapter: HarnessAdapter): unknown =>
  adapter.layout.settings.parse(
    readFileSync(resolve(dir, adapter.layout.settingsPath), "utf-8"),
  );

/** The steps of `docs/compiled-hooks.md#move-a-hook-into-vigileshooks`, in its order. */
function moveByTheDoc(dir: string, adapter: HarnessAdapter): void {
  // Step 1: copy the source, never overwrite.
  copyFileSync(resolve(dir, OUTSIDE), resolve(dir, INSIDE));
  // Step 2: copy the state, before the new line can run.
  expect(spawnSync("sh", ["-c", COPY_STATE], { cwd: dir }).status).toBe(0);
  // Step 3: compile the copy.
  expect(compileFor(dir, adapter).status).toBe(0);
  // Guards: between steps 3 and 4 BOTH lines are wired, so a gate is never lost mid-move,
  // and both find their once-only records, so neither runs its first time again.
  const mid = readFileSync(resolve(dir, adapter.layout.settingsPath), "utf-8");
  expect(mid).toContain(INSIDE);
  expect(mid).toContain(OUTSIDE);
  expect(seen(dir, INSIDE)).toBe(true);
  expect(seen(dir, OUTSIDE)).toBe(true);
  // Steps 4 and 5: delete the old entry, then the old file, then compile once more.
  deleteOldEntry(dir, adapter);
  rmSync(resolve(dir, OUTSIDE));
  expect(compileFor(dir, adapter).status).toBe(0);
  // The old state directory goes once its last hook has moved.
  rmSync(experimental_hookState(OUTSIDE, { cwd: dir }).dir, {
    recursive: true,
  });
  // Guards: the fact survives the whole move, read where the moved hook reads it.
  expect(seen(dir, INSIDE)).toBe(true);
}

const documentedMove = (adapter: HarnessAdapter): void => {
  it("the documented move ends where an in-place compile starts: same lint, same settings, one wired line", () => {
    const native = compiledRepo(adapter);
    const moved = compiledRepo(adapter);
    try {
      toOldLayout(moved, adapter);
      moveByTheDoc(moved, adapter);

      // Guards: the relint — nothing the move leaves behind reads differently.
      expect(lintReport(moved)).toEqual(lintReport(native));
      // Guards: one line, naming the new home, and no trace of the old path.
      expect(settingsOf(moved, adapter)).toEqual(settingsOf(native, adapter));
    } finally {
      cleanupTmpDir(native);
      cleanupTmpDir(moved);
    }
  });
};

sharedSuite("compiled hooks: the documented move", documentedMove);
