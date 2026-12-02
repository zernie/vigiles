/**
 * The world of one harness-test run, PLANNED: which paths the project and its
 * extensions may name, where each lands in the run directory, and where the
 * throwaway HOME sits. Pure: it reads no disk and runs no git; the host side
 * (`src/host/snapshot.io.ts`) carries the plan out and may refuse further
 * from what it finds there (links, submodules, filters).
 *
 * Layout of `<run>`: `project/` (the agent's cwd), `home/` (HOME, beside the
 * copy, never inside it), `ext/<n>/` (an extension that lives outside the
 * project dir). An adapter may add its own sibling dirs in `prepareWorld`.
 */
import { isAbsolute, join, relative, resolve } from "node:path";

import {
  projectSource,
  relPath,
  type Project,
  type RelPath,
} from "./project.js";
import type { WorkspaceRefusal } from "./workspace.js";

/** Where the run's pieces live. */
export interface WorldLayout {
  readonly runDir: string;
  readonly projectDir: string;
  readonly homeDir: string;
}

/** The project, with every path it names parsed. */
export type PlannedProject =
  | {
      readonly kind: "repo";
      /** Absolute work-tree dir. */
      readonly dir: string;
      readonly includeIgnored: readonly RelPath[];
      readonly overlay: readonly (readonly [RelPath, string])[];
      readonly ref?: string;
    }
  | {
      readonly kind: "fixture";
      readonly files: readonly (readonly [RelPath, string])[];
    };

/** One extension: where it comes from and where the harness loads it. */
export interface PlannedExtension {
  readonly kind: string;
  /** Absolute source dir. */
  readonly source: string;
  /** `in-project`: carried by the project copy. `own-snapshot`: copied apart. */
  readonly placement: "in-project" | "own-snapshot";
  /** The dir handed to the harness. */
  readonly loadDir: string;
  /** Ignored paths of its own work tree to carry (own snapshots only). */
  readonly includeIgnored: readonly RelPath[];
}

/** The whole plan. */
export interface WorldPlan {
  readonly layout: WorldLayout;
  readonly project: PlannedProject;
  readonly extensions: readonly PlannedExtension[];
}

/** What the planner reads. */
export interface WorldRequest {
  readonly project: Project;
  readonly extensions: readonly {
    readonly kind: string;
    readonly dir: string;
    readonly includeIgnored?: readonly string[];
  }[];
  readonly runDir: string;
}

/** A plan, or the first refusal found. */
export type WorldPlanResult =
  | { readonly kind: "plan"; readonly plan: WorldPlan }
  | { readonly kind: "refused"; readonly refusal: WorkspaceRefusal };

/** Thrown inside the planner, caught at its edge into a `refused` result. */
class Refusal extends Error {
  constructor(readonly refusal: WorkspaceRefusal) {
    super(refusal.kind);
  }
}

/** Parse `raw` as a path inside the copy, or refuse naming `field`. */
function inside(field: string, raw: string): RelPath {
  const p = relPath(raw);
  if (p === undefined)
    throw new Refusal({ kind: "path-outside-copy", field, path: raw });
  return p;
}

const all = (field: string, raws: readonly string[]): readonly RelPath[] =>
  raws.map((r) => inside(field, r));

const entries = (
  field: string,
  rec: Readonly<Record<string, string>>,
): readonly (readonly [RelPath, string])[] =>
  Object.entries(rec).map(([k, v]) => [inside(field, k), v] as const);

/** The project dir an extension may sit inside, if the project is a repo. */
function projectRoot(project: PlannedProject): string | undefined {
  return project.kind === "repo" ? project.dir : undefined;
}

/** `dir` relative to `root` when it lies inside it (or is it), else undefined. */
function under(root: string | undefined, dir: string): string | undefined {
  if (root === undefined) return undefined;
  const rel = relative(root, dir);
  return rel.startsWith("..") || isAbsolute(rel) ? undefined : rel;
}

function planProject(project: Project, base: string): PlannedProject {
  const src = projectSource(project);
  if (src.kind === "fixture")
    return { kind: "fixture", files: entries("fixture", src.files) };
  return {
    kind: "repo",
    dir: resolve(base, src.dir),
    includeIgnored: all("includeIgnored", src.includeIgnored),
    overlay: entries("overlay", src.overlay),
    ...(src.ref === undefined ? {} : { ref: src.ref }),
  };
}

interface ExtensionStep {
  readonly layout: WorldLayout;
  readonly root: string | undefined;
  readonly base: string;
}

function planExtension(
  step: ExtensionStep,
  ext: WorldRequest["extensions"][number],
  n: number,
): PlannedExtension {
  const source = resolve(step.base, ext.dir);
  const ignored = all("includeIgnored", ext.includeIgnored ?? []);
  const rel = under(step.root, source);
  const base = { kind: ext.kind, source };
  return rel === undefined
    ? {
        ...base,
        placement: "own-snapshot",
        loadDir: join(step.layout.runDir, "ext", String(n)),
        includeIgnored: ignored,
      }
    : {
        ...base,
        placement: "in-project",
        loadDir: join(step.layout.projectDir, rel),
        includeIgnored: ignored.map((p) =>
          inside("includeIgnored", join(rel, p)),
        ),
      };
}

/** An in-project extension's ignored paths join the project copy's. */
function carryIntoProject(
  project: PlannedProject,
  extensions: readonly PlannedExtension[],
): PlannedProject {
  if (project.kind !== "repo") return project;
  const carried = extensions
    .filter((e) => e.placement === "in-project")
    .flatMap((e) => e.includeIgnored);
  const includeIgnored = [...new Set([...project.includeIgnored, ...carried])];
  return { ...project, includeIgnored };
}

/**
 * Plan the world of one run. `base` resolves a relative project or extension
 * dir (the caller's cwd). The first path that leaves its copy refuses the run.
 */
export function planHarnessWorld(
  req: WorldRequest,
  base: string,
): WorldPlanResult {
  try {
    return { kind: "plan", plan: buildPlan(req, base) };
  } catch (e) {
    if (e instanceof Refusal) return { kind: "refused", refusal: e.refusal };
    throw e;
  }
}

function buildPlan(req: WorldRequest, base: string): WorldPlan {
  const layout: WorldLayout = {
    runDir: req.runDir,
    projectDir: join(req.runDir, "project"),
    homeDir: join(req.runDir, "home"),
  };
  const project = planProject(req.project, base);
  const step = { layout, root: projectRoot(project), base };
  const extensions = req.extensions.map((e, n) => planExtension(step, e, n));
  return { layout, project: carryIntoProject(project, extensions), extensions };
}
