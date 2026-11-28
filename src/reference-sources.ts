/**
 * WHICH FILES the dead-reference detector reads, and with what — assembled once
 * from what the scan already loaded, so both scan engines (`scanPlugin` on disk,
 * `scanFiles` in the browser) hand `deadReferences` the same sources
 * (one-detector-no-drift).
 *
 * The files are the ones the harness ADAPTER returned, never a file name spelled
 * here: the instruction files its chain loads (either view — this working copy's
 * and a teammate's checkout), each folder's own instruction file the harness
 * loads on demand (when the caller walked them), and the skills, subagents and
 * commands its layout classifies. A folder file under a vendored, fixture or
 * build directory is not the repository's own instruction and is not read. A surface file is reported by its real path, not the loader's
 * materialized key, so a finding opens the file the author edits.
 *
 * A skill brings two things more: its own directory, a base its paths may be
 * relative to, and the tokens `skill-resource-resolves` already reports for it,
 * which this check then leaves alone — one reference, at most one finding.
 */
import { frontmatterBody } from "./core/frontmatter-read.js";
import type { InstructionViews } from "./core/instruction-chain.js";
import type { ReferenceSource } from "./core/instruction-references.js";
import { isUnderOutputDir } from "./core/reference-shape.js";
import { FOREIGN_TREE_DIRS } from "./core/reference-walk.js";
import { relative } from "./posix-path.js";
import type { SurfaceClassifier } from "./scan-core.js";

/** A scanned skill, as far as this module reads it. */
export interface SkillWithResources {
  /** Repo-relative path of the SKILL.md. */
  readonly path: string;
  readonly resourceIssues: readonly { readonly ref: string }[];
}

/** What the sources are assembled from. */
export interface ReferenceSourceInput {
  /** The loaded surface files, keyed by the loader's canonical key. */
  readonly files: Readonly<Record<string, string>>;
  readonly cls: SurfaceClassifier;
  /** The scanned directory, absolute (the browser engine's synthetic root). */
  readonly root: string;
  /** Canonical key → absolute on-disk path, where the loader moved a file. */
  readonly sources?: Readonly<Record<string, string>>;
  /** The bounded instruction files, repo-relative path → text. */
  readonly instructionFiles: Readonly<Record<string, string>>;
  readonly views: InstructionViews;
  readonly skills: readonly SkillWithResources[];
  /**
   * Each folder's own instruction file, repo-relative path → text — what the
   * harness loads the first time the agent reads a file in that folder. Absent
   * when the caller did not walk them.
   */
  readonly folderFiles?: Readonly<Record<string, string>>;
}

/**
 * Whether a folder file sits under a build directory or another project's
 * tree: the same {@link FOREIGN_TREE_DIRS} the suffix-match walk skips.
 */
function isNotOwn(path: string): boolean {
  return (
    isUnderOutputDir(path) ||
    path
      .split("/")
      .slice(0, -1)
      .some((d) => FOREIGN_TREE_DIRS.has(d))
  );
}

/**
 * The text with its leading frontmatter blanked rather than cut, so every line
 * keeps its number: YAML is not prose, and markdown would read its closing
 * `---` as a heading underline.
 */
function bodyKeepingLines(text: string): string {
  const body = frontmatterBody(text);
  const head = text.slice(0, text.length - body.length);
  return "\n".repeat(head.split("\n").length - 1) + body;
}

/** The repo-relative path a surface file is reported at. */
function reportedPath(key: string, input: ReferenceSourceInput): string {
  const onDisk = input.sources?.[key];
  if (onDisk === undefined) return key;
  const rel = relative(input.root, onDisk);
  return rel !== "" && !rel.startsWith("..") ? rel : key;
}

/** The instruction files either view of the chain loads, each once. */
function instructionSources(
  input: ReferenceSourceInput,
): readonly ReferenceSource[] {
  const loaded = new Set(
    [...input.views.effective.loaded, ...input.views.committed.loaded].map(
      (l) => l.path,
    ),
  );
  return Object.entries(input.instructionFiles)
    .filter(([path]) => loaded.has(path))
    .map(([path, text]) => ({ path, text: bodyKeepingLines(text) }));
}

/** The folder files the launch read did not already cover, the repository's own only. */
function folderSources(
  input: ReferenceSourceInput,
): readonly ReferenceSource[] {
  return Object.entries(input.folderFiles ?? {})
    .filter(([path]) => !(path in input.instructionFiles))
    .filter(([path]) => !isNotOwn(path))
    .map(([path, text]) => ({ path, text: bodyKeepingLines(text) }));
}

/** One surface file as a source; a skill with its directory and its owned tokens. */
function surfaceSource(
  key: string,
  text: string,
  input: ReferenceSourceInput,
): ReferenceSource {
  const path = reportedPath(key, input);
  const base = { path, text: bodyKeepingLines(text) };
  if (!input.cls.isSkill(key)) return base;
  const skill = input.skills.find((s) => s.path === path);
  const slash = path.lastIndexOf("/");
  return {
    ...base,
    roots: slash === -1 ? [] : [path.slice(0, slash)],
    owned: new Set(skill?.resourceIssues.map((f) => f.ref) ?? []),
  };
}

/** Every file the dead-reference detector reads, instruction files first. */
export function referenceSources(
  input: ReferenceSourceInput,
): readonly ReferenceSource[] {
  const { cls } = input;
  const surfaces = Object.entries(input.files)
    .filter(([k]) => cls.isSkill(k) || cls.isAgent(k) || cls.isCommand(k))
    .map(([k, text]) => surfaceSource(k, text, input));
  return [...instructionSources(input), ...folderSources(input), ...surfaces];
}

/**
 * The folder files outside every nested bundle in `nested` (its directories,
 * relative to the walked root). A bundle scored in the same run reads its own
 * folder files, so the walk from the root above it must not read them again:
 * one dead link, one finding.
 */
export function outsideBundles(
  files: Readonly<Record<string, string>>,
  nested: readonly string[],
): Readonly<Record<string, string>> {
  const under = (path: string): boolean =>
    nested.some((dir) => path.startsWith(`${dir}/`));
  return Object.fromEntries(
    Object.entries(files).filter(([path]) => !under(path)),
  );
}
