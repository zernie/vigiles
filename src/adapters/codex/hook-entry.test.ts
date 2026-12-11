/**
 * `dist/hook-entry.js` on Codex: post-edit only, and the two nudges only.
 * Codex edits through `apply_patch`, so the entry declares no pre-edit gate and
 * no compile-on-edit for it; a refs block is validated against Codex's own
 * `HookProtocol`. Codex sets no project-dir variable, so the root is the
 * event's `cwd` — the environment here carries none.
 */
import { afterEach, describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { decideHook, parseHookOutput } from "../../run-hook.js";
import { RULES } from "../../rules/index.js";
import { cleanupTmpDir, makeTmpDir } from "../../core/test-utils.js";
import { codexHookProtocol } from "./hook-protocol.js";

const ENTRY = resolve(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "dist",
  "hook-entry.js",
);
const REFS_RULE =
  RULES.find((r) => r.detector === "collectRefIssues")?.id ?? "";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) cleanupTmpDir(d);
});

function project(files: Readonly<Record<string, string>>): string {
  const dir = makeTmpDir("hook-entry-codex");
  dirs.push(dir);
  for (const [path, text] of Object.entries(files)) {
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

function codex(kind: string, cwd: string, file: string) {
  const r = spawnSync(process.execPath, [ENTRY, "codex", kind], {
    input: JSON.stringify({
      hook_event_name: "PostToolUse",
      tool_name: "apply_patch",
      cwd,
      tool_input: { file_path: file },
    }),
    encoding: "utf-8",
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

describe("hook-entry on Codex", () => {
  test("a refs block is a decision Codex's protocol reads, at exit 0", () => {
    const dir = project({
      "AGENTS.md": "Enforce `eslint/no-console` here.\n",
      ".testbudrc.json": JSON.stringify({ rules: { [REFS_RULE]: "error" } }),
    });
    const r = codex("post-edit", dir, "AGENTS.md");
    // Guards: the block is JSON at exit 0, read as a block by Codex's protocol.
    expect(r.code).toBe(0);
    const verdict = decideHook(0, parseHookOutput(r.stdout), codexHookProtocol);
    expect(verdict.blockedBy).toEqual(["deny-decision"]);
  });

  test("a spec edit is not compiled", () => {
    const dir = project({
      "package.json": JSON.stringify({ name: "p", private: true }),
      "AGENTS.md.spec.ts": "export default 1;\n",
    });
    const r = codex("post-edit", dir, "AGENTS.md.spec.ts");
    // Guards: Codex declares no compile-on-edit — nothing runs, nothing prints.
    expect(r).toEqual({ code: 0, stdout: "", stderr: "" });
  });

  test.each(["pre-edit", "session-start"])(
    "%s is not a Codex hook: exit 0, one stderr line",
    (kind) => {
      const r = codex(kind, project({}), "AGENTS.md");
      // Guards: an undeclared kind is skipped, never a failure or a block.
      expect(r.code).toBe(0);
      expect(r.stdout).toBe("");
      expect(r.stderr.trim().split("\n")).toHaveLength(1);
    },
  );
});
