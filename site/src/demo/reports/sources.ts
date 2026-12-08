/**
 * Where each featured demo report comes from: one owner for a chip's identity
 * and for the exact tree its report graded. `site/scripts/bake-demos.ts` reads
 * this list to write the reports and `bake.lock.json`, and its `--check` mode
 * (run before the site's browser tests) refuses a report that no longer matches
 * it. The order is the chip order; the first is the default.
 *
 * A report is never edited by hand. To move a demo to a newer commit, change its
 * `sha` here and run `npm run bake:demos -w site`. If a pinned commit can no
 * longer be fetched (the repository was deleted or rewritten), replace or drop
 * the entry here and re-bake; editing the JSON instead is what the check refuses.
 */

/** The tree a report graded: a vendored copy in this repo, or a pinned commit of a public repository. */
export type DemoTree =
  | {
      readonly kind: "vendored";
      /** Repo-relative, under `test/dogfood/`. */
      readonly dir: string;
    }
  | {
      readonly kind: "clone";
      /** `owner/repo` on github.com. */
      readonly repo: string;
      /** The full 40-character commit SHA. */
      readonly sha: string;
    };

export interface DemoSource {
  /** The chip's id and label: `owner/repo`, or `owner/plugin` for one plugin of a monorepo. */
  readonly slug: string;
  /** The GitHub repository the bake reads the star count from, when it is not the slug. */
  readonly starRepo?: string;
  /** The report's file name in this folder. */
  readonly file: string;
  /** The directory name the tree is audited under; the report's `meta.dir` and its fix commands show it. */
  readonly name: string;
  /**
   * Passed as `--harness`, never auto-detected: a vendored plugin slice carries
   * none of its repository's harness files, so detection would fail or vary.
   */
  readonly harness: "claude-code" | "codex";
  readonly tree: DemoTree;
}

export const DEMO_SOURCES: readonly DemoSource[] = [
  {
    slug: "davila7/claude-code-templates",
    harness: "claude-code",
    file: "davila7-templates.json",
    name: "claude-code-templates",
    tree: {
      kind: "clone",
      repo: "davila7/claude-code-templates",
      sha: "77e05e435a9c49f3e7825eca64cb207d3e38c827",
    },
  },
  {
    slug: "disler/claude-code-hooks-mastery",
    harness: "claude-code",
    file: "disler-hooks-mastery.json",
    name: "claude-code-hooks-mastery",
    tree: {
      kind: "clone",
      repo: "disler/claude-code-hooks-mastery",
      sha: "052ad1cbd5aeb1ec4a1def22012d1293c6225625",
    },
  },
  {
    slug: "madappgang/frontend",
    starRepo: "MadAppGang/claude-code",
    harness: "claude-code",
    file: "madappgang-frontend.json",
    name: "frontend",
    tree: { kind: "vendored", dir: "test/dogfood/madappgang-frontend@6097ad4" },
  },
  {
    slug: "obra/superpowers",
    harness: "claude-code",
    file: "superpowers.json",
    name: "superpowers",
    tree: { kind: "vendored", dir: "test/dogfood/superpowers@6fd4507" },
  },
];

/** The tree as one string, recorded in `bake.lock.json` beside the report's hash. */
export function treeId(t: DemoTree): string {
  switch (t.kind) {
    case "vendored":
      return t.dir;
    case "clone":
      return `github.com/${t.repo}@${t.sha}`;
  }
}
