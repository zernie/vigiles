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

/** srt's `DEFAULT_MANDATORY_DENY_SEARCH_DEPTH`. */
export const SRT_DENY_DEPTH = 3;

/** Whether `rel`'s trailing segments are `tail`'s, compared case-blind as srt does. */
function endsWithSegments(rel: string, tail: string): boolean {
  const have = rel.toLowerCase().split("/");
  const want = tail.toLowerCase().split("/");
  return (
    have.length >= want.length &&
    want.every((seg, i) => have[have.length - want.length + i] === seg)
  );
}

/**
 * Whether the entry at `rel` (relative to the scanned directory, `/`-joined)
 * is one srt would protect: a dangerous file by name, or a dangerous directory
 * or git path by its trailing segments. Over-matching only denies a write to a
 * dangerous name, so the match is deliberately loose about depth.
 */
export function isDangerousEntry(rel: string): boolean {
  const name = rel.split("/").at(-1)?.toLowerCase() ?? "";
  return (
    SRT_DANGEROUS_FILES.includes(name) ||
    [...SRT_DANGEROUS_DIRS, ...SRT_GIT_PATHS].some((d) =>
      endsWithSegments(rel, d),
    )
  );
}
