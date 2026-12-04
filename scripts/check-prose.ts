/**
 * Prose lint for README.md and docs/: Vale with the ai-tells style, as
 * configured in `.vale.ini`. Only error-level rules count (the ones that match a
 * token or fixed phrase); warnings are printed by `vale` itself on request.
 *
 * Grandfathering: `.vale/baseline.json` holds each file's error count. A file
 * may only go down, a file missing from it must have none, and a count that
 * went down must be written back (`--update`) so the gain cannot be lost.
 *
 *   node scripts/check-prose.ts            # the gate (in `npm run check`)
 *   node scripts/check-prose.ts --update   # rewrite the baseline after fixing prose
 *
 * The pinned Vale binary is downloaded from its GitHub release on first use,
 * checked against its published SHA-256, and kept in `.vale/bin/` (ignored by
 * git); the style is synced into `.vale/styles/` the same way.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(import.meta.dirname, "..");
const VALE_DIR = join(ROOT, ".vale");
const BASELINE = join(VALE_DIR, "baseline.json");
const TARGETS = ["README.md", "docs"];
const VERSION = "3.29.0";

/** Published SHA-256 of each release asset (vale_3.29.0_checksums.txt). */
const ASSETS: Readonly<Record<string, { file: string; sha256: string }>> = {
  "linux-x64": {
    file: `vale_${VERSION}_Linux_64-bit.tar.gz`,
    sha256: "00356ae1bacd1160aa415664f3ed0d34ce9ef5319c61d31123a97366ea1a2f64",
  },
  "linux-arm64": {
    file: `vale_${VERSION}_Linux_arm64.tar.gz`,
    sha256: "ffff63b3aaf97ca3c7e0a0c5226a8ddf7c21f21f1695e40461b0037d2189ba74",
  },
  "darwin-x64": {
    file: `vale_${VERSION}_macOS_64-bit.tar.gz`,
    sha256: "5c983d634074ea0a7a9b40e6450dff1035f2b406a3f79b130ec4cddd8ff14675",
  },
  "darwin-arm64": {
    file: `vale_${VERSION}_macOS_arm64.tar.gz`,
    sha256: "62b0eb911aa9255ad4520afa5284d0b8a27f11eea5ffe40390a1eaaca9baab73",
  },
};

/** Error counts per repo-relative file. */
export type Counts = Readonly<Record<string, number>>;

/** How the current counts compare with the baseline, file by file. */
export interface ProseVerdict {
  /** More errors than the baseline allows (a file not in it allows none). */
  readonly grew: readonly { file: string; allowed: number; now: number }[];
  /** Fewer errors than recorded, or a recorded file that is gone: the baseline is stale. */
  readonly shrank: readonly { file: string; allowed: number; now: number }[];
}

/** Compare counts with the baseline; pure, so the test drives it directly. */
export function proseVerdict(baseline: Counts, counts: Counts): ProseVerdict {
  const files = [
    ...new Set([...Object.keys(baseline), ...Object.keys(counts)]),
  ].sort();
  const rows = files.map((file) => ({
    file,
    allowed: baseline[file] ?? 0,
    now: counts[file] ?? 0,
  }));
  return {
    grew: rows.filter((r) => r.now > r.allowed),
    shrank: rows.filter((r) => r.now < r.allowed),
  };
}

/** The baseline to write: only files that still have errors, sorted. */
export function nextBaseline(counts: Counts): Counts {
  return Object.fromEntries(
    Object.entries(counts)
      .filter(([, n]) => n > 0)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

function valeBinary(): string {
  const bin = join(VALE_DIR, "bin", "vale");
  if (existsSync(bin)) {
    const version = execFileSync(bin, ["--version"], { encoding: "utf8" });
    if (version.includes(VERSION)) return bin;
  }
  const asset = ASSETS[`${process.platform}-${process.arch}`];
  if (asset === undefined) {
    throw new Error(
      `check-prose: no pinned Vale build for ${process.platform}-${process.arch}; vigiles supports macOS and Linux on x64 and arm64.`,
    );
  }
  const url = `https://github.com/errata-ai/vale/releases/download/v${VERSION}/${asset.file}`;
  const tarball = join(tmpdir(), asset.file);
  execFileSync("curl", ["-fsSL", "-o", tarball, url], { stdio: "inherit" });
  const sha = createHash("sha256").update(readFileSync(tarball)).digest("hex");
  if (sha !== asset.sha256) {
    rmSync(tarball, { force: true });
    throw new Error(
      `check-prose: ${asset.file} has SHA-256 ${sha}, expected ${asset.sha256}; refusing to run it.`,
    );
  }
  mkdirSync(join(VALE_DIR, "bin"), { recursive: true });
  execFileSync("tar", ["-xzf", tarball, "-C", join(VALE_DIR, "bin"), "vale"]);
  rmSync(tarball, { force: true });
  return bin;
}

function errorCounts(vale: string): Counts {
  if (!existsSync(join(VALE_DIR, "styles", "ai-tells"))) {
    execFileSync(vale, ["sync"], { cwd: ROOT, stdio: "inherit" });
  }
  const run = spawnSync(
    vale,
    ["--output=JSON", "--minAlertLevel=error", ...TARGETS],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  // Vale exits 1 when it found errors and 2 when it could not run.
  if (run.status !== 0 && run.status !== 1) {
    throw new Error(
      `check-prose: vale failed (exit ${String(run.status)}): ${run.stderr}`,
    );
  }
  const alerts = JSON.parse(run.stdout || "{}") as Record<string, unknown[]>;
  return Object.fromEntries(
    Object.entries(alerts).map(([file, list]) => [file, list.length]),
  );
}

function main(): void {
  const counts = errorCounts(valeBinary());
  if (process.argv.includes("--update")) {
    writeFileSync(
      BASELINE,
      `${JSON.stringify(nextBaseline(counts), null, 2)}\n`,
    );
    console.log(`✓ check-prose: wrote ${BASELINE}`);
    return;
  }
  const baseline = JSON.parse(readFileSync(BASELINE, "utf8")) as Counts;
  const { grew, shrank } = proseVerdict(baseline, counts);
  for (const r of grew) {
    console.error(
      `✗ ${r.file}: ${String(r.now)} prose errors, ${String(r.allowed)} allowed. List them: .vale/bin/vale --minAlertLevel=error ${r.file}`,
    );
  }
  for (const r of shrank) {
    console.error(
      `✗ ${r.file}: ${String(r.now)} prose errors, baseline still says ${String(r.allowed)}. Lock the gain: node scripts/check-prose.ts --update`,
    );
  }
  if (grew.length > 0 || shrank.length > 0) process.exit(1);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  console.log(
    `✓ check-prose: no file gained a prose error (${String(total)} grandfathered in ${String(Object.keys(baseline).length)} files)`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
