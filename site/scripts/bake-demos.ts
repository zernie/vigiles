/**
 * Bake the site's featured demo reports (`site/src/demo/reports/*.json`) from the
 * real CLI, at the trees `site/src/demo/reports/sources.ts` pins, and record each
 * report's hash in `bake.lock.json`. A report is what `testbud audit <dir> --json`
 * printed, after prettier, minus `meta.host`: that field describes the machine
 * that ran the bake (is a sandbox installed here?), not the tree, so keeping it
 * would make every report differ between a laptop and CI. Nothing else is edited.
 *
 *   npm run bake:demos -w site             re-bake every demo (network for pinned commits)
 *   npm run bake:demos -w site -- <slug>   re-bake one
 *   tsx scripts/bake-demos.ts --check      offline; run before the browser tests in CI
 *
 * Run a bake after `npm run build` at the repo root, when a demo moves to a new
 * commit, or when `--check` says a report is stale (a schema bump, a scoring change).
 * `--check` re-bakes the vendored demos and compares bytes; a pinned-commit demo it
 * can only hold to its lock (hash + commit), so a scoring change that leaves its
 * schema alone shows up there only when someone re-bakes it.
 *
 * Every tree is audited as `<tmp>/<name>` from `<tmp>`, so the report's `meta.dir`
 * and fix commands read the same on every machine. The audit is a read: without
 * the consent prompt (`--json` never asks) it runs no code from the tree.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { format } from "prettier";
import { z } from "zod";
import {
  DEMO_SOURCES,
  treeId,
  type DemoSource,
} from "../src/demo/reports/sources.ts";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..", "..");
const REPORTS = join(here, "..", "src", "demo", "reports");
const LOCK_FILE = "bake.lock.json";
/** Each example's GitHub star count and the day it was read; the page shows it and never fetches. */
const STARS_FILE = "stars.json";
const CLI = join(ROOT, "dist", "cli.js");
/** A pinned commit is checked out whole; davila7 measured 229 MB on 2026-12-06. */
const CLONE_FREE_BYTES = 1024 ** 3;

/** Everything a bake reads besides the CLI itself: a change to any of it needs a re-bake. */
const Inputs = z.object({
  tree: z.string(),
  name: z.string(),
  harness: z.string(),
});
type Inputs = z.infer<typeof Inputs>;
const LockEntry = Inputs.extend({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
type Lock = Record<string, z.infer<typeof LockEntry>>;

function inputsOf(src: DemoSource): Inputs {
  return { tree: treeId(src.tree), name: src.name, harness: src.harness };
}

function describe(i: Inputs): string {
  return `${i.tree} as ${i.name} --harness=${i.harness}`;
}

/** Where a count was read: GitHub's API, or ungh.cc, a public mirror of it, when GitHub refuses. */
const STAR_SOURCES = ["api.github.com", "ungh.cc"] as const;
type StarSource = (typeof STAR_SOURCES)[number];
const StarCount = z.object({
  stars: z.number().int().nonnegative(),
  at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  via: z.enum(STAR_SOURCES),
});
const Stars = z.record(z.string(), StarCount);
type Stars = z.infer<typeof Stars>;

function readStars(): Stars {
  const path = join(REPORTS, STARS_FILE);
  return existsSync(path)
    ? Stars.parse(JSON.parse(readFileSync(path, "utf-8")))
    : {};
}

/** Why a star count could not be read — each a different fix. */
type StarMiss =
  | { k: "http"; status: number }
  | { k: "network"; message: string }
  | { k: "shape" };

type StarRead = { ok: true; stars: number } | { ok: false; miss: StarMiss };

/** GET `url` and read a star count out of its JSON with `shape`. */
async function readJsonCount(
  url: string,
  headers: Record<string, string>,
  shape: z.ZodType<number>,
): Promise<StarRead> {
  try {
    const res = await fetch(url, { headers });
    if (!res.ok) return { ok: false, miss: { k: "http", status: res.status } };
    const body = shape.safeParse(await res.json());
    return body.success
      ? { ok: true, stars: body.data }
      : { ok: false, miss: { k: "shape" } };
  } catch (e) {
    return {
      ok: false,
      miss: {
        k: "network",
        message: e instanceof Error ? e.message : String(e),
      },
    };
  }
}

const COUNT = z.number().int().nonnegative();

/** Read `repo`'s star count from one source; `GITHUB_TOKEN` lifts GitHub's anonymous limit. */
function readFrom(source: StarSource, repo: string): Promise<StarRead> {
  switch (source) {
    case "api.github.com": {
      const token = process.env.GITHUB_TOKEN;
      return readJsonCount(
        `https://api.github.com/repos/${repo}`,
        {
          Accept: "application/vnd.github+json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        z
          .object({ stargazers_count: COUNT })
          .transform((b) => b.stargazers_count),
      );
    }
    case "ungh.cc":
      return readJsonCount(
        `https://ungh.cc/repos/${repo}`,
        {},
        z
          .object({ repo: z.object({ stars: COUNT }) })
          .transform((b) => b.repo.stars),
      );
  }
}

function describeMiss(m: StarMiss): string {
  switch (m.k) {
    case "http":
      return `GitHub answered ${String(m.status)}${m.status === 403 || m.status === 429 ? " (rate limit or blocked: set GITHUB_TOKEN)" : ""}`;
    case "network":
      return `GitHub unreachable: ${m.message}`;
    case "shape":
      return "GitHub's answer had no star count";
  }
}

/** Refresh the star counts of `chosen`; a failed read keeps the previous count, loudly. */
async function bakeStars(chosen: readonly DemoSource[]): Promise<void> {
  const stars = readStars();
  const today = new Date().toISOString().slice(0, 10);
  for (const src of chosen) {
    const repo = src.starRepo ?? src.slug;
    const misses: string[] = [];
    let read = false;
    for (const via of STAR_SOURCES) {
      const got = await readFrom(via, repo);
      if (got.ok) {
        stars[src.slug] = { stars: got.stars, at: today, via };
        read = true;
        break;
      }
      misses.push(`${via}: ${describeMiss(got.miss)}`);
    }
    if (read) continue;
    const kept = stars[src.slug];
    console.warn(
      `bake-demos: WARNING ${src.slug}: star count of ${repo} not read (${misses.join("; ")}); ${kept ? `keeping ${String(kept.stars)} from ${kept.at}` : "the page shows none"}`,
    );
  }
  const sorted = Object.fromEntries(
    Object.entries(stars).sort(([a], [b]) => a.localeCompare(b)),
  );
  writeFileSync(
    join(REPORTS, STARS_FILE),
    await format(JSON.stringify(sorted), { parser: "json" }),
  );
}

/** The tmp dir of the bake in flight, removed on Ctrl-C or SIGTERM as well as by `finally`. */
let inFlight: string | undefined;
for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const) {
  process.on(signal, () => {
    if (inFlight !== undefined)
      rmSync(inFlight, { recursive: true, force: true });
    process.exit(code);
  });
}

/** Every string value in a parsed JSON document. */
function stringsIn(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.flatMap(stringsIn);
  if (v !== null && typeof v === "object")
    return Object.values(v).flatMap(stringsIn);
  return [];
}

/** The part of a report `--check` reads; the rest is compared as bytes or by hash. */
const StoredReport = z.object({
  meta: z.object({ schemaVersion: z.number() }),
  score: z.object({
    overall: z.number(),
    cap: z.object({ summed: z.number(), at: z.number() }).optional(),
    categories: z.array(
      z.object({
        key: z.string(),
        score: z.number().nullable(),
        advisory: z.boolean().optional(),
      }),
    ),
  }),
});

function sh(cmd: string, args: readonly string[], cwd: string): string {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: "utf-8",
    maxBuffer: 1 << 28,
  });
  if (r.status !== 0) {
    throw new Error(
      `${cmd} ${args.join(" ")} exited ${r.status}: ${r.stderr.trim()}`,
    );
  }
  return r.stdout;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Put the tree at `<tmp>/<name>`. */
function materialise(src: DemoSource, tmp: string): void {
  const dest = join(tmp, src.name);
  const t = src.tree;
  switch (t.kind) {
    case "vendored":
      cpSync(join(ROOT, t.dir), dest, {
        recursive: true,
        verbatimSymlinks: true,
      });
      return;
    case "clone": {
      const fs = statfsSync(tmp);
      const free = fs.bavail * fs.bsize;
      if (free < CLONE_FREE_BYTES) {
        throw new Error(
          `${src.slug}: ${Math.round(free / 1024 ** 2)} MB free in ${tmpdir()}, a checkout needs ~1 GB — free space or point TMPDIR elsewhere`,
        );
      }
      sh(
        "git",
        [
          "clone",
          "--quiet",
          "--filter=blob:none",
          "--no-checkout",
          `https://github.com/${t.repo}.git`,
          dest,
        ],
        tmp,
      );
      sh(
        "git",
        ["-c", "advice.detachedHead=false", "checkout", "--quiet", t.sha],
        dest,
      );
      const head = sh("git", ["rev-parse", "HEAD"], dest).trim();
      if (head !== t.sha)
        throw new Error(`${src.slug}: checked out ${head}, pinned ${t.sha}`);
      return;
    }
  }
}

/** The CLI's JSON without `meta.host`, the baking machine's state (see the header). */
function withoutHost(out: string): string {
  const report = z
    .object({ meta: z.record(z.string(), z.unknown()) })
    .passthrough()
    .parse(JSON.parse(out));
  const meta = Object.fromEntries(
    Object.entries(report.meta).filter(([key]) => key !== "host"),
  );
  return JSON.stringify({ ...report, meta }, null, 2);
}

/** The report text exactly as it is committed: the CLI's JSON, minus the host, through prettier. */
async function bake(src: DemoSource): Promise<string> {
  const tmp = mkdtempSync(join(tmpdir(), "testbud-bake-"));
  inFlight = tmp;
  try {
    materialise(src, tmp);
    const out = sh(
      process.execPath,
      [CLI, "audit", src.name, `--harness=${src.harness}`, "--json"],
      tmp,
    );
    // Decoded values, not the raw text: JSON escapes a backslash or a quote in a path.
    const local = [tmp, realpathSync(tmp), ROOT];
    const leak = stringsIn(JSON.parse(out)).find((v) =>
      local.some((p) => v.includes(p)),
    );
    if (leak !== undefined)
      throw new Error(`${src.slug}: the report contains a local path: ${leak}`);
    return await format(withoutHost(out), { parser: "json" });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    inFlight = undefined;
  }
}

/**
 * The lock's well-formed entries. An entry in an older or broken shape is left
 * out, so `--check` reports its report as not baked and a bake rewrites it.
 */
function readLock(): Lock {
  const path = join(REPORTS, LOCK_FILE);
  if (!existsSync(path)) return {};
  const raw = z
    .record(z.string(), z.unknown())
    .parse(JSON.parse(readFileSync(path, "utf-8")));
  return Object.fromEntries(
    Object.entries(raw).flatMap(([file, entry]) => {
      const e = LockEntry.safeParse(entry);
      return e.success ? [[file, e.data] as const] : [];
    }),
  );
}

async function writeLock(lock: Lock): Promise<void> {
  const sorted = Object.fromEntries(
    Object.entries(lock).sort(([a], [b]) => a.localeCompare(b)),
  );
  writeFileSync(
    join(REPORTS, LOCK_FILE),
    await format(JSON.stringify(sorted), { parser: "json" }),
  );
}

/** A vendored demo is re-baked offline and compared byte for byte. */
async function rebakeDiffers(
  src: DemoSource,
  committed: string,
): Promise<string[]> {
  try {
    return (await bake(src)) === committed
      ? []
      : [
          `${src.file}: today's CLI prints a different report for ${treeId(src.tree)} — ${REBAKE}`,
        ];
  } catch (e) {
    return [
      `${src.file}: could not re-bake — ${e instanceof Error ? e.message : String(e)}`,
    ];
  }
}

const REBAKE =
  "re-bake it with `npm run bake:demos -w site` (never edit the JSON)";

/** Every way the committed demos disagree with sources.ts, the lock or today's engine. */
async function problems(): Promise<string[]> {
  const { AUDIT_SCHEMA_VERSION } = await import(
    pathToFileURL(join(ROOT, "dist", "audit-report.js")).href
  );
  const { ringsAddUp } = await import(
    pathToFileURL(join(ROOT, "dist", "audit-score.js")).href
  );
  const lock = readLock();
  const out: string[] = [];

  const onDisk = readdirSync(REPORTS).filter(
    (f) => f.endsWith(".json") && f !== LOCK_FILE && f !== STARS_FILE,
  );
  const declared = new Set(DEMO_SOURCES.map((s) => s.file));
  for (const f of onDisk) {
    if (!declared.has(f))
      out.push(`${f}: no entry in sources.ts — add one or delete the file`);
  }
  const starred = Stars.safeParse(
    existsSync(join(REPORTS, STARS_FILE))
      ? JSON.parse(readFileSync(join(REPORTS, STARS_FILE), "utf-8"))
      : {},
  );
  if (!starred.success) {
    out.push(`${STARS_FILE}: not { slug: { stars, at } } — ${REBAKE}`);
  } else {
    const slugs = new Set(DEMO_SOURCES.map((s) => s.slug));
    for (const slug of Object.keys(starred.data)) {
      if (!slugs.has(slug))
        out.push(
          `${STARS_FILE}: ${slug} has no entry in sources.ts — ${REBAKE}`,
        );
    }
  }
  for (const f of Object.keys(lock)) {
    if (!declared.has(f))
      out.push(`${LOCK_FILE}: ${f} has no entry in sources.ts — re-bake`);
  }

  for (const src of DEMO_SOURCES) {
    const path = join(REPORTS, src.file);
    if (!existsSync(path)) {
      out.push(`${src.file}: missing — ${REBAKE}`);
      continue;
    }
    const text = readFileSync(path, "utf-8");
    const report = StoredReport.parse(JSON.parse(text));
    if (report.meta.schemaVersion !== AUDIT_SCHEMA_VERSION) {
      out.push(
        `${src.file}: schemaVersion ${report.meta.schemaVersion}, the engine writes ${AUDIT_SCHEMA_VERSION} — ${REBAKE}`,
      );
    }
    if (!ringsAddUp(report.score)) {
      out.push(
        `${src.file}: the graded rings do not add up to the grade — ${REBAKE}`,
      );
    }
    const entry = lock[src.file];
    const want = inputsOf(src);
    if (
      entry === undefined ||
      entry.tree !== want.tree ||
      entry.name !== want.name ||
      entry.harness !== want.harness
    ) {
      out.push(`${src.file}: not baked at ${describe(want)} — ${REBAKE}`);
    } else if (entry.sha256 !== sha256(text)) {
      out.push(`${src.file}: differs from what was baked — ${REBAKE}`);
    }
    if (src.tree.kind === "vendored")
      out.push(...(await rebakeDiffers(src, text)));
  }
  return out;
}

async function main(args: readonly string[]): Promise<number> {
  if (!existsSync(CLI)) {
    console.error(
      "bake-demos: dist/cli.js is missing — run `npm run build` at the repo root first",
    );
    return 1;
  }
  if (args.includes("--check")) {
    const found = await problems();
    for (const p of found) console.error(`bake-demos: ${p}`);
    if (found.length === 0)
      console.log(
        `bake-demos: ${DEMO_SOURCES.length} demo reports match their sources`,
      );
    return found.length === 0 ? 0 : 1;
  }
  const unknown = args.filter((a) => !DEMO_SOURCES.some((s) => s.slug === a));
  if (unknown.length > 0) {
    console.error(
      `bake-demos: unknown slug ${unknown.join(", ")} — one of ${DEMO_SOURCES.map((s) => s.slug).join(", ")}`,
    );
    return 1;
  }
  const chosen =
    args.length === 0
      ? DEMO_SOURCES
      : DEMO_SOURCES.filter((s) => args.includes(s.slug));
  const lock = readLock();
  for (const src of chosen) {
    const text = await bake(src);
    writeFileSync(join(REPORTS, src.file), text);
    lock[src.file] = { ...inputsOf(src), sha256: sha256(text) };
    console.log(`bake-demos: ${src.file} ← ${describe(inputsOf(src))}`);
  }
  await writeLock(lock);
  await bakeStars(chosen);
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
