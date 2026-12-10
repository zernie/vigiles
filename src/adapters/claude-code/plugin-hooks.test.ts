/**
 * The shipped plugin's hooks run vigiles only where the repository installed it
 * (#751), and only through one script, `hooks/run.sh`, that parses nothing
 * (#1154). The plugin installs for the user, so its hooks fire in every
 * repository they open: `npx vigiles` there downloaded the latest release and
 * wrote `.vigiles/` into repositories that never chose vigiles, and a `jq`
 * missing from PATH made two of the old scripts exit 127.
 *
 * Three layers, cheapest first:
 * - the manifest names `hooks/run.sh` and nothing else, and `hooks/` holds no
 *   other file, so no second script can come back unnoticed;
 * - `hooks/run.sh` through bash, its real runner, with `node` and `npx` as
 *   stubs that log their calls: where it looks, what it passes, how it exits;
 * - each manifest command through `sh -c` with the real `node` and a project
 *   whose `node_modules/vigiles` is this repository's build.
 */
import { afterEach, describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

import { decideHook, parseHookOutput } from "../../run-hook.js";
import { cleanupTmpDir, makeTmpDir } from "../../core/test-utils.js";
import { claudeCodeHookProtocol } from "./hook-protocol.js";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const DISPATCHER = join(REPO_ROOT, "hooks", "run.sh");
const MANIFEST = join(REPO_ROOT, ".claude-plugin", "plugin.json");

/** The command the manifest must run for `kind`. */
const command = (kind: string): string =>
  `bash \${CLAUDE_PLUGIN_ROOT}/hooks/run.sh claude-code ${kind}`;

/** Which entry kind answers each event the manifest wires. */
const KIND_OF_EVENT: Readonly<Record<string, string>> = {
  PreToolUse: "pre-edit",
  PostToolUse: "post-edit",
  SessionStart: "session-start",
};
const KINDS = Object.values(KIND_OF_EVENT);

const STAMP =
  "<!-- vigiles:sha256:0123abcd compiled from CLAUDE.md.spec.ts -->";

/** The entries of `value` when it is an object, else none. */
function entries(value: unknown): readonly (readonly [string, unknown])[] {
  return typeof value === "object" && value !== null
    ? Object.entries(value)
    : [];
}

/** `value[key]` when `value` is an object, else `undefined`. */
const field = (value: unknown, key: string): unknown =>
  entries(value).find(([k]) => k === key)?.[1];

const list = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];

/** Every event the manifest wires, with each handler's command. */
function manifestCommands(): ReadonlyMap<string, readonly unknown[]> {
  const hooks = field(JSON.parse(readFileSync(MANIFEST, "utf-8")), "hooks");
  return new Map(
    entries(hooks).map(([event, rows]) => [
      event,
      list(rows).flatMap((row) =>
        list(field(row, "hooks")).map((h) => field(h, "command")),
      ),
    ]),
  );
}

describe("the manifest runs one dispatcher", () => {
  test("every hook command is hooks/run.sh with its event's kind", () => {
    // Guards: a hook that runs anything but the dispatcher can run vigiles
    // where it is not installed, or parse the event itself.
    const commands = manifestCommands();
    expect(new Set(commands.keys())).toEqual(
      new Set(Object.keys(KIND_OF_EVENT)),
    );
    for (const [event, wired] of commands) {
      expect(wired).toEqual([command(KIND_OF_EVENT[event] ?? "")]);
    }
  });

  test("hooks/ holds the dispatcher and no other file", () => {
    // Guards: a second script beside the dispatcher is a second way to run.
    const files = readdirSync(join(REPO_ROOT, "hooks"), {
      recursive: true,
      withFileTypes: true,
    }).filter((e) => !e.isDirectory());
    expect(files.map((e) => e.name)).toEqual(["run.sh"]);
  });
});

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) cleanupTmpDir(d);
});

/** A scratch root holding `bin/` (stubs), `calls.log` and `repo/` (a git repo). */
function scratch(): string {
  const dir = makeTmpDir("plugin-hooks");
  dirs.push(dir);
  mkdirSync(join(dir, "repo", ".git"), { recursive: true });
  mkdirSync(join(dir, "repo", "pkg"), { recursive: true });
  writeFileSync(join(dir, "repo", "package.json"), '{"name":"someapp"}');
  stub(dir, { name: "npx" });
  return dir;
}

interface Stub {
  readonly name: string;
  readonly code?: number;
  readonly out?: string;
}

/**
 * An executable on the scratch PATH that logs its name, arguments and stdin,
 * prints `out`, and exits `code`.
 */
function stub(dir: string, { name, code = 0, out = "" }: Stub): void {
  const path = join(dir, "bin", name);
  mkdirSync(join(dir, "bin"), { recursive: true });
  const log = join(dir, "calls.log");
  writeFileSync(
    path,
    `#!/bin/sh\necho "${name} $*" >> "${log}"\ncat >> "${log}"\nprintf '%s' '${out}'\nexit ${String(code)}\n`,
  );
  chmodSync(path, 0o755);
}

/** An installed package at `<at>/node_modules/vigiles`, with or without the entry. */
function install(at: string, entry = true): string {
  const pkg = join(at, "node_modules", "vigiles");
  mkdirSync(join(pkg, "dist"), { recursive: true });
  if (entry) writeFileSync(join(pkg, "dist", "hook-entry.js"), "");
  return pkg;
}

const EVENT = JSON.stringify({ hook_event_name: "PostToolUse" });

/** `hooks/run.sh <kind>` from `cwd`, with the scratch stubs first on PATH. */
function dispatch(dir: string, kind: string, cwd: string) {
  return spawnSync("/bin/bash", [DISPATCHER, "claude-code", kind], {
    cwd,
    input: EVENT,
    encoding: "utf-8",
    env: {
      ...process.env,
      PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`,
    },
  });
}

function logged(dir: string): string {
  const log = join(dir, "calls.log");
  return existsSync(log) ? readFileSync(log, "utf-8") : "";
}

describe("hooks/run.sh finds only the repository's own install", () => {
  test.each(KINDS)("%s: a repository without vigiles runs nothing", (kind) => {
    const dir = scratch();
    stub(dir, { name: "node" });
    const r = dispatch(dir, kind, join(dir, "repo", "pkg"));
    // Guards: the hook downloaded and ran the latest vigiles through npx.
    expect({ code: r.status, stdout: r.stdout, stderr: r.stderr }).toEqual({
      code: 0,
      stdout: "",
      stderr: "",
    });
    expect(logged(dir)).toBe("");
    expect(existsSync(join(dir, "repo", ".vigiles"))).toBe(false);
  });

  test.each(KINDS)(
    "%s: an install above the repository root is not the repository's",
    (kind) => {
      const dir = scratch();
      stub(dir, { name: "node" });
      install(dir);
      const r = dispatch(dir, kind, join(dir, "repo", "pkg"));
      // Guards: a `~/node_modules/vigiles` ran in every repository below it.
      expect(r.status).toBe(0);
      expect(logged(dir)).toBe("");
    },
  );

  test.each(KINDS)(
    "%s: a hoisted install runs its entry with the event on stdin",
    (kind) => {
      const dir = scratch();
      stub(dir, { name: "node" });
      const pkg = install(join(dir, "repo"));
      const r = dispatch(dir, kind, join(dir, "repo", "pkg"));
      // Guards: found from a workspace package, and handed the event unread.
      expect(r.status).toBe(0);
      expect(logged(dir)).toBe(
        `node ${pkg}/dist/hook-entry.js claude-code ${kind}\n${EVENT}`,
      );
    },
  );
});

describe("hooks/run.sh stops at the repository root", () => {
  test("a repository root marked by a .git file (worktree) bounds the search", () => {
    const dir = scratch();
    stub(dir, { name: "node" });
    install(dir);
    mkdirSync(join(dir, "wt", "pkg"), { recursive: true });
    writeFileSync(join(dir, "wt", ".git"), "gitdir: /elsewhere\n");
    const r = dispatch(dir, "post-edit", join(dir, "wt", "pkg"));
    // Guards: a worktree's root is a file, not a folder.
    expect(r.status).toBe(0);
    expect(logged(dir)).toBe("");
  });

  test("the nearest install wins, even one too old to have the entry", () => {
    const dir = scratch();
    stub(dir, { name: "node" });
    install(join(dir, "repo"));
    install(join(dir, "repo", "pkg"), false);
    const r = dispatch(dir, "post-edit", join(dir, "repo", "pkg"));
    // Guards: Node resolves the nearest package; a farther one is not this
    // package's vigiles. Too old: say so once, never fail.
    expect(r.status).toBe(0);
    expect(logged(dir)).toBe("");
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
  });
});

describe("hooks/run.sh never blocks by exit code", () => {
  test.each([
    [0, 0],
    [1, 1],
    [2, 1],
    [127, 1],
  ])("an entry exiting %i makes the hook exit %i", (entry, hook) => {
    const dir = scratch();
    stub(dir, { name: "node", code: entry, out: '{"decision":"block"}' });
    install(join(dir, "repo"));
    const r = dispatch(dir, "post-edit", join(dir, "repo"));
    // Guards: a block is JSON on stdout; an exit 2 could only be a failure
    // read as a verdict.
    expect(r.status).toBe(hook);
    expect(r.stdout).toBe('{"decision":"block"}');
  });

  test("no node on PATH: exit 1 with one stderr line", () => {
    const dir = scratch();
    install(join(dir, "repo"));
    const r = spawnSync("/bin/bash", [DISPATCHER, "claude-code", "pre-edit"], {
      cwd: join(dir, "repo"),
      input: EVENT,
      encoding: "utf-8",
      env: { ...process.env, PATH: join(dir, "bin") },
    });
    // Guards: `node: command not found` exited 127 with nothing to act on.
    expect(r.status).toBe(1);
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(logged(dir)).toBe("");
  });
});

/** A git repository whose `node_modules/vigiles` is this repository. */
function project(files: Readonly<Record<string, string>>): string {
  const dir = makeTmpDir("plugin-hooks-real");
  dirs.push(dir);
  mkdirSync(join(dir, ".git"));
  mkdirSync(join(dir, "node_modules"));
  symlinkSync(REPO_ROOT, join(dir, "node_modules", "vigiles"), "dir");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

function sh(dir: string, kind: string, event: object) {
  const r = spawnSync("sh", ["-c", command(kind)], {
    cwd: dir,
    input: JSON.stringify(event),
    encoding: "utf-8",
    env: { ...process.env, CLAUDE_PLUGIN_ROOT: REPO_ROOT },
  });
  const verdict = decideHook(
    r.status ?? -1,
    parseHookOutput(r.stdout),
    claudeCodeHookProtocol,
  );
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, verdict };
}

const edit = (event: string, file: string): object => ({
  hook_event_name: event,
  tool_name: "Edit",
  tool_input: { file_path: file },
});

describe("each manifest command, run with this build installed", () => {
  test("pre-edit denies an edit of a compiled file", () => {
    const dir = project({ "CLAUDE.md": `${STAMP}\n\n# x\n` });
    const r = sh(dir, "pre-edit", edit("PreToolUse", "CLAUDE.md"));
    // Guards: the gate reaches Claude Code through the dispatcher.
    expect(r.code).toBe(0);
    expect(r.verdict.blocked).toBe(true);
  });

  test("post-edit nudges on an unmarked reference without blocking", () => {
    const dir = project({
      "package.json": JSON.stringify({ devDependencies: { vigiles: "*" } }),
      "CLAUDE.md": "Enforce `eslint/no-console` here.\n",
    });
    const r = sh(dir, "post-edit", edit("PostToolUse", "CLAUDE.md"));
    // Guards: the refs check runs on the plugin's post-edit.
    expect(r.code).toBe(0);
    expect(r.verdict.blocked).toBe(false);
    expect(
      parseHookOutput(r.stdout)?.hookSpecificOutput?.additionalContext,
    ).toContain("eslint/no-console");
  });

  test("session-start prints the summary and is a kind the entry knows", () => {
    const dir = project({
      "package.json": JSON.stringify({ devDependencies: { vigiles: "*" } }),
      "CLAUDE.md": "# Project\n",
    });
    const r = sh(dir, "session-start", { hook_event_name: "SessionStart" });
    // Guards: a kind the entry does not run is skipped with a stderr line.
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout.trim()).not.toBe("");
  });
});
