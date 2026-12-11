/**
 * The `deprecated-key-files` rule: every instruction spec that still uses the
 * deprecated `keyFiles` field. ONE detector, two readers — `lint` (this file's
 * `checkDeprecatedKeyFiles`) and `audit` (`scanPlugin`'s `deprecatedKeyFiles`)
 * both call {@link findDeprecatedKeyFiles}, so they cannot disagree.
 *
 * The decisions — what a spec's `keyFiles` costs, what the finding says — are
 * pure and live in `core/keyfiles.ts` / `core/keyfiles-source.ts`; this module
 * owns what is left: matching specs to findings and printing them. The
 * effects — walking the repository and reading files — happen in the composition root (`cli-main.ts`,
 * `specsUsingKeyFiles`) and are handed in. Migration guide:
 * docs/rules/deprecated-key-files.md.
 */
import { emitFinding } from "./lint-findings.js";
import { findKeyFilesInSpecSource } from "./core/keyfiles-source.js";
import {
  instructionFileOfSpec,
  keyFilesDeprecationMessage,
  type KeyFilesUsage,
} from "./core/keyfiles.js";
import type { RuleSeverity } from "./core/types.js";

/** One spec still using `keyFiles`, relative to the directory searched. */
export interface DeprecatedKeyFilesFinding extends KeyFilesUsage {
  readonly path: string;
}

/**
 * The detector: of the given instruction specs, the ones still using
 * `keyFiles`, sorted by path. The file walk and the reads are the caller's
 * (the composition root), so this stays free of I/O.
 */
export function findDeprecatedKeyFiles(io: {
  /** Instruction specs (`**\/*.md.spec.ts`, the glob `compile` uses), relative paths. */
  readonly specPaths: readonly string[];
  readonly read: (path: string) => string;
}): readonly DeprecatedKeyFilesFinding[] {
  return [...io.specPaths].sort().flatMap((path) => {
    const usage = findKeyFilesInSpecSource(io.read(path));
    return usage === null ? [] : [{ path, ...usage }];
  });
}

/** The lint message, naming the nested file after the spec's own target. */
const messageFor = (f: DeprecatedKeyFilesFinding): string =>
  keyFilesDeprecationMessage(f, instructionFileOfSpec(f.path));

/**
 * `lint`'s side of the rule. Runs ONCE over the repository, like the
 * context-creep ratchet: a nested bundle's spec would otherwise be
 * reported again by every bundle that encloses it. Warning by default — a
 * deprecation that gated would turn a consumer's CI red on upgrade, which the
 * one-major window exists to prevent.
 */
export function checkDeprecatedKeyFiles(opts: {
  /** Whether the rule can fire anywhere; `false` skips the walk. */
  readonly severity: RuleSeverity;
  /**
   * The severity at one spec's path — `.testbudrc.json#overrides` applied.
   * Omitted: `severity` everywhere.
   */
  readonly severityAt?: (path: string) => RuleSeverity;
  /** Called only when the rule is on. */
  readonly find: () => readonly DeprecatedKeyFilesFinding[];
  readonly silent: boolean;
  /** The id of the rule, shown on every finding line and annotation. */
  readonly rule: string;
  /** One per finding, with the spec's path relative to `root`. */
  readonly annotate: (
    level: "error" | "warning",
    message: string,
    path: string,
  ) => void;
}): { readonly issues: number; readonly errors: number } {
  const { severity } = opts;
  if (!severity) return { issues: 0, errors: 0 };
  const found = opts.find().flatMap((f) => {
    const sev = opts.severityAt ? opts.severityAt(f.path) : severity;
    return sev === false ? [] : [{ ...f, sev }];
  });
  if (!opts.silent && found.length > 0)
    console.log("\nDeprecated-key-files check:\n");
  // Silent (`--json`, `--summary`) prints nothing at all, annotations
  // included: they go to stdout and would corrupt the JSON.
  found.forEach((f) => {
    const message = messageFor(f);
    emitFinding(
      {
        rule: opts.rule,
        kind: f.sev === "error" ? "error" : "warning",
        message: `[${opts.rule}] ${f.path}: ${message}`,
      },
      { silent: opts.silent },
    );
    if (!opts.silent)
      opts.annotate(
        f.sev === "error" ? "error" : "warning",
        `[${opts.rule}] ${message}`,
        f.path,
      );
  });
  return {
    issues: found.length,
    errors: found.filter((f) => f.sev === "error").length,
  };
}
