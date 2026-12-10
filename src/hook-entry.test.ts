/**
 * `dist/hook-entry.js` — the exit-code contract, per registered adapter.
 *
 * Harness-neutral on purpose (`test-both-harnesses`): every case iterates
 * `ADAPTERS` and validates the output with that adapter's own `HookProtocol`
 * through `decideHook`, the same verdict the harness-testing API gives. The
 * cases that need one harness's layout live beside its adapter
 * (`src/adapters/<harness>/hook-entry.test.ts`).
 *
 * The contract under test: an intentional block is JSON on stdout at exit 0;
 * an unknown harness or kind is exit 0 with one stderr line; the entry's own
 * failure is exit 1 with one stderr line; never exit 2.
 */
import { afterEach, describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ADAPTERS } from "./adapter-registry.js";
import { decideHook, parseHookOutput } from "./run-hook.js";
import { RULES } from "./rules/index.js";
import { cleanupTmpDir, makeTmpDir } from "./core/test-utils.js";

const ENTRY = resolve(import.meta.dirname, "..", "dist", "hook-entry.js");
const NAMES = ADAPTERS.map((a) => a.name);

/** The unmarked-refs rule's id, read from the rule set rather than spelled. */
const REFS_RULE =
  RULES.find((r) => r.detector === "collectRefIssues")?.id ?? "";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) cleanupTmpDir(d);
});

function project(files: Readonly<Record<string, string>>): string {
  const dir = makeTmpDir("hook-entry");
  dirs.push(dir);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

interface Run {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Run the built entry with a MINIMAL environment, so a project-dir variable the
 * ambient shell exports cannot decide the root: the event's `cwd` does.
 */
function entry(args: readonly string[], stdin: string, entryPath = ENTRY): Run {
  const r = spawnSync(process.execPath, [entryPath, ...args], {
    input: stdin,
    encoding: "utf-8",
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

const edit = (cwd: string, file: string): string =>
  JSON.stringify({
    hook_event_name: "PostToolUse",
    tool_name: "Edit",
    cwd,
    tool_input: { file_path: file },
  });

const lines = (text: string): readonly string[] =>
  text.split("\n").filter((l) => l !== "");

describe("forward skew: a hook this version does not run", () => {
  test("an unknown harness exits 0 with one stderr line", () => {
    const r = entry(["no-such-harness", "post-edit"], "{}");
    // Guards: a hooks config from a NEWER testbud never blocks an older one.
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("");
    expect(lines(r.stderr)).toHaveLength(1);
  });

  test.each(NAMES)(
    "an unknown kind on %s exits 0 with one stderr line",
    (name) => {
      const r = entry([name, "no-such-kind"], "{}");
      // Guards: a kind added later is skipped, not a failure.
      expect(r.code).toBe(0);
      expect(r.stdout).toBe("");
      expect(lines(r.stderr)).toHaveLength(1);
    },
  );
});

describe("the entry's own failure: exit 1, one line, never 2", () => {
  test.each(NAMES)("unreadable stdin on %s", (name) => {
    const r = entry([name, "post-edit"], "this is not json");
    // Guards: a failure is not a verdict — 1, which the row's `|| true` absorbs.
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    expect(lines(r.stderr)).toHaveLength(1);
  });

  test.each(NAMES)("an invalid config on %s", (name) => {
    const dir = project({
      "CLAUDE.md": "# x\n",
      "AGENTS.md": "# x\n",
      ".testbudrc.json": JSON.stringify({ hooks: {} }),
    });
    const r = entry([name, "post-edit"], edit(dir, "AGENTS.md"));
    // Guards: a bad .testbudrc.json fails the hook loudly, as one line.
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    expect(lines(r.stderr)).toHaveLength(1);
  });

  test("a broken install (the entry without its modules) exits 1, one line", () => {
    const dir = project({});
    const lonely = join(dir, "hook-entry.js");
    copyFileSync(ENTRY, lonely);
    const r = entry([NAMES[0], "post-edit"], edit(dir, "CLAUDE.md"), lonely);
    // Guards: a module-load failure is caught as one line, not a stack trace.
    expect(r.code).toBe(1);
    expect(lines(r.stderr)).toHaveLength(1);
  });
});

describe("a no-op edit", () => {
  test.each(NAMES)(
    "an event with no file path on %s prints nothing",
    (name) => {
      const r = entry([name, "post-edit"], JSON.stringify({ cwd: "/" }));
      // Guards: a tool without a path is silent at exit 0.
      expect(r).toEqual({ code: 0, stdout: "", stderr: "" });
    },
  );

  test.each(NAMES)("a file no step answers on %s prints nothing", (name) => {
    const dir = project({ "src/x.ts": "export {};\n" });
    const r = entry([name, "post-edit"], edit(dir, "src/x.ts"));
    // Guards: a non-matching edit is silent at exit 0.
    expect(r).toEqual({ code: 0, stdout: "", stderr: "" });
  });
});

describe("every row `init` writes names a kind the entry runs (#751)", () => {
  const rows = ADAPTERS.flatMap((a) =>
    (a.hookProtocol?.initHooks ?? []).map((r) => [a.name, r.kind] as const),
  );

  test("some adapter declares rows", () => {
    // Guards: the cases below passing vacuously over an empty list.
    expect(rows).not.toEqual([]);
  });

  test.each(rows)("%s %s", (name, kind) => {
    const dir = project({ "src/x.ts": "export {};\n" });
    const r = entry([name, kind], JSON.stringify({ cwd: dir }));
    // Guards: a row whose kind the entry skips (one stderr line) never runs.
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
  });
});

describe("a refs block is JSON at exit 0, accepted by each protocol", () => {
  test.each(ADAPTERS.map((a) => [a.name, a] as const))(
    "%s",
    (_name, adapter) => {
      const file = adapter.layout.instructionFile;
      const dir = project({
        [file]: "Enforce `eslint/no-console` here.\n",
        ".testbudrc.json": JSON.stringify({ rules: { [REFS_RULE]: "error" } }),
      });
      const r = entry([adapter.name, "post-edit"], edit(dir, file));
      // Guards: the block survives `|| true` — exit 0, decision on stdout.
      expect(r.code).toBe(0);
      // Guards: stdout is exactly ONE JSON value and nothing else.
      expect(lines(r.stdout)).toHaveLength(1);
      const verdict = decideHook(
        0,
        parseHookOutput(r.stdout),
        adapter.hookProtocol,
      );
      // Guards: the harness's own protocol reads it as a block.
      expect(verdict.blocked).toBe(true);
      expect(verdict.blockedBy).toEqual(["deny-decision"]);
    },
  );
});
