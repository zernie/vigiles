/**
 * The paths srt write-protects in its own working directory, mirrored so that
 * testbud can protect the same paths in the caller's directory.
 *
 * testbud starts srt in a scratch directory, never in the caller's: srt makes
 * stub files for its protections wherever it starts, and a SIGKILLed run would
 * leave those stubs in the user's tree. So for a `caller-dir` run testbud walks
 * that directory itself and denies writes to each EXISTING dangerous path. An
 * absent one cannot be denied without a stub, so the run's snapshot reports
 * it if the command creates one.
 *
 * srt does not export the list or the depth, so this file keeps a copy, and
 * `srt-dangerous.test.ts` deep-equals both against srt's own dist: a new srt
 * that changes them fails that test.
 */

/** srt's `DANGEROUS_FILES`: shell and tool rc files that run code. */
export const SRT_DANGEROUS_FILES: readonly string[] = [
  ".gitconfig",
  ".gitmodules",
  ".bashrc",
  ".bash_profile",
  ".zshrc",
  ".zprofile",
  ".profile",
  ".ripgreprc",
  ".mcp.json",
];

/**
 * srt's `getDangerousDirectories()`, plus the two paths it denies inside every
 * `.git` directory. Directory names are srt's list verbatim, not a harness fact
 * of testbud's.
 */
export const SRT_DANGEROUS_DIRS: readonly string[] = [
  ".vscode",
  ".idea",
  // eslint-disable-next-line local/no-harness-names -- srt's own list, copied verbatim; the drift test pins it
  ".claude/commands",
  // eslint-disable-next-line local/no-harness-names -- srt's own list, copied verbatim; the drift test pins it
  ".claude/agents",
];

/** The two paths srt protects in every repository it finds. */
export const SRT_GIT_PATHS: readonly string[] = [".git/hooks", ".git/config"];

/**
 * srt's `DEFAULT_MANDATORY_DENY_SEARCH_DEPTH`, pinned so a test notices when
 * srt starts looking deeper than {@link DANGEROUS_HOLDER_DEPTH}.
 */
export const SRT_DENY_DEPTH = 3;

/**
 * How many folders below the scanned directory testbud looks for a folder
 * that HOLDS a dangerous name: 0 is the directory itself, so `a/b/c/.bashrc`
 * and the repository at `a/b/c` (its `.git/hooks`, `.git/config`) are both at
 * depth 3 and both covered. One count for every name, so an rc file and a
 * repository at the same folder depth are treated alike.
 *
 * testbud's own choice, and deeper than srt: srt stops at a repository one
 * folder down and an rc file two folders down. testbud denies through its own
 * `denyWrite` list, so it is not bound by srt's walk.
 */
export const DANGEROUS_HOLDER_DEPTH = 3;

/** Whether `rel`'s trailing segments are `tail`'s, compared case-blind as srt does. */
function endsWithSegments(rel: string, tail: string): boolean {
  const have = rel.toLowerCase().split("/");
  const want = tail.toLowerCase().split("/");
  return (
    have.length >= want.length &&
    want.every((seg, i) => have[have.length - want.length + i] === seg)
  );
}

/** Every multi-segment dangerous path: the directories and the git paths. */
const DANGEROUS_PATHS: readonly string[] = [
  ...SRT_DANGEROUS_DIRS,
  ...SRT_GIT_PATHS,
];

/** The most segments a dangerous name spans (`.git/hooks`: 2). */
export const MAX_DANGEROUS_SEGMENTS = Math.max(
  1,
  ...DANGEROUS_PATHS.map((d) => d.split("/").length),
);

/**
 * How many trailing segments of `rel` make up the dangerous name it ends in,
 * or 0 when it ends in none.
 */
function dangerousTail(rel: string): number {
  const name = rel.split("/").at(-1)?.toLowerCase() ?? "";
  if (SRT_DANGEROUS_FILES.includes(name)) return 1;
  const path = DANGEROUS_PATHS.find((d) => endsWithSegments(rel, d));
  return path === undefined ? 0 : path.split("/").length;
}

/**
 * Whether the entry at `rel` (relative to the scanned directory, `/`-joined)
 * is one srt would protect: a dangerous file by name, or a dangerous directory
 * or git path by its trailing segments. Over-matching only denies a write to a
 * dangerous name, so the match is deliberately loose about depth.
 */
export function isDangerousEntry(rel: string): boolean {
  return dangerousTail(rel) > 0;
}

/**
 * The depth of the folder holding the dangerous name `rel` ends in (0: the
 * scanned directory itself), or undefined when `rel` is not dangerous. The
 * number {@link DANGEROUS_HOLDER_DEPTH} bounds.
 */
export function dangerousHolderDepth(rel: string): number | undefined {
  const tail = dangerousTail(rel);
  return tail === 0 ? undefined : rel.split("/").length - tail;
}
