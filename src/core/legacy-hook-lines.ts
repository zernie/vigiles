/**
 * Hook lines under the testbud names, recognised by identity: the line a
 * vigiles release wrote for a hook is the line testbud plans for the same
 * hook, spelled the old way ({@link legacySpelling}). A user's line is compared
 * with it by string equality and never parsed.
 */
import { LEGACY_NAME, legacySpelling } from "./legacy-names.js";

/**
 * The lines an old release wrote, each mapped to the line testbud writes for
 * the same hook: `legacySpelling(line) → line`. `current` is the plan, as the
 * hook scan builds it for one harness. A line that does not change under the
 * rename is left out, so it is never "migrated" onto itself.
 */
export function legacyHookLines(
  current: readonly string[],
): ReadonlyMap<string, string> {
  return new Map(
    current.flatMap((line) => {
      const old = legacySpelling(line);
      return old === line ? [] : [[old, line] as const];
    }),
  );
}

/** What renaming the hook lines of one settings value did. */
export interface HookLineRename {
  /** A new value; the input is not changed. */
  readonly value: unknown;
  /** The testbud lines that replaced a vigiles-era line, in order. */
  readonly renamed: readonly string[];
  /**
   * Hook lines that still say vigiles and are not a line an old release wrote
   * for a hook this repository has: left as they are, and reported.
   */
  readonly unrecognised: readonly string[];
}

/** A plain object, for the walk below. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One `command` value: the line it becomes, and what it reports. */
function renameCommand(
  line: string,
  legacy: ReadonlyMap<string, string>,
): HookLineRename {
  const next = legacy.get(line);
  if (next !== undefined)
    return { value: next, renamed: [next], unrecognised: [] };
  return {
    value: line,
    renamed: [],
    unrecognised: line.includes(LEGACY_NAME) ? [line] : [],
  };
}

/** Several walks joined, in order. */
function joined(
  parts: readonly HookLineRename[],
  value: unknown,
): HookLineRename {
  return {
    value,
    renamed: parts.flatMap((p) => p.renamed),
    unrecognised: parts.flatMap((p) => p.unrecognised),
  };
}

/** One entry of an object: a `command` string renamed, anything else walked. */
function renameEntry(
  key: string,
  value: unknown,
  legacy: ReadonlyMap<string, string>,
): HookLineRename {
  return key === "command" && typeof value === "string"
    ? renameCommand(value, legacy)
    : renameHookLines(value, legacy);
}

/**
 * Every `command` under `hooks` replaced where it is string-equal to a key of
 * `legacy`. The walk follows arrays and objects whatever the harness nests
 * them as (`{hooks: [{command}]}` or a flat `{command}`), and reads no command.
 */
export function renameHookLines(
  hooks: unknown,
  legacy: ReadonlyMap<string, string>,
): HookLineRename {
  if (Array.isArray(hooks)) {
    const parts = hooks.map((v: unknown) => renameHookLines(v, legacy));
    return joined(
      parts,
      parts.map((p) => p.value),
    );
  }
  if (!isRecord(hooks)) return { value: hooks, renamed: [], unrecognised: [] };
  const keys = Object.keys(hooks);
  const parts = keys.map((k) => renameEntry(k, hooks[k], legacy));
  return joined(
    parts,
    Object.fromEntries(keys.map((k, i) => [k, parts[i]?.value])),
  );
}
