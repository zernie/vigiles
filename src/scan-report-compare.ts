/**
 * What the two scan-report tests share: the golden snapshot
 * (`scan.golden.test.ts`) and the disk-and-map cases (`scan-files.test.ts`).
 * Test support, kept in one place so the two cannot drift; nothing in the
 * library imports it.
 */
import { applyRules, type FilteredScan } from "./core/apply-rules.js";
import {
  joinUnder,
  type FileView,
  type LinkTarget,
  type ViewEntry,
} from "./core/file-view.js";
import type { DeadReference } from "./core/instruction-references.js";
import {
  defaultSeverities,
  type RuleGroups,
  type RuleSpec,
  type ScanInput,
} from "./core/rule.js";
import { ruleResolver } from "./overrides.js";
import type { ScanReport } from "./scan.js";

/** A scan as `audit` shows it under the shipped defaults of `rules`. */
export const shownBy =
  (rules: readonly RuleSpec[], groups: RuleGroups) =>
  <S extends ScanInput>(scan: S): FilteredScan<S> =>
    applyRules(rules, groups, ruleResolver(defaultSeverities(rules)), scan);

/** What a walk does with one entry: a link counts as what it leads to. */
type Step = "read" | "walk" | "skip";

function linkStep(target: LinkTarget): Step {
  switch (target.kind) {
    case "file":
      return "read";
    case "dir":
      return "walk";
    case "other":
    case "dangling":
      return "skip";
  }
}

function stepOf(entry: ViewEntry): Step {
  switch (entry.kind) {
    case "file":
      return "read";
    case "dir":
      return "walk";
    case "other":
      return "skip";
    case "symlink":
      return linkStep(entry.resolved);
  }
}

type FileEntry = readonly [string, string];

function filesAt(
  view: FileView,
  rel: string,
  step: Step,
): readonly FileEntry[] {
  switch (step) {
    case "read": {
      const read = view.read(joinUnder(view.root, rel));
      return read.kind === "text" ? [[rel, read.text]] : [];
    }
    case "walk":
      return filesUnder(view, rel);
    case "skip":
      return [];
  }
}

function filesUnder(view: FileView, rel: string): readonly FileEntry[] {
  const listed = view.list(joinUnder(view.root, rel));
  if (listed.kind !== "entries") return [];
  return listed.entries.flatMap((e) =>
    filesAt(view, rel === "" ? e.name : `${rel}/${e.name}`, stepOf(e.entry)),
  );
}

/**
 * Every file under the view's root as a repo-relative (POSIX) file map, in the
 * view's listing order — the GitHub fetch stand-in.
 */
export function readDirToMap(view: FileView): Readonly<Record<string, string>> {
  return Object.fromEntries(filesUnder(view, ""));
}

/** A report with its lazy detector read: JSON keeps a value, never a function. */
export type Settled = Omit<ScanReport, "deadReferences"> & {
  readonly deadReferences: readonly DeadReference[];
};

/** The report with its dead-reference thunk read, so two reports compare what it computes. */
export const settled = (report: ScanReport): Settled => ({
  ...report,
  deadReferences: report.deadReferences(),
});

/** Sort the walk-order-dependent arrays so a raw-report compare is order-robust. */
export function stabilize(report: Settled): Settled {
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
