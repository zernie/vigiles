/**
 * `dist/hook-entry.js` on Claude Code, run the way a repo's own hooks config
 * runs it: the REAL row string through `sh -c`, with `|| true` on the end and
 * `$CLAUDE_PROJECT_DIR` pointing at a project whose `node_modules/testbud` is
 * this repository. If the row's quoting, the fail-open or the JSON-at-exit-0
 * contract broke, it breaks here exactly as it would in a session.
 *
 * The harness-neutral contract (skew, own failure, refs block per protocol) is
 * `src/hook-entry.test.ts`; this file holds what needs Claude Code's layout.
 */
import { afterEach, describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { decideHook, parseHookOutput } from "../../run-hook.js";
import { RULES } from "../../rules/index.js";
import { cleanupTmpDir, makeTmpDir } from "../../core/test-utils.js";
import { claudeCodeHookProtocol } from "./hook-protocol.js";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const row = (kind: string): string =>
  `node "$CLAUDE_PROJECT_DIR"/node_modules/testbud/dist/hook-entry.js claude-code ${kind} || true`;

const REFS_RULE =
  RULES.find((r) => r.detector === "collectRefIssues")?.id ?? "";
const STAMP =
  "<!-- testbud:sha256:0123abcd compiled from CLAUDE.md.spec.ts -->";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) cleanupTmpDir(d);
});

/** A project with testbud installed (a symlink to this repo) and `files`. */
function project(
  files: Readonly<Record<string, string>>,
  installed = true,
): string {
  const dir = makeTmpDir("hook-entry-cc");
  dirs.push(dir);
  if (installed) {
    mkdirSync(join(dir, "node_modules"));
    symlinkSync(REPO_ROOT, join(dir, "node_modules", "testbud"), "dir");
  }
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

function sh(dir: string, kind: string, event: object): Run {
  const r = spawnSync("sh", ["-c", row(kind)], {
    cwd: dir,
    input: JSON.stringify(event),
    encoding: "utf-8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

const write = (file: string): object => ({
  hook_event_name: "PreToolUse",
  tool_name: "Edit",
  tool_input: { file_path: file },
});
const edited = (file: string): object => ({
  hook_event_name: "PostToolUse",
  tool_name: "Edit",
  tool_input: { file_path: file },
});

const verdict = (r: Run) =>
  decideHook(r.code ?? -1, parseHookOutput(r.stdout), claudeCodeHookProtocol);

describe("pre-edit through the real row", () => {
  test("an edit of a compiled file is denied as JSON at exit 0", () => {
    const dir = project({ "CLAUDE.md": `${STAMP}\n\n# x\n` });
    const r = sh(dir, "pre-edit", write("CLAUDE.md"));
    // Guards: `|| true` cannot erase the gate — the deny is data, not exit 2.
    expect(r.code).toBe(0);
    expect(verdict(r).blockedBy).toEqual(["deny-decision"]);
    expect(parseHookOutput(r.stdout)?.hookSpecificOutput).toMatchObject({
      permissionDecision: "deny",
    });
  });

  test("a compiled skill (header below frontmatter) is denied too", () => {
    const skill = `---\nname: s\ndescription: d\n---\n\n${STAMP}\n\nbody\n`;
    const dir = project({ ".claude/skills/s/SKILL.md": skill });
    const r = sh(dir, "pre-edit", write(".claude/skills/s/SKILL.md"));
    // Guards: the gate finds the stamp wherever compile puts it.
    expect(verdict(r).blocked).toBe(true);
  });

  test("an ordinary file is allowed: nothing on stdout, exit 0", () => {
    const dir = project({ "README.md": "# plain\n" });
    const r = sh(dir, "pre-edit", write("README.md"));
    // Guards: an allow prints nothing at all.
    expect(r).toEqual({ code: 0, stdout: "", stderr: "" });
  });

  test("a project without testbud installed is not blocked", () => {
    const dir = project({ "CLAUDE.md": `${STAMP}\n\n# x\n` }, false);
    const r = sh(dir, "pre-edit", write("CLAUDE.md"));
    // Guards: a missing install fails open through `|| true`.
    expect(r.code).toBe(0);
    expect(verdict(r).blocked).toBe(false);
  });
});

describe("post-edit through the real row", () => {
  test("refs and the skill reminder on one edit print exactly one JSON", () => {
    const dir = project({
      "package.json": JSON.stringify({ name: "p", private: true }),
      ".claude/skills/s/SKILL.md":
        "---\nname: s\ndescription: Use when testing.\n---\n\nEnforce `eslint/no-console` here.\n",
      ".testbudrc.json": JSON.stringify({ rules: { [REFS_RULE]: "error" } }),
    });
    const r = sh(dir, "post-edit", edited(".claude/skills/s/SKILL.md"));
    // Guards: two answering steps become ONE decision line, never two.
    expect(r.code).toBe(0);
    expect(r.stdout.split("\n").filter((l) => l !== "")).toHaveLength(1);
    expect(verdict(r).blocked).toBe(true);
  });

  test("a spec edit compiles with its output on stderr, never stdout", () => {
    const dir = project({
      "package.json": JSON.stringify({ name: "p", private: true }),
      "CLAUDE.md.spec.ts": "export default 1;\n",
    });
    const r = sh(dir, "post-edit", edited("CLAUDE.md.spec.ts"));
    // Guards: stdout stays free for the one decision JSON.
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("");
    // Guards: the compile actually ran (its report is on stderr).
    expect(r.stderr).not.toBe("");
  });
});

describe("session-start through the real row", () => {
  test("a project that uses testbud gets the lint summary on stdout", () => {
    const dir = project({
      "package.json": JSON.stringify({ devDependencies: { testbud: "*" } }),
      "CLAUDE.md": "# Project\n",
    });
    const r = sh(dir, "session-start", { hook_event_name: "SessionStart" });
    // Guards: the summary reaches the agent's context (stdout, exit 0).
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).not.toBe("");
  });

  test("a project that does not use testbud gets nothing", () => {
    const dir = project({ "package.json": JSON.stringify({ name: "p" }) });
    const r = sh(dir, "session-start", { hook_event_name: "SessionStart" });
    // Guards: the summary is opt-in by dependency.
    expect(r).toEqual({ code: 0, stdout: "", stderr: "" });
  });
});
