/**
 * The project copy of a harness test, against real git.
 *
 * What it proves: the copy is the working tree AS THE USER'S GIT SEES IT
 * (every ignore source applies, attributes and filters do not run), links
 * that leave the copy and unchecked-out submodules refuse, nested repos are
 * recursed, named ignored paths are byte-copied and nothing else ignored is,
 * and the digest is computed in the copy, stable, with `git status` clean.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import * as Result from "effect/Result";
import { afterEach, expect, test } from "vitest";

import { makeTmpDir } from "../core/tmp-root.js";
import type {
  PlannedExtension,
  PlannedProject,
} from "../core/harness-world.js";
import { relPath, type RelPath } from "../core/project.js";
import type { WorkspaceRefusal } from "../core/world-refusal.js";
import {
  snapshotExtension,
  snapshotProject,
  type SnapshotResult,
} from "./snapshot.io.js";

const cleanup: string[] = [];
afterEach(() => {
  for (const dir of cleanup.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const tmp = (tag: string): string => {
  const d = makeTmpDir(tag);
  cleanup.push(d);
  return d;
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  });
}

function write(root: string, path: string, text: string): void {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

/** A repo with one commit holding `files`. */
function repoWith(files: Record<string, string>): string {
  const dir = tmp("snap-src");
  git(dir, "init", "-q");
  for (const [p, t] of Object.entries(files)) write(dir, p, t);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

const rel = (p: string): RelPath => {
  const r = relPath(p);
  if (r === undefined) throw new Error(`not a relative path: ${p}`);
  return r;
};

const repoProject = (
  dir: string,
  more: Partial<{ includeIgnored: string[]; ref: string }> = {},
): PlannedProject => ({
  kind: "repo",
  dir,
  includeIgnored: (more.includeIgnored ?? []).map(rel),
  overlay: [],
  ...(more.ref === undefined ? {} : { ref: more.ref }),
});

const ok = (r: SnapshotResult): string => {
  if (Result.isFailure(r)) throw new Error(`refused: ${r.failure.kind}`);
  return r.success;
};
const refusal = (r: SnapshotResult): WorkspaceRefusal | undefined =>
  Result.isFailure(r) ? r.failure : undefined;

const refusedKind = (r: SnapshotResult): string => refusal(r)?.kind ?? "ok";

test("the copy is the working tree as the user's git sees it", () => {
  // Guards: every ignore source applies, attributes do not run, edits and
  // untracked-not-ignored files are carried, deletions are skipped.
  const src = repoWith({
    ".gitignore": "ignored.txt\n",
    ".gitattributes": ".agent/** export-ignore\nversion.txt export-subst\n",
    ".agent/settings.json": "{}",
    "version.txt": "v=$Format:%H$",
    "kept.txt": "committed",
    "gone.txt": "x",
  });
  write(src, ".git/info/exclude", "excluded.txt\n");
  write(src, "ignored.txt", "secret");
  write(src, "excluded.txt", "secret");
  write(src, "new.txt", "untracked");
  write(src, "kept.txt", "edited");
  unlinkSync(join(src, "gone.txt"));
  const dest = join(tmp("snap-dest"), "project");
  ok(snapshotProject(repoProject(src), dest));
  const read = (p: string) => readFileSync(join(dest, p), "utf-8");
  expect(read("kept.txt")).toBe("edited");
  expect(read("new.txt")).toBe("untracked");
  expect(read("version.txt")).toBe("v=$Format:%H$");
  expect(existsSync(join(dest, ".agent/settings.json"))).toBe(true);
  for (const p of ["ignored.txt", "excluded.txt", "gone.txt"])
    expect(existsSync(join(dest, p)), p).toBe(false);
});

test("the digest is the copy's tree, stable, and the copy's status is clean", () => {
  // Guards: the same bytes give the same digest, and an agent's `git status`
  // in the copy starts empty.
  const src = repoWith({ "a.txt": "a", "b/c.txt": "c" });
  const d1 = join(tmp("snap-d1"), "project");
  const d2 = join(tmp("snap-d2"), "project");
  const one = ok(snapshotProject(repoProject(src), d1));
  expect(ok(snapshotProject(repoProject(src), d2))).toBe(one);
  expect(git(d1, "status", "--porcelain")).toBe("");
  expect(git(d1, "rev-parse", "HEAD^{tree}").trim()).toBe(one);
});

test("a link that leaves the copy refuses; one that stays is kept", () => {
  // Guards: the run can never read or write outside its copy through a link.
  const src = repoWith({ "a.txt": "a" });
  symlinkSync("a.txt", join(src, "inside"));
  symlinkSync("/etc/hostname", join(src, "outside"));
  git(src, "add", "-A");
  git(src, "commit", "-q", "-m", "links");
  const r = snapshotProject(repoProject(src), join(tmp("snap-l"), "project"));
  expect(refusedKind(r)).toBe("link-outside-world");
  git(src, "rm", "-q", "outside");
  const dest = join(tmp("snap-l2"), "project");
  ok(snapshotProject(repoProject(src), dest));
  expect(readFileSync(join(dest, "inside"), "utf-8")).toBe("a");
});

test("a nested repo is recursed with its own ignores", () => {
  // Guards: a nested repo's files reach the copy, and its own .gitignore holds.
  const src = repoWith({ "top.txt": "t" });
  const nested = join(src, "nested");
  mkdirSync(nested);
  git(nested, "init", "-q");
  write(nested, ".gitignore", "secret.txt\n");
  write(nested, "inner.txt", "i");
  write(nested, "secret.txt", "s");
  const dest = join(tmp("snap-n"), "project");
  ok(snapshotProject(repoProject(src), dest));
  expect(readFileSync(join(dest, "nested/inner.txt"), "utf-8")).toBe("i");
  expect(existsSync(join(dest, "nested/secret.txt"))).toBe(false);
});

test("a submodule that is not checked out refuses", () => {
  // Guards: a gitlink with no work tree cannot be copied silently empty.
  const src = repoWith({ "a.txt": "a" });
  const sha = git(src, "rev-parse", "HEAD").trim();
  git(src, "update-index", "--add", "--cacheinfo", `160000,${sha},sub`);
  const r = snapshotProject(repoProject(src), join(tmp("snap-s"), "project"));
  expect(refusedKind(r)).toBe("submodule-not-checked-out");
});

test("includeIgnored byte-copies the named ignored paths and refuses tracked or missing ones", () => {
  // Guards: build output a hook runs reaches the copy only when named, and a
  // name that would change nothing is refused rather than ignored.
  const src = repoWith({ ".gitignore": "dist/\nother/\n", "a.txt": "a" });
  write(src, "dist/cli.js", "built");
  write(src, "other/x", "x");
  const dest = join(tmp("snap-i"), "project");
  ok(snapshotProject(repoProject(src, { includeIgnored: ["dist"] }), dest));
  expect(readFileSync(join(dest, "dist/cli.js"), "utf-8")).toBe("built");
  expect(existsSync(join(dest, "other"))).toBe(false);
  const tracked = snapshotProject(
    repoProject(src, { includeIgnored: ["a.txt"] }),
    join(tmp("snap-i2"), "project"),
  );
  expect(refusal(tracked)).toMatchObject({ why: "tracked" });
  const missing = snapshotProject(
    repoProject(src, { includeIgnored: ["nope"] }),
    join(tmp("snap-i3"), "project"),
  );
  expect(refusal(missing)).toMatchObject({ why: "missing" });
});

test("commit mode writes stored bytes and refuses a path a filter owns", () => {
  // Guards: a commit-mode copy never hands the run an LFS pointer as content.
  const src = repoWith({ "a.txt": "old" });
  write(src, "a.txt", "edited");
  const dest = join(tmp("snap-c"), "project");
  ok(snapshotProject(repoProject(src, { ref: "HEAD" }), dest));
  expect(readFileSync(join(dest, "a.txt"), "utf-8")).toBe("old");
  write(src, ".gitattributes", "*.bin filter=lfs\n");
  write(src, "big.bin", "pointer");
  git(src, "add", "-A");
  git(src, "commit", "-q", "-m", "lfs");
  const r = snapshotProject(
    repoProject(src, { ref: "HEAD" }),
    join(tmp("snap-c2"), "project"),
  );
  expect(refusal(r)).toEqual({
    kind: "filtered-content-in-commit",
    paths: ["big.bin"],
  });
});

test("commit mode reads filter attributes at the ref, not the working tree", () => {
  // Guards: an old LFS commit is refused even after the working tree dropped the rule.
  const src = repoWith({
    ".gitattributes": "*.bin filter=lfs\n",
    "big.bin": "pointer",
  });
  const lfs = git(src, "rev-parse", "HEAD").trim();
  write(src, ".gitattributes", "");
  git(src, "commit", "-q", "-am", "drop lfs");
  const r = snapshotProject(
    repoProject(src, { ref: lfs }),
    join(tmp("snap-c3"), "project"),
  );
  expect(refusal(r)).toEqual({
    kind: "filtered-content-in-commit",
    paths: ["big.bin"],
  });
});

test("a dir that is not a git work tree refuses", () => {
  // Guards: a raw dir never becomes a project by accident.
  const dir = tmp("snap-plain");
  const r = snapshotProject(repoProject(dir), join(tmp("snap-p"), "project"));
  expect(refusedKind(r)).toBe("not-a-git-work-tree");
});

const ownSnapshot = (
  source: string,
  includeIgnored: readonly string[] = [],
): PlannedExtension => ({
  kind: "plugin",
  source,
  placement: "own-snapshot",
  loadDir: join(tmp("snap-e"), "plugin"),
  includeIgnored: includeIgnored.map(rel),
});

test("an extension dir git does not track is copied whole and digested", () => {
  // Guards: a plain folder (a packaged plugin in a temp dir) still loads; nothing in it is ignored.
  const dir = tmp("snap-ext-plain");
  write(dir, "skills/a/SKILL.md", "a");
  write(dir, ".hidden/x", "x");
  const ext = ownSnapshot(dir);
  const digest = ok(snapshotExtension(ext));
  expect(digest).toBe(git(ext.loadDir, "rev-parse", "HEAD^{tree}").trim());
  expect(readFileSync(join(ext.loadDir, "skills/a/SKILL.md"), "utf-8")).toBe(
    "a",
  );
  expect(readFileSync(join(ext.loadDir, ".hidden/x"), "utf-8")).toBe("x");
});

test("an extension dir git does not track refuses includeIgnored and a link that leaves it", () => {
  // Guards: the whole-folder copy keeps the same refusals as a work-tree copy.
  const dir = tmp("snap-ext-plain");
  write(dir, "a.txt", "a");
  expect(refusal(snapshotExtension(ownSnapshot(dir, ["a.txt"])))).toEqual({
    kind: "include-ignored-invalid",
    path: "a.txt",
    why: "no-git",
  });
  symlinkSync(tmp("snap-out"), join(dir, "out"));
  expect(refusedKind(snapshotExtension(ownSnapshot(dir)))).toBe(
    "link-outside-world",
  );
});

test("a fixture is written and digested like any copy", () => {
  // Guards: a fixture run has a digest and a clean status too.
  const dest = join(tmp("snap-f"), "project");
  const digest = ok(
    snapshotProject({ kind: "fixture", files: [[rel("a/b.txt"), "x"]] }, dest),
  );
  expect(digest).toBe(git(dest, "rev-parse", "HEAD^{tree}").trim());
  expect(readFileSync(join(dest, "a/b.txt"), "utf-8")).toBe("x");
});
