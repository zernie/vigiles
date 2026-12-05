/**
 * The PR-title gate: does this title, once it is the squash commit on `main`,
 * read the way the release reads it?
 *
 * It parses with the SAME parser options semantic-release uses (the
 * `conventionalcommits` preset that `.releaserc.json` names) and asks the
 * shipped commit-analyzer what release the title would cut. So the gate and the
 * release cannot disagree about a title: they are one parser. The workflow
 * (`.github/workflows/pr-title.yml`) only maps the event to `--title` and
 * `--subject` and prints what this prints.
 *
 * Usage: node scripts/check-pr-title.ts --title "<pr title>" [--subject "<single commit subject>"]
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CommitParser } from "conventional-commits-parser";
import createPreset from "conventional-changelog-conventionalcommits";
import { analyzeCommits } from "@semantic-release/commit-analyzer";

/** The commit types this repo accepts in a title; each is a type the preset reads. */
export const TYPES = [
  "feat",
  "fix",
  "docs",
  "chore",
  "refactor",
  "test",
  "perf",
  "ci",
  "build",
] as const;

/** What a merge carrying this header would release, or why it is refused. */
export type Verdict =
  | { readonly kind: "ok"; readonly release: string | null }
  | { readonly kind: "refused"; readonly reason: string };

/** Reads the commit-analyzer options `.releaserc.json` ships, so the gate uses the release's own preset. */
export function analyzerOptions(root: string): Record<string, unknown> {
  const rc = JSON.parse(
    readFileSync(join(root, ".releaserc.json"), "utf8"),
  ) as {
    plugins: unknown[];
  };
  for (const p of rc.plugins) {
    if (Array.isArray(p) && p[0] === "@semantic-release/commit-analyzer") {
      return p[1] as Record<string, unknown>;
    }
  }
  throw new Error(".releaserc.json configures no commit-analyzer options");
}

/** Judges one commit header the way the release will read it. */
export async function judge(
  header: string,
  options: Record<string, unknown>,
): Promise<Verdict> {
  const preset = await createPreset();
  const parsed = new CommitParser(preset.parser).parse(header);
  const type = parsed.type ?? "";
  if (!(TYPES as readonly string[]).includes(type)) {
    return {
      kind: "refused",
      reason: `"${header}" has no accepted type; start it with one of ${TYPES.join(", ")} (then an optional (scope), an optional !, and ": ")`,
    };
  }
  if (!parsed.subject?.trim()) {
    return {
      kind: "refused",
      reason: `"${header}" has nothing after the type`,
    };
  }
  const release = await analyzeCommits(options, {
    cwd: process.cwd(),
    env: {},
    logger: { log: () => undefined },
    commits: [{ hash: "0".repeat(40), message: header }],
  });
  return { kind: "ok", release: release ?? null };
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { title: { type: "string" }, subject: { type: "string" } },
  });
  if (values.title === undefined) {
    console.error("check-pr-title: --title is required");
    return 2;
  }
  const options = analyzerOptions(process.cwd());
  // A single-commit PR squashes under the COMMIT subject, not the PR title, so
  // both strings must pass: either one can be what lands on main.
  const headers = [
    ["PR title", values.title],
    ...(values.subject === undefined
      ? []
      : [["commit subject", values.subject]]),
  ] as const;
  let failed = false;
  for (const [label, header] of headers) {
    const verdict = await judge(header, options);
    switch (verdict.kind) {
      case "ok":
        console.log(`✓ ${label}: ships ${verdict.release ?? "no release"}`);
        break;
      case "refused":
        console.log(`::error::${label}: ${verdict.reason}`);
        failed = true;
        break;
    }
  }
  return failed ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = await main();
}
