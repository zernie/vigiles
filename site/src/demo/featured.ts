/**
 * The featured example repos: real audit reports, baked at pinned trees. Read by
 * the landing demo (the one-tap examples) and by the /report page (a featured
 * slug opens its baked report, so the page shows what the demo showed).
 */
import type { AuditReport } from "@vigiles/report-view";
// Real audit reports, printed by the actual `vigiles audit --json` at the trees
// `DEMO_SOURCES` pins and baked by `site/scripts/bake-demos.ts` — the INSTANT
// one-tap examples. They render through the SAME @vigiles/report-view component a
// live typed run does, so a featured report and a repo you type are
// indistinguishable in authority. A report is never edited by hand: the check
// before the site's tests refuses one that differs from what was baked.
import { DEMO_SOURCES } from "@/demo/reports/sources";
import STARS from "@/demo/reports/stars.json";

const BAKED = import.meta.glob<AuditReport>("/src/demo/reports/*.json", {
  eager: true,
  import: "default",
});

export type Featured = {
  slug: string;
  report: AuditReport;
  /** The repo's GitHub star count as the bake read it, and that date; absent
   *  when no bake could reach GitHub. The page never fetches it. */
  stars?: StarCount;
};

/** One `stars.json` entry, written by `site/scripts/bake-demos.ts`. */
export type StarCount = {
  readonly stars: number;
  readonly at: string;
  readonly via: string;
};

const STAR_COUNTS: Partial<Record<string, StarCount>> = STARS;

// A low-to-high scale on repos people recognize, in `DEMO_SOURCES` order — so the
// default shows vigiles CATCHING something (not a wall of A's that reads as
// "everything's fine"), and the last proves a high grade is earnable.
export const FEATURED: Featured[] = DEMO_SOURCES.map((s) => {
  const report = BAKED[`/src/demo/reports/${s.file}`];
  if (report === undefined) {
    throw new Error(
      `DemoAudit: no baked report ${s.file} — run npm run bake:demos -w site`,
    );
  }
  return { slug: s.slug, report, stars: STAR_COUNTS[s.slug] };
});
