/**
 * The conformance cases every {@link FileView} answers: a fixture (files, and
 * on disk the links beside them), one question, and the answer expected.
 * Each view's beside test runs them — the map view every case but
 * {@link linkCases}, the disk view all of them on a temporary directory with
 * real symlinks, the layered view over both — so the views agree by test, not
 * by intention.
 *
 * Answers are compared through {@link observe}, which makes them
 * view-independent: absolute paths become root-relative, and `list` and `glob`
 * are SORTED, because their order is each source's own (readdir order on disk,
 * key insertion order in a map) and is pinned by that view's own test instead.
 *
 * The glob cases use the patterns and options `src/test-coverage.ts` passes to
 * `globSync`; the disk view's test also replays the calls that module really
 * makes, captured for every registered layout, so no harness is spelled here.
 */
import { sortBy } from "remeda";

import {
  joinUnder,
  relativeUnder,
  type DirEnt,
  type EntryOutcome,
  type FileView,
  type GlobOptions,
  type IgnoreTest,
  type LinkTarget,
  type ListOutcome,
  type ViewEntry,
} from "./file-view.js";

/** Files and links of one case, repo-relative. */
export interface Fixture {
  /** Path → text, in the order a map view receives them. */
  readonly files: Readonly<Record<string, string>>;
  /** Link path → target as written, relative to the link's directory. Disk only. */
  readonly links?: Readonly<Record<string, string>>;
}

/** `GlobOptions` with a repo-relative `cwd` (`""` or absent: the root). */
export type CaseGlobOptions = Omit<GlobOptions, "cwd"> & {
  readonly cwd?: string;
};

type PathOp = "entry" | "list" | "read" | "realpath";

/** One question. A path is repo-relative (`""` is the root) unless it starts with `/`. */
export type Probe =
  | { readonly op: PathOp; readonly path: string }
  | {
      readonly op: "glob";
      readonly patterns: string | readonly string[];
      readonly opts: CaseGlobOptions;
    };

/** A view's answer, made comparable across views (see {@link observe}). */
export type Observed =
  | EntryOutcome
  | ListOutcome
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "not-a-file" }
  | { readonly kind: "real"; readonly path: string }
  | { readonly kind: "unresolved" }
  | { readonly kind: "matches"; readonly paths: readonly string[] };

export interface ViewCase {
  readonly name: string;
  readonly fixture: Fixture;
  readonly probe: Probe;
  readonly expected: Observed;
}

const at = (view: FileView, path: string): string =>
  path.startsWith("/") ? path : joinUnder(view.root, path);

function relTarget(realRoot: string, t: LinkTarget): LinkTarget {
  return t.kind === "dangling"
    ? t
    : { ...t, real: relativeUnder(realRoot, t.real) ?? t.real };
}

function relEntry(realRoot: string, e: ViewEntry): ViewEntry {
  return e.kind === "symlink"
    ? { ...e, resolved: relTarget(realRoot, e.resolved) }
    : e;
}

function observeList(realRoot: string, got: ListOutcome): ListOutcome {
  if (got.kind !== "entries") return got;
  const entries = got.entries.map(
    (d): DirEnt => ({ name: d.name, entry: relEntry(realRoot, d.entry) }),
  );
  return { kind: "entries", entries: sortBy(entries, (d) => d.name) };
}

function observeReal(realRoot: string, real: string | undefined): Observed {
  return real === undefined
    ? { kind: "unresolved" }
    : { kind: "real", path: relativeUnder(realRoot, real) ?? real };
}

function observeEntry(realRoot: string, got: EntryOutcome): Observed {
  return got.kind === "present"
    ? { kind: "present", entry: relEntry(realRoot, got.entry) }
    : got;
}

/** Ask `view` the question, in the comparable form. `realRoot`: the realpath of the view's root. */
export function observe(
  view: FileView,
  probe: Probe,
  realRoot: string,
): Observed {
  switch (probe.op) {
    case "entry":
      return observeEntry(realRoot, view.entry(at(view, probe.path)));
    case "list":
      return observeList(realRoot, view.list(at(view, probe.path)));
    case "read":
      return view.read(at(view, probe.path));
    case "realpath":
      return observeReal(realRoot, view.realpath(at(view, probe.path)));
    case "glob": {
      const cwd = joinUnder(view.root, probe.opts.cwd ?? "");
      const paths = view.glob(probe.patterns, { ...probe.opts, cwd });
      return { kind: "matches", paths: sortBy(paths, (p) => p) };
    }
  }
}

/** The floor `test-coverage.ts` globs with (its `DEFAULT_IGNORE`, the same four patterns). */
export const COVERAGE_FLOOR: readonly string[] = [
  "node_modules/**",
  "dist/**",
  ".vigiles/**",
  ".git/**",
];

/** The test globs `findUntestedSurfaces` passes by default, through `discoveryGlob`. */
export const TEST_GLOBS: readonly string[] = [
  "**/*.harness.{mjs,cjs,js,ts,mts,cts}",
  "**/*.eval.{mjs,cjs,js,ts,mts,cts}",
];

const SKILL_A = "skills/one/SKILL.md";
const SKILL_B = "skills/two/SKILL.md";
const SKILL_DEEP = "skills/two/deep/SKILL.md";
const STYLES = "output-styles/**/*";

/** A repository shaped like a plugin and its tests, keys deliberately unsorted. */
export const TREE: Fixture = {
  files: {
    "b.md": "bee",
    "a/x.md": "x",
    "a/é.md": "é",
    [SKILL_B]: "2",
    [SKILL_A]: "1",
    [SKILL_DEEP]: "2d",
    ".agents/skills/three/SKILL.md": "3",
    "agents/rev.md": "r",
    "agents/team/lead.md": "l",
    "agents/rev.spec.ts": "s",
    "output-styles/terse.md": "t",
    "output-styles/.hidden.md": "h",
    "output-styles/sub/long.md": "g",
    "tests/one/evals/a.yaml": "y",
    "t/u.harness.mjs": "u",
    // Its own folder: macOS's default filesystem ignores case, so beside
    // t/u.harness.mjs the two names would be one file.
    "up/U.HARNESS.mjs": "U",
    ".dot/v.eval.mjs": "v",
    "node_modules/pkg/w.harness.mjs": "w",
    "dist/x.harness.mjs": "d",
    "bench/y.harness.mjs": "b",
  },
};

/** Ignores everything under `bench`, as `ExcludeSet.globIgnore` does for a bare `bench`. */
export const BENCH_EXCLUDED: IgnoreTest = {
  ignored: (p) => p.relative() === "bench" || p.relative().startsWith("bench/"),
  childrenIgnored: (p) => p.relative() === "bench",
};

type Row = readonly [string, Probe, Observed];

const MISSING: Observed = { kind: "missing" };
const DIR: Observed = { kind: "present", entry: { kind: "dir" } };
const LOOP: Observed = { kind: "unreadable", code: "ELOOP" };
const UNRESOLVED: Observed = { kind: "unresolved" };
const present = (entry: ViewEntry): Observed => ({ kind: "present", entry });
const sized = (size: number): ViewEntry => ({ kind: "file", size });
const text = (t: string): Observed => ({ kind: "text", text: t });
const real = (path: string): Observed => ({ kind: "real", path });
const ent = (name: string, entry: ViewEntry): DirEnt => ({ name, entry });
const listed = (...entries: readonly DirEnt[]): Observed => ({
  kind: "entries",
  entries,
});

/** A path question, named by what it asks. */
const ask = (op: PathOp, path: string, want: Observed): Row => [
  `${op} ${path || "(root)"}`,
  { op, path },
  want,
];

/** A glob question: `[patterns, opts]`, and the paths it matches. */
const glob = (
  note: string,
  [patterns, opts]: readonly [string | readonly string[], CaseGlobOptions],
  paths: readonly string[],
): Row => [
  `glob: ${note}`,
  { op: "glob", patterns, opts },
  { kind: "matches", paths },
];

const FLOOR = { ignore: COVERAGE_FLOOR };
const TESTS = { dot: true, nocase: false };
const BOTH = [".dot/v.eval.mjs", "bench/y.harness.mjs"];
const STYLE_FILES = ["output-styles/sub/long.md", "output-styles/terse.md"];

// prettier-ignore
const treeRows: readonly Row[] = [
  ask("entry", "b.md", present(sized(3))),
  ask("entry", "a/é.md", present(sized(2))), // UTF-8 bytes, not code units
  ask("entry", "a", DIR),
  ask("entry", "", DIR),
  ask("entry", "nope", MISSING),
  ask("entry", "b.md/x", MISSING),
  ask("list", "a", listed(ent("x.md", sized(1)), ent("é.md", sized(2)))),
  ask("list", "b.md", { kind: "not-a-dir" }),
  ask("list", "nope", MISSING),
  ask("read", "a/é.md", text("é")),
  ask("read", "a", { kind: "not-a-file" }),
  ask("read", "nope", MISSING),
  ask("read", "b.md/x", MISSING),
  ask("realpath", "a/x.md", real("a/x.md")),
  ask("realpath", "a/", real("a")),
  ask("realpath", "nope", UNRESOLVED),
  glob("skills", ["skills/*/SKILL.md", FLOOR], [SKILL_A, SKILL_B]),
  glob("a dot root", [".agents/skills/*/SKILL.md", FLOOR], [".agents/skills/three/SKILL.md"]),
  glob("agents", [["agents/**/*.md"], FLOOR], ["agents/rev.md", "agents/team/lead.md"]),
  glob("styles", [STYLES, { ...FLOOR, dot: true, nodir: true }], ["output-styles/.hidden.md", ...STYLE_FILES]),
  glob("dirs without nodir", [STYLES, {}], ["output-styles/sub", ...STYLE_FILES]),
  glob("test tiers", [TEST_GLOBS, { ...FLOOR, ...TESTS }], [...BOTH, "t/u.harness.mjs"]),
  glob("nocase", [TEST_GLOBS, { ...FLOOR, dot: true, nocase: true }], [...BOTH, "t/u.harness.mjs", "up/U.HARNESS.mjs"]),
  glob("an ignore object", [TEST_GLOBS, { ignore: BENCH_EXCLUDED, ...TESTS }], [".dot/v.eval.mjs", "dist/x.harness.mjs", "node_modules/pkg/w.harness.mjs", "t/u.harness.mjs"]),
  glob("a {surface} include", ["tests/*/evals/*.yaml", { ...FLOOR, dot: true }], ["tests/one/evals/a.yaml"]),
  glob("under a cwd", ["*/SKILL.md", { cwd: "skills" }], ["one/SKILL.md", "two/SKILL.md"]),
  glob("an ignored dir keeps its children", ["skills/**", { ignore: ["skills/two"] }], ["skills", "skills/one", SKILL_A, SKILL_B, "skills/two/deep", SKILL_DEEP]),
];

const LINKED_DIR = ".h/skills/x";
const UP = "../../skills/x";
const DANGLING: LinkTarget = { kind: "dangling" };
const TO_SKILL: LinkTarget = { kind: "dir", real: "skills/x" };

/** A skill folder linked in, a link to a file, a dangling link, a loop, a link to a device. */
export const LINKED: Fixture = {
  files: { "skills/x/SKILL.md": "s", "real.md": "r" },
  links: {
    [LINKED_DIR]: UP,
    "file-link.md": "real.md",
    "dangling.md": "nowhere.md",
    loop: "loop",
    "dev-null": "/dev/null",
  },
};

const link = (target: string, resolved: LinkTarget): ViewEntry => ({
  kind: "symlink",
  target,
  resolved,
});

// prettier-ignore
const linkRows: readonly Row[] = [
  ask("entry", LINKED_DIR, present(link(UP, TO_SKILL))),
  ask("entry", "file-link.md", present(link("real.md", { kind: "file", size: 1, real: "real.md" }))),
  ask("entry", "dangling.md", present(link("nowhere.md", DANGLING))),
  ask("entry", "loop", present(link("loop", DANGLING))), // a link to itself resolves nowhere
  ask("entry", "dev-null", present(link("/dev/null", { kind: "other", real: "/dev/null" }))),
  ask("entry", "/dev/null", present({ kind: "other" })),
  ask("entry", "loop/x", LOOP), // through a loop: unreadable, never missing
  ask("list", "loop", LOOP),
  ask("read", "loop", LOOP),
  ask("read", `${LINKED_DIR}/SKILL.md`, text("s")),
  ask("list", LINKED_DIR, listed(ent("SKILL.md", sized(1)))),
  ask("list", ".h/skills", listed(ent("x", link(UP, TO_SKILL)))),
  ask("realpath", `${LINKED_DIR}/SKILL.md`, real("skills/x/SKILL.md")),
  ask("realpath", "dangling.md", UNRESOLVED),
  glob("crosses a linked dir", [".h/skills/*/SKILL.md", {}], [`${LINKED_DIR}/SKILL.md`]),
];

const casesOf = (fixture: Fixture, rows: readonly Row[]): readonly ViewCase[] =>
  rows.map(([name, probe, expected]) => ({ name, fixture, probe, expected }));

/** The cases only a disk can hold: links, and special files. */
export const linkCases: readonly ViewCase[] = casesOf(LINKED, linkRows);

/** Every case. */
export const allCases: readonly ViewCase[] = [
  ...casesOf(TREE, treeRows),
  ...linkCases,
];
