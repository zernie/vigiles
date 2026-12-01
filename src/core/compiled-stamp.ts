/**
 * What vigiles's own stamp says about a compiled skill or agent file — the ONE
 * reader `lint`, `audit` and the browser twin share.
 *
 * Two questions, both about a file vigiles wrote:
 *
 * - **integrity** — does the body still hash to the stamp? A hand-edit since
 *   compile makes it `tampered`; a file with no stamp is `unstamped`.
 * - **the unrestricted opt-out** — did the author declare
 *   `purity: "dangerously-unrestricted"` in the spec? Compile writes that as
 *   {@link UNRESTRICTED_MARKER} on the line right after the stamp. It counts
 *   only there, only under a stamp that verifies, and only when the spec the
 *   stamp names exists. Anyone can recompute an unkeyed hash, so this is
 *   AUTHOR-ATTESTED, not proof: it lets an author accept a risk they declared
 *   in their own spec, and it never hides a leg the file adds itself.
 *
 * Node-free: the hash and the existence check are INJECTED ({@link StampCheck}),
 * the way `existsSync` is injected into the scan, so `node:crypto` never reaches
 * the browser bundle. Spec files are only checked for existence, never run.
 */
import { findIntegrityHeader, splitFrontmatter } from "./integrity-header.js";

/** The runtime levels compile writes a purity marker for. */
const MARKED_LEVELS = ["pure", "bounded", "unrestricted"] as const;

/** The marker compile writes for a unit's declared purity level. */
export function purityMarkerFor(level: (typeof MARKED_LEVELS)[number]): string {
  return `<!-- vigiles:purity:${level} -->`;
}

/** The marker compile writes for `purity: "dangerously-unrestricted"`. */
export const UNRESTRICTED_MARKER = purityMarkerFor("unrestricted");

/**
 * A body without the purity marker compile wrote at its top. Recognised by
 * identity with one of the markers compile writes, never parsed: adoption
 * drops it so the spec's own `purity` is the only declaration.
 */
export function withoutPurityMarker(body: string): string {
  const [first = "", ...rest] = body.trimStart().split(/\r?\n/);
  const marked = MARKED_LEVELS.some(
    (level) => purityMarkerFor(level) === first,
  );
  return marked ? rest.join("\n") : body;
}

/** What a reader needs from its host to judge a stamp. */
export interface StampCheck {
  /** The stamp hash of a body (`sha256short` on disk). */
  readonly hashOf: (body: string) => string;
  /** Whether the spec a stamp names exists (`existsSync` from the repo root). */
  readonly specExists: (specFile: string) => boolean;
}

/** Whether a file still matches the stamp vigiles wrote on it. */
export type StampIntegrity =
  | { readonly kind: "unstamped" }
  | { readonly kind: "intact"; readonly specFile: string }
  | { readonly kind: "tampered"; readonly specFile: string };

/**
 * Whether a file carries the author's unrestricted opt-out. `not-declared`: no
 * marker after the stamp. `not-verified`: a marker is there, but no verified
 * stamp of an existing spec vouches for it, so it is ignored.
 */
export type UnrestrictedOptOut =
  | { readonly kind: "accepted"; readonly specFile: string }
  | { readonly kind: "not-declared" }
  | {
      readonly kind: "not-verified";
      readonly why: "unstamped" | "tampered" | "spec-missing";
    };

/** The integrity verdict for one file's stamp. */
export function stampIntegrity(
  content: string,
  hashOf: StampCheck["hashOf"],
): StampIntegrity {
  const found = findIntegrityHeader(content);
  if (found === null) return { kind: "unstamped" };
  return hashOf(found.withoutHeader) === found.hash
    ? { kind: "intact", specFile: found.specFile }
    : { kind: "tampered", specFile: found.specFile };
}

/**
 * Whether the marker sits where compile writes it: the first line of the body
 * once the stamp is taken out, which is the line right after the stamp.
 */
function markerFollowsStamp(content: string): boolean {
  const found = findIntegrityHeader(content);
  const rest = splitFrontmatter(found?.withoutHeader ?? content).body;
  return rest.split(/\r?\n/, 1)[0] === UNRESTRICTED_MARKER;
}

/** The opt-out verdict for one file. */
export function unrestrictedOptOut(
  content: string,
  check: StampCheck,
): UnrestrictedOptOut {
  if (!markerFollowsStamp(content)) return { kind: "not-declared" };
  const integrity = stampIntegrity(content, check.hashOf);
  switch (integrity.kind) {
    case "unstamped":
    case "tampered":
      return { kind: "not-verified", why: integrity.kind };
    case "intact":
      return check.specExists(integrity.specFile)
        ? { kind: "accepted", specFile: integrity.specFile }
        : { kind: "not-verified", why: "spec-missing" };
  }
}

/** Both verdicts for one compiled skill or agent file, read once. */
export interface StampReading {
  readonly integrity: StampIntegrity;
  readonly optOut: UnrestrictedOptOut;
}

/** Read a file's stamp: its integrity and the opt-out it carries. */
export function readStamp(content: string, check: StampCheck): StampReading {
  return {
    integrity: stampIntegrity(content, check.hashOf),
    optOut: unrestrictedOptOut(content, check),
  };
}
