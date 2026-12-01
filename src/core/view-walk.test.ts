/**
 * The walk policy over the file-view port: `entryOfIn` for every entry INSIDE a
 * walk, `walkableRootIn` for the walk's entry point, `skillTreeEntryOfIn` for a
 * skills folder that may cross one directory link.
 *
 * Both halves per shape: a symlinked DIRECTORY is refused (the cycle/escape case),
 * and everything else classifies exactly as a plain `statSync` walk would — a fix
 * that simply returned `"skip"` for everything would pass the first assertion
 * alone and silently empty every report built on these walks. The root half has
 * the same shape with the OPPOSITE default, and for a stated reason: a linked-in
 * shared skills dir is a real layout, so refusing every symlinked root would empty
 * the surface list for those repos — see `walkableRootIn`. The disk cases run
 * through the disk view; the last case runs the policy over a map view, which has
 * no links, so the walk the browser engine makes classifies the same way.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { entryOfIn, skillTreeEntryOfIn, walkableRootIn } from "./view-walk.js";
import { mapView } from "./map-view.js";
import { diskView } from "../host/disk-view.io.js";
import { makeTmpDir, cleanupTmpDir } from "./test-utils.js";

test("a symlinked directory is refused; a symlinked file is not", () => {
  const dir = makeTmpDir("view-walk");
  mkdirSync(join(dir, "real"), { recursive: true });
  writeFileSync(join(dir, "real", "a.md"), "a\n");
  symlinkSync(join(dir, "real"), join(dir, "linkdir"), "dir");
  symlinkSync(join(dir, "real", "a.md"), join(dir, "linkfile"), "file");
  symlinkSync(join(dir, "nowhere"), join(dir, "dangling"), "file");

  const view = diskView(dir);
  // FIRES: the one entry that can cycle or leave the checkout.
  assert.equal(entryOfIn(view, join(dir, "linkdir")).kind, "skip");
  // QUIET: everything else is classified as before.
  assert.equal(entryOfIn(view, join(dir, "real")).kind, "dir");
  assert.equal(entryOfIn(view, join(dir, "real", "a.md")).kind, "file");
  assert.equal(entryOfIn(view, join(dir, "linkfile")).kind, "file");
  // Unreadable is skipped, not thrown — a walk feeding a report must survive it.
  assert.equal(entryOfIn(view, join(dir, "dangling")).kind, "skip");
  assert.equal(entryOfIn(view, join(dir, "does-not-exist")).kind, "skip");
  cleanupTmpDir(dir);
});

test("a symlinked ROOT is followed, unless it swallows the tree being scanned", () => {
  // 🔴 The entry point never went through the policy at all: both walks hand a
  // surface root straight to `readdirSync`, which FOLLOWS the link. So the
  // containment each walk promises ("only the surface dirs are walked, the rest of
  // the repo and any node_modules beside it is never entered") held for every
  // entry except the one the walk starts at.
  const dir = makeTmpDir("view-walk-root");
  const repo = join(dir, "repo");
  mkdirSync(join(repo, "surface"), { recursive: true });
  mkdirSync(join(dir, "shared-skills"), { recursive: true });
  mkdirSync(join(repo, "real-skills"), { recursive: true });
  const walkable = (...at: string[]): boolean =>
    walkableRootIn(diskView(repo), join(repo, ...at), repo);

  // FIRES: a root whose target CONTAINS the scanned repo — the cycle-and-swallow
  // case, where the walk re-enters the tree it is scanning through a door the
  // layout did not open.
  symlinkSync(repo, join(repo, "surface", "up-self"), "dir");
  symlinkSync(dir, join(repo, "surface", "up-parent"), "dir");
  assert.equal(walkable("surface", "up-self"), false);
  assert.equal(walkable("surface", "up-parent"), false);

  // QUIET: the ordinary layouts must all still be walked. A blanket refusal would
  // pass the two assertions above and silently report ZERO skills for every repo
  // that links its skills directory somewhere — the failure this rule is shaped
  // to avoid, and the reason a root is not judged like an inner entry.
  symlinkSync(
    join(dir, "shared-skills"),
    join(repo, "surface", "skills"),
    "dir",
  );
  assert.equal(
    walkable("surface", "skills"),
    true,
    "a shared skills dir linked in from outside is an ordinary, supported layout",
  );
  symlinkSync(
    join(repo, "real-skills"),
    join(repo, "surface", "inside"),
    "dir",
  );
  assert.equal(walkable("surface", "inside"), true);
  // A plain directory is unchanged — this must not become a second existence check.
  assert.equal(walkable("real-skills"), true);
  // …and an unreadable or dangling root is refused rather than thrown at.
  symlinkSync(join(dir, "nowhere"), join(repo, "surface", "dangling"), "dir");
  assert.equal(walkable("surface", "dangling"), false);
  assert.equal(walkable("does-not-exist"), false);
  cleanupTmpDir(dir);
});

test("a skills walk enters ONE linked skill folder per path, never one that loops back", () => {
  // `vigiles init` links shipped skills in as folders and the harness lists
  // them, so a skills walk follows the link — once. Both refusals are the
  // cycle case; the hop limit is what makes termination a matter of
  // construction rather than of a visited-set.
  const dir = makeTmpDir("view-walk-skill-links");
  const repo = join(dir, "repo");
  const skills = join(repo, "surface", "skills");
  mkdirSync(join(skills, "own"), { recursive: true });
  mkdirSync(join(dir, "shared", "linked"), { recursive: true });
  symlinkSync(join(dir, "shared", "linked"), join(skills, "linked"), "dir");
  const entry = (mayFollow: boolean, ...at: string[]) =>
    skillTreeEntryOfIn(diskView(repo), join(skills, ...at), {
      scanRoot: repo,
      mayFollow,
    });

  // FOLLOWED: a skill folder linked in from outside, and nothing below it may
  // cross another link.
  assert.deepEqual(entry(true, "linked"), {
    kind: "dir",
    size: 0,
    mayFollowBelow: false,
  });
  // …but not once a link has already been crossed on this path: then it is
  // exactly `entryOf`'s refusal.
  assert.deepEqual(entry(false, "linked"), {
    kind: "skip",
    size: 0,
    mayFollowBelow: false,
  });
  // A real folder passes the allowance down unchanged.
  assert.deepEqual(entry(true, "own"), {
    kind: "dir",
    size: 0,
    mayFollowBelow: true,
  });

  // REFUSED: a target containing the scanned repo, and a target containing the
  // link itself — both re-enter the tree being walked.
  symlinkSync(repo, join(skills, "up"), "dir");
  symlinkSync(skills, join(skills, "own", "back"), "dir");
  assert.equal(entry(true, "up").kind, "skip");
  assert.equal(entry(true, "own", "back").kind, "skip");
  // REFUSED: a dangling link, and a link to something that is not a folder.
  symlinkSync(join(dir, "nowhere"), join(skills, "dangling"), "dir");
  assert.equal(entry(true, "dangling").kind, "skip");
  execFileSync("mkfifo", [join(dir, "fifo")]);
  symlinkSync(join(dir, "fifo"), join(skills, "pipe"));
  assert.equal(entry(true, "pipe").kind, "skip");
  cleanupTmpDir(dir);
});

test("over a map view, files and directories classify as on disk", () => {
  const view = mapView({ "skills/a/SKILL.md": "12345" }, "/repo");
  // Guards: the map view's walk sees a file with its size, as the disk walk does.
  assert.deepEqual(entryOfIn(view, "/repo/skills/a/SKILL.md"), {
    kind: "file",
    size: 5,
  });
  // Guards: a directory the map implies by a key below it is walked, not skipped.
  assert.deepEqual(entryOfIn(view, "/repo/skills/a"), { kind: "dir", size: 0 });
  // Guards: an absent path is skipped rather than thrown at.
  assert.equal(entryOfIn(view, "/repo/missing").kind, "skip");
  // Guards: a plain directory root is walkable; a missing one is not.
  assert.equal(walkableRootIn(view, "/repo/skills", "/repo"), true);
  assert.equal(walkableRootIn(view, "/repo/missing", "/repo"), false);
});
