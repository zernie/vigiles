/**
 * Every `docs/<path>.md[#anchor]` named in site/src exists in this repo.
 *
 * The site half of `scripts/doc-paths-in-code.ts`, whose scan it imports rather
 * than copies (one implementation; the root suite checks src, skills and
 * typedoc.json with it).
 *
 * ⚠️ IT RUNS SITE-SIDE ON PURPOSE (`pretest:browser`), like
 * `check-engine-aliases.ts` beside it. The `root` CI filter goes FALSE for a
 * site-only diff, so a root test reading site/src is skipped on exactly the
 * change that breaks it: #1061 added a demo path to the hero in a site-only PR,
 * merged green, and turned main red. `src/ci-path-filter.test.ts` now fails if
 * anything the root suite runs reads site/ again.
 */
import { fileURLToPath } from "node:url";
import {
  checkDocPaths,
  EXAMPLE_PATHS,
  isSource,
  walk,
} from "../../scripts/doc-paths-in-code.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * Doc paths the site shows as part of a USER's repo, not as pointers into this
 * one. Explicit, like the shared list, so a real pointer cannot hide behind a
 * pattern.
 */
const SITE_EXAMPLE_PATHS: ReadonlySet<string> = new Set([
  ...EXAMPLE_PATHS,
  // Hero.tsx: the demo finding is a CLAUDE.md importing a missing docs/conventions.md.
  "docs/conventions.md",
]);

/**
 * `site/src/demo/` is out: it fetches and grades OTHER people's repositories,
 * so the `docs/…` paths in it (and in its recorded reports) name files of those
 * repositories, not of this one.
 */
const isSiteSource = (rel: string): boolean =>
  isSource(rel) && !rel.startsWith("site/src/demo/");

const files = walk(ROOT, "site/src", isSiteSource);
const verdict = checkDocPaths(ROOT, files, SITE_EXAMPLE_PATHS);

// A scan that resolves to nothing reports a clean site forever: fail loudly.
if (verdict.pointers === 0) {
  console.error(
    `check-doc-paths: no docs/ pointer in ${String(files.length)} site/src file(s) — the layout moved and this guard is looking at nothing`,
  );
  process.exit(1);
}

const problems = [
  ...verdict.dead,
  ...verdict.liveExamples.map(
    (d) =>
      `${d} is on the example list but is a real page — it would exempt real pointers; drop it from the list`,
  ),
];
if (problems.length > 0) {
  console.error(
    `check-doc-paths: ${String(problems.length)} problem(s) with docs/ paths in site/src.\n` +
      problems.map((p) => `  ${p}`).join("\n") +
      `\n\nFix the path, or, if it shows a USER's repo rather than this one, add it to SITE_EXAMPLE_PATHS in site/scripts/check-doc-paths.ts.`,
  );
  process.exit(1);
}

console.log(
  `check-doc-paths: ${String(verdict.pointers)} docs/ pointer(s) across ${String(files.length)} site/src file(s), all resolve`,
);
