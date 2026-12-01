/**
 * GOLDEN SNAPSHOT of what the scanner reports, so a refactor of the scan path
 * can prove its output did not move.
 *
 * Each case is scanned under every registered harness, by both engines where
 * the engine can take the input: `scanPlugin` over a directory on disk and
 * `scanFiles` over the same files read into a map (the parity test's GitHub
 * fetch stand-in). The result is compared byte for byte with
 * `test/golden/scan/<case>.<harness>.<disk|map>.json`; a mismatch names the case
 * and the first JSON path that differs.
 *
 * Regenerate ONLY with `UPDATE_SCAN_GOLDEN=1`, and only in a change that means
 * to move the output: the regenerated files are the reviewed diff.
 *
 * Normalization, and nothing else: the fixture's absolute root becomes
 * `<ROOT>`, the dead-reference thunk is read, the two arrays the parity test
 * (scan-files.test.ts) already sorts are sorted the same way, and the version
 * is a constant. Any other order dependence shows up as a diff, never as a
 * hidden sort. The files are plain `JSON.stringify(…, null, 2)`, never run
 * through a formatter (`test/golden/` is in `.prettierignore`), so a formatter
 * upgrade cannot move the bytes compared.
 *
 * Every fixture is built under `os.tmpdir()`, so `TMPDIR=/dev/shm/…` reruns the
 * whole suite on another filesystem (a different readdir order).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { z } from "zod";

import { scanPlugin, type ScanReport } from "./scan.js";
import type { DeadReference } from "./core/instruction-references.js";
import { scanFiles } from "./scan-files.js";
import { buildAuditReport } from "./audit-report.js";
import { makeTmpDir, cleanupTmpDir, REPO_ROOT } from "./core/test-utils.js";
import { applyRules } from "./core/apply-rules.js";
import { defaultSeverities, type ScanInput } from "./core/rule.js";
import { configFor } from "./core/config-schema.js";
import { loadConfig } from "./core/validate.js";
import type { HarnessAdapter } from "./core/adapter.js";
import { compileAgent, compileSkill } from "./core/compile.js";
import { experimental_agent, experimental_skill } from "./core/spec.js";
import { ruleResolver } from "./overrides.js";
import { RULES, RULE_GROUPS } from "./rules/index.js";
import { ADAPTERS, resolveDeclaredHarnesses } from "./adapter-registry.js";
import { excludeSet } from "./exclude.js";
import { surfaceSha, COVERAGE_ARTIFACT_VERSION } from "./coverage-artifact.js";
import { folderInstructionFiles } from "./host/folder-instructions.io.js";
import { diskView } from "./host/disk-view.io.js";

const UPDATE = process.env.UPDATE_SCAN_GOLDEN === "1";
const GOLDEN_DIR = join(REPO_ROOT, "test", "golden", "scan");
const VERSION = "0.0.0-scan-golden";
const CONFIG = configFor(RULES, RULE_GROUPS);

type ScanOpts = NonNullable<Parameters<typeof scanPlugin>[3]>;
type Mode = "disk" | "map";

/** One golden input: how to fill its directory, and what the disk scan is told. */
interface Case {
  readonly name: string;
  readonly fill: (abs: string, h: HarnessAdapter) => void | Promise<void>;
  /** Engines that can take this input; `map` is absent where links matter. */
  readonly modes: readonly Mode[];
  /** Extra `scanPlugin` opts beyond what the fixture's own config declares. */
  readonly opts?: (abs: string, h: HarnessAdapter) => ScanOpts;
  /** The site demo passes no repo name to `scanFiles`; every other case does. */
  readonly anonymous?: boolean;
}

// ─── the parity test's helpers (scan-files.test.ts), copied: it exports none ──

/** A scan as `audit` shows it under the shipped defaults (`applyRules`). */
const shown = <S extends ScanInput>(scan: S) =>
  applyRules(RULES, RULE_GROUPS, ruleResolver(defaultSeverities(RULES)), scan);

/** Read a whole plugin dir into a repo-relative (POSIX) file map — the GitHub fetch stand-in. */
function readDirToMap(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (st.isFile()) {
        const rel = relative(root, full).split(sep).join("/");
        out[rel] = readFileSync(full, "utf-8");
      }
    }
  };
  walk(root);
  return out;
}

/** A report with its lazy detector read: JSON keeps a value, never a function. */
type Settled = Omit<ScanReport, "deadReferences"> & {
  readonly deadReferences: readonly DeadReference[];
};

const settled = (report: ScanReport): Settled => ({
  ...report,
  deadReferences: report.deadReferences(),
});

/** Sort the fs-walk-order-dependent arrays so a raw-report compare is order-robust. */
function stabilize(report: Settled): Settled {
  return {
    ...report,
    descriptionOverlaps: [...report.descriptionOverlaps].sort((a, b) =>
      `${a.a}\u0000${a.b}`.localeCompare(`${b.a}\u0000${b.b}`),
    ),
    descriptionBudgetIssues: [...report.descriptionBudgetIssues].sort((a, b) =>
      a.name.localeCompare(b.name),
    ),
  };
}

// ─── fixture builder ───────────────────────────────────────────────────────────

function write(abs: string, rel: string, body: string): void {
  mkdirSync(dirname(join(abs, rel)), { recursive: true });
  writeFileSync(join(abs, rel), body);
}

/** A link at `rel` pointing at `target` (both root-relative), spelled relatively. */
function link(abs: string, rel: string, target: string): void {
  mkdirSync(dirname(join(abs, rel)), { recursive: true });
  const spelled = relative(dirname(join(abs, rel)), join(abs, target));
  symlinkSync(spelled === "" ? "." : spelled, join(abs, rel));
}

const skillMd = (name: string, description: string): string =>
  `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n\nDo the work.\n`;

/** Where this harness reads skills; every harness has a skill surface today. */
const skillDir = (h: HarnessAdapter): string =>
  h.layout.surfaces.skill ?? "skills";

/** Every registered harness's instruction file, the first real, the rest linked to it. */
function instructionFiles(abs: string, linked: boolean): void {
  const [first, ...rest] = [
    ...new Set(ADAPTERS.map((a) => a.layout.instructionFile)),
  ];
  write(abs, first, "# Rules\n\nSee `docs/style.md` and `docs/gone.md`.\n");
  write(abs, "docs/style.md", "# Style\n");
  for (const f of rest)
    if (linked) link(abs, f, first);
    else
      write(
        abs,
        f,
        "# Rules\n\nSee `docs/style.md` and `docs/also-gone.md`.\n",
      );
}

function fillSymlinks(abs: string, h: HarnessAdapter): void {
  const s = skillDir(h);
  instructionFiles(abs, true);
  write(
    abs,
    `${s}/real/SKILL.md`,
    skillMd("real", "A skill that lives in the repo itself"),
  );
  write(abs, "docs/notes.md", "# Notes\n");
  link(abs, `${s}/real/notes.md`, "docs/notes.md");
  write(
    abs,
    "shared/linked/SKILL.md",
    skillMd("linked", "A skill folder linked in from a shared tree"),
  );
  link(abs, `${s}/linked`, "shared/linked");
  // A second directory link below the first: one hop is allowed, this is refused.
  write(
    abs,
    "shared/other/SKILL.md",
    skillMd("other", "Reachable only through a second link hop"),
  );
  link(abs, "shared/linked/nested", "shared/other");
  link(abs, `${s}/gone`, "nowhere");
  // A surface root that is a link to a directory containing the scan root.
  const command = h.layout.surfaces.command ?? "commands";
  link(abs, command, ".");
  write(abs, "unrelated/notes.md", "# not a surface\n");
}

function fillOversize(abs: string, h: HarnessAdapter): void {
  const s = skillDir(h);
  instructionFiles(abs, false);
  write(
    abs,
    `${s}/small/SKILL.md`,
    skillMd("small", "A skill with one file over the size cap"),
  );
  write(abs, `${s}/small/data.txt`, "x".repeat(256 * 1024 + 1));
  write(
    abs,
    `${s}/huge/SKILL.md`,
    skillMd("huge", "A skill file over the cap").padEnd(256 * 1024 + 1, "y"),
  );
}

function fillExcludes(abs: string, h: HarnessAdapter): void {
  const s = skillDir(h);
  instructionFiles(abs, false);
  write(
    abs,
    ".vigilesrc.json",
    JSON.stringify({ exclude: [`${s}/hidden`, "vendor"] }),
  );
  write(
    abs,
    `${s}/shown/SKILL.md`,
    skillMd("shown", "A skill the exclude list leaves alone"),
  );
  write(
    abs,
    `${s}/hidden/SKILL.md`,
    skillMd("hidden", "A skill the exclude list drops"),
  );
  write(
    abs,
    `vendor/${s}/v/SKILL.md`,
    skillMd("v", "A vendored skill under an excluded tree"),
  );
}

function fillHarnesses(abs: string): void {
  const declared = Object.fromEntries(
    ADAPTERS.map((a) => [a.name, { roots: [".ai"] }]),
  );
  write(abs, ".vigilesrc.json", JSON.stringify({ harnesses: declared }));
  instructionFiles(abs, false);
  for (const a of ADAPTERS) {
    const s = a.layout.surfaces.skill ?? "skills";
    write(
      abs,
      `${s}/own-${a.name}/SKILL.md`,
      skillMd(`own-${a.name}`, "A skill in this harness's own folder"),
    );
    write(
      abs,
      `.ai/${s}/extra-${a.name}/SKILL.md`,
      skillMd(`extra-${a.name}`, "A skill under a declared extra root"),
    );
  }
}

async function fillStamps(abs: string, h: HarnessAdapter): Promise<void> {
  const s = skillDir(h);
  instructionFiles(abs, false);
  const skill = await compileSkill(
    experimental_skill({
      name: "s",
      description: "Does the work it is given, whenever asked.",
      purity: "dangerously-unrestricted",
      body: "Do the work.",
    }),
    { basePath: abs, specFile: `${s}/s/SKILL.md.spec.ts`, dialect: h.dialect },
  );
  write(abs, `${s}/s/SKILL.md`, skill.markdown);
  write(abs, `${s}/s/SKILL.md.spec.ts`, "");
  write(
    abs,
    `${s}/t/SKILL.md`,
    `${skill.markdown.replace("name: s", "name: t")}edited\n`,
  );
  const agentDir = h.layout.surfaces.agent;
  if (agentDir === undefined) return;
  const agent = await compileAgent(
    experimental_agent({
      name: "a",
      description: "Does the work it is given.",
      purity: "bounded",
      tools: ["Read"],
      body: "Do the work.",
    }),
    { basePath: abs, specFile: `${agentDir}/a.md.spec.ts`, dialect: h.dialect },
  );
  write(abs, `${agentDir}/a.md`, agent.markdown);
  write(abs, `${agentDir}/a.md.spec.ts`, "");
  write(
    abs,
    `${agentDir}/b.md`,
    `${agent.markdown.replace("name: a", "name: b")}edited\n`,
  );
}

function fillCoverage(abs: string, h: HarnessAdapter): void {
  const s = skillDir(h);
  instructionFiles(abs, false);
  const body = (n: string) =>
    skillMd(n, `The ${n} skill, measured by a recorded run`);
  for (const n of ["alpha", "beta", "gamma", "delta"])
    write(abs, `${s}/${n}/SKILL.md`, body(n));
  write(abs, `${s}/alpha/alpha.harness.mjs`, "// runs alpha\n");
  write(abs, `${s}/beta/beta.harness.mjs`, "// runs beta\n");
  write(
    abs,
    `${s}/delta/delta.test.mjs`,
    "// a foreign runner's name: retired\n",
  );
  write(abs, `${s}/gamma/notes.harness.mjs`, "// vigiles:covers gamma\n");
  const run = (n: string, by: string, text: string) => ({
    kind: "skill",
    path: `${s}/${n}/SKILL.md`,
    name: n,
    tier: "harness",
    how: "command",
    by,
    at: "2026-11-30T00:00:00.000Z",
    sha: surfaceSha(text),
  });
  const runs = [
    run("alpha", `${s}/alpha/alpha.harness.mjs`, body("alpha")),
    run("beta", `${s}/beta/beta.harness.mjs`, "an older text"),
    run("gamma", `${s}/gamma/deleted.harness.mjs`, body("gamma")),
    run(
      "retired",
      `${s}/alpha/alpha.harness.mjs`,
      "a surface that no longer exists",
    ),
  ];
  write(
    abs,
    ".vigiles/coverage.json",
    JSON.stringify({
      v: COVERAGE_ARTIFACT_VERSION,
      generated: "2026-11-30T00:00:00.000Z",
      runs,
    }),
  );
}

function fillFolders(abs: string, h: HarnessAdapter): void {
  instructionFiles(abs, false);
  write(
    abs,
    `${skillDir(h)}/x/SKILL.md`,
    skillMd("x", "A skill beside the folder files"),
  );
  for (const f of new Set(ADAPTERS.map((a) => a.layout.instructionFile)))
    write(
      abs,
      `pkg/${f}`,
      "# Package rules\n\nSee [real](real.md) and [absent](notes/absent.md).\n",
    );
  write(abs, "pkg/real.md", "# real\n");
}

const SITE_SAMPLE = join(
  REPO_ROOT,
  "site/src/demo/__fixtures__/sample-repo.files.json",
);

function fillSite(abs: string): void {
  const files = z
    .record(z.string(), z.string())
    .parse(JSON.parse(readFileSync(SITE_SAMPLE, "utf-8")));
  for (const [rel, body] of Object.entries(files)) write(abs, rel, body);
}

const folderOpts = (abs: string, h: HarnessAdapter): ScanOpts => {
  const files = folderInstructionFiles(abs, h.layout);
  return {
    folderFiles: () => files,
    onDemand: {
      folderFiles: files,
      excludes: excludeSet(abs, []),
      limit: undefined,
    },
  };
};

const DOGFOOD = join(REPO_ROOT, "test", "dogfood");

const CASES: readonly Case[] = [
  ...readdirSync(DOGFOOD, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map(
      (e): Case => ({
        name: e.name,
        fill: (abs) => {
          cpSync(join(DOGFOOD, e.name), abs, {
            recursive: true,
            verbatimSymlinks: true,
          });
        },
        modes: ["disk", "map"],
      }),
    ),
  // `readDirToMap` follows links: a dangling one throws, one to an ancestor
  // recurses forever, and a browser map holds no links at all.
  { name: "symlinks", fill: fillSymlinks, modes: ["disk"] },
  { name: "oversize", fill: fillOversize, modes: ["disk", "map"] },
  { name: "excludes", fill: fillExcludes, modes: ["disk", "map"] },
  { name: "harnesses", fill: fillHarnesses, modes: ["disk", "map"] },
  { name: "stamps", fill: fillStamps, modes: ["disk", "map"] },
  { name: "coverage", fill: fillCoverage, modes: ["disk", "map"] },
  { name: "folder-files-off", fill: fillFolders, modes: ["disk", "map"] },
  // `scanFiles` has no folderFiles option: the map side is the -off case.
  {
    name: "folder-files-on",
    fill: fillFolders,
    modes: ["disk"],
    opts: folderOpts,
  },
  {
    name: "site-sample",
    fill: fillSite,
    modes: ["disk", "map"],
    anonymous: true,
  },
];

// ─── running a case ────────────────────────────────────────────────────────────

/** What the fixture's own `.vigilesrc.json` says, decoded as the CLI decodes it. */
function configOpts(abs: string, h: HarnessAdapter): ScanOpts {
  if (!existsSync(join(abs, ".vigilesrc.json"))) return {};
  const config = loadConfig(CONFIG, abs);
  const declared = resolveDeclaredHarnesses(abs, config.harnesses).map((d) => ({
    layout: d.adapter.layout,
    dialect: d.adapter.dialect,
    roots: d.roots,
  }));
  // The primary first, as the CLI orders it: it supplies the dialect.
  const isPrimary = (d: { layout: { name: string } }) =>
    d.layout.name === h.name;
  return {
    excludes: excludeSet(abs, config.exclude),
    harnesses: [
      ...declared.filter(isPrimary),
      ...declared.filter((d) => !isPrimary(d)),
    ],
  };
}

/** One fixture directory, filled for one harness. */
interface Row {
  readonly c: Case;
  readonly h: HarnessAdapter;
  readonly abs: string;
}

function scanOf({ c, h, abs }: Row, mode: Mode): ScanReport {
  if (mode === "map") {
    const repoName = c.anonymous === true ? undefined : basename(abs);
    return scanFiles(readDirToMap(abs), h.layout, h.dialect, repoName);
  }
  const opts = { ...configOpts(abs, h), ...c.opts?.(abs, h) };
  return scanPlugin(diskView(abs), h.layout, h.dialect, opts);
}

/** The normalized golden text for one run: the raw report and the audit it renders. */
function goldenText(row: Row, mode: Mode): string {
  const report = scanOf(row, mode);
  const value = {
    scan: stabilize(settled(report)),
    audit: buildAuditReport(shown(report), {
      harness: row.h.name,
      vigilesVersion: VERSION,
    }),
  };
  const json = JSON.stringify(value, null, 2).split(row.abs).join("<ROOT>");
  return `${json}\n`;
}

const isObject = (v: unknown): v is object =>
  typeof v === "object" && v !== null;

/** The first JSON path at which two values differ, or `null` when they agree. */
function firstDiff(a: unknown, b: unknown, path = "$"): string | null {
  if (!isObject(a) || !isObject(b)) return Object.is(a, b) ? null : path;
  if (Array.isArray(a) !== Array.isArray(b)) return path;
  const av = new Map(Object.entries(a));
  const bv = new Map(Object.entries(b));
  const keys = [...new Set([...av.keys(), ...bv.keys()])];
  const diffs = keys.map((k) =>
    firstDiff(av.get(k), bv.get(k), `${path}.${k}`),
  );
  return diffs.find((d) => d !== null) ?? null;
}

/** Where the formatted texts part, for a difference JSON cannot see (key order, layout). */
function textDiff(want: string, got: string): string {
  const gotLines = got.split("\n");
  const at = want.split("\n").findIndex((l, i) => l !== gotLines[i]);
  return `the JSON values agree; the text differs at line ${String(at + 1)}`;
}

function mismatch(file: string, want: string, got: string): string {
  const path = firstDiff(JSON.parse(want), JSON.parse(got));
  const where =
    path === null ? textDiff(want, got) : `first differing path ${path}`;
  return `scan golden ${file} moved: ${where}. Rerun with UPDATE_SCAN_GOLDEN=1 only if the change means to move it.`;
}

// ─── the suite ─────────────────────────────────────────────────────────────────

const work = makeTmpDir("scan-golden");
const ROWS: readonly Row[] = ADAPTERS.flatMap((h) =>
  CASES.map((c) => ({ h, c, abs: join(work, h.name, c.name) })),
);
const fileOf = ({ c, h }: Row, mode: Mode) =>
  `${c.name}.${h.name}.${mode}.json`;
const byText = (a: string, b: string) => a.localeCompare(b);
const EXPECTED_FILES = ROWS.flatMap((row) =>
  row.c.modes.map((m) => fileOf(row, m)),
).sort(byText);

beforeAll(async () => {
  if (UPDATE) rmSync(GOLDEN_DIR, { recursive: true, force: true });
  mkdirSync(GOLDEN_DIR, { recursive: true });
  for (const row of ROWS) {
    mkdirSync(row.abs, { recursive: true });
    await row.c.fill(row.abs, row.h);
  }
}, 120_000);

afterAll(() => {
  cleanupTmpDir(work);
});

/** One golden comparison: recompute, normalize, compare the bytes. */
function checkGolden(row: Row, mode: Mode): void {
  const file = join(GOLDEN_DIR, fileOf(row, mode));
  const got = goldenText(row, mode);
  // Guards: nothing machine-specific survives normalization (the work dir, this checkout).
  expect([got.includes(work), got.includes(REPO_ROOT)]).toEqual([false, false]);
  if (UPDATE) writeFileSync(file, got);
  const want = existsSync(file) ? readFileSync(file, "utf-8") : "{}";
  // Guards: a finding, a count, a message or an unsorted array order cannot move without a reviewed golden diff.
  if (want !== got) expect.fail(mismatch(fileOf(row, mode), want, got));
}

describe("scan output is byte-equal to the committed golden", () => {
  for (const row of ROWS)
    for (const mode of row.c.modes)
      it(
        fileOf(row, mode),
        () => {
          checkGolden(row, mode);
        },
        60_000,
      );

  it("every golden file has a case, and every case has its file", () => {
    // Guards: a deleted case leaves no orphan golden, and a new one cannot pass by having no file.
    expect(readdirSync(GOLDEN_DIR).sort(byText)).toEqual(EXPECTED_FILES);
  });
});
