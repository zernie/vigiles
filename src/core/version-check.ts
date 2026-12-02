/**
 * A harness binary's version, checked against the minimum a runner needs. The
 * pure half of `HarnessRuntime.versionCheck`: each runtime supplies its own
 * minimum and cure, and the reading of the raw `--version` text is shared.
 *
 * A version is the first `major.minor.patch` triple in the raw text; it is a
 * version string, not a structured language, so a pattern is the parser.
 */

/**
 * The answer of `HarnessRuntime.versionCheck`.
 *
 * @public
 */
export type VersionCheck =
  | { readonly kind: "supported"; readonly version: string }
  | {
      readonly kind: "too-old";
      readonly version: string;
      readonly minimum: string;
      readonly cure: string;
    }
  | { readonly kind: "unparsable"; readonly raw: string };

const TRIPLE = /(\d{1,9})\.(\d{1,9})\.(\d{1,9})/;

/** The numeric triple of a version, or undefined. */
function triple(raw: string): readonly [number, number, number] | undefined {
  const m = TRIPLE.exec(raw);
  return m === null ? undefined : [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** `version >= minimum`, compared part by part as numbers. Both must parse. */
export function versionAtLeast(version: string, minimum: string): boolean {
  const v = triple(version);
  const m = triple(minimum);
  if (v === undefined || m === undefined) return false;
  const at = v.findIndex((part, i) => part !== m[i]);
  return at < 0 || v[at] > m[at];
}

/** Read the version out of `raw` and hold it to `minimum`. Pure. */
export function checkMinimumVersion(
  raw: string,
  minimum: string,
  cure: string,
): VersionCheck {
  const m = TRIPLE.exec(raw);
  if (m === null) return { kind: "unparsable", raw };
  const version = m[0];
  return versionAtLeast(version, minimum)
    ? { kind: "supported", version }
    : { kind: "too-old", version, minimum, cure };
}
