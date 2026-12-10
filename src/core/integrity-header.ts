/**
 * Where the testbud integrity header sits in a file, and whether an
 * instruction file is under a spec — the node-free half of `integrity.ts`.
 *
 * Split out (like `assert-never.ts` from `hash.ts`) so the browser scan twin
 * can read these facts without `node:crypto`; `integrity.ts` re-exports all of
 * it, so callers import from there as before.
 */

import type { InstructionKind } from "./instruction-kind.js";
import { LEGACY_NAME } from "./legacy-names.js";

/** The header's two placements, as written under one tool name. */
interface HeaderPatterns {
  /** At the very top of the file (files compiled before 2026-08-17). */
  readonly top: RegExp;
  /** Below a frontmatter block, a blank line allowed (the current placement). */
  readonly inBody: RegExp;
}

function headerPatterns(name: string): HeaderPatterns {
  const line = `<!-- ${name}:sha256:([a-f0-9]+) compiled from (.+) -->\\r?\\n\\r?\\n?`;
  return { top: new RegExp(`^${line}`), inBody: new RegExp(`^\\s*${line}`) };
}

const CURRENT_HEADER = headerPatterns("testbud");
const LEGACY_HEADER = headerPatterns(LEGACY_NAME);

/**
 * A YAML frontmatter block at the very start of a file: `---\n … \n---\n`.
 *
 * 🔴 THIS EXISTS BECAUSE THE INVARIANT WAS STATED IN THIS FILE AND VIOLATED IN ANOTHER.
 * `ejectMarkdown` (bottom of this module) has documented since it was written that a compiled
 * SKILL.md begins with frontmatter which MUST stay in first position, or "the harness would lose
 * the skill's name/description/tools". `addHash` in compile.ts prepended the integrity header to
 * every compiled file unconditionally — including those same skills.
 *
 * Measured 2026-08-17 on five real skills: after compiling, a reader anchored to `^---` finds NO
 * frontmatter at all. The header was the ENTIRE delta — body byte-identical, section order
 * untouched — so one misplaced line was the whole reason a compiled skill could not be adopted.
 *
 * The header now goes AFTER the frontmatter when there is one. Readers must ask this module where
 * the header is rather than anchoring their own regex at `^`: four call sites had independently
 * encoded "first line", and that duplication is what let the invariant drift unnoticed.
 */
const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n/;

/**
 * Split off a leading frontmatter block. `head` is `""` when the file has none, so a caller can
 * concatenate `head + body` unconditionally and get the original content back.
 */
export function splitFrontmatter(content: string): Readonly<{
  head: string;
  body: string;
}> {
  const m = FRONTMATTER_RE.exec(content);
  return m
    ? { head: m[0], body: content.slice(m[0].length) }
    : { head: "", body: content };
}

/**
 * Locate the integrity header wherever it legitimately sits — before the frontmatter (files
 * compiled before 2026-08-17) or after it (files compiled since). Returns the hash, the spec
 * path, and the content with the header removed and everything else intact.
 *
 * This is the ONLY place that knows where the header can be. Matching `/^<!-- testbud:sha256/`
 * by hand elsewhere is the bug this function exists to make unnecessary.
 */
export function findIntegrityHeader(content: string): FoundHeader | null {
  return findHeaderWith(content, CURRENT_HEADER);
}

/**
 * The header a release published under the old name (`vigiles`) wrote, found
 * the same way. Read only by `testbud migrate` and its one-line nudge: no other
 * reader accepts the old name, so a vigiles-era file is never silently trusted.
 */
export function findLegacyIntegrityHeader(content: string): FoundHeader | null {
  return findHeaderWith(content, LEGACY_HEADER);
}

/** A located integrity header. */
export type FoundHeader = Readonly<{
  hash: string;
  specFile: string;
  /** `content` minus the header, frontmatter still in place. */
  withoutHeader: string;
}>;

function findHeaderWith(
  content: string,
  { top, inBody: inBodyRe }: HeaderPatterns,
): FoundHeader | null {
  const { head, body } = splitFrontmatter(content);
  // After the frontmatter — the current placement. The leading `\s*` is load-bearing: the header
  // is written one blank line below the closing `---` for readability, so an anchor at position 0
  // of the body misses it. A test caught exactly that before it shipped.
  const inBody = body.match(inBodyRe);
  if (inBody) {
    return {
      hash: inBody[1],
      specFile: inBody[2],
      withoutHeader: head + body.replace(inBodyRe, ""),
    };
  }
  // Or at the very top, which is what a file compiled before the fix looks like. Such a file has
  // no leading frontmatter by definition — the header displaced it — so `head` is empty here.
  const atTop = content.match(top);
  if (!atTop) return null;
  return {
    hash: atTop[1],
    specFile: atTop[2],
    withoutHeader: content.replace(top, ""),
  };
}

/** The marker that tells `require-instructions-spec` a file is intentionally
 * hand-owned (no `.spec.ts` expected). */
export const REQUIRE_INSTRUCTIONS_SPEC_DISABLE =
  "<!-- testbud-disable require-instructions-spec -->";

/** The disable marker as written by hand: whitespace inside the comment varies. */
const REQUIRE_INSTRUCTIONS_SPEC_DISABLE_RE =
  /<!--\s*testbud-disable\s+require-instructions-spec\s*-->/;

/**
 * Whether an instruction file is under a spec, opted out of one, or neither.
 *
 * 🔴 THE ONE ANSWER to "is this instruction file hand-written?". `lint`'s
 * `require-instructions-spec`, `audit`'s adoption list and the scan's
 * `Instructions:` line each used to decide it with their own test — a sibling
 * spec only, a spec or a compiled header, with or without the marker — so the
 * same repo could be one hand-written file to `audit` and six to `lint`.
 *
 * - `spec-managed`: a sibling `<file>.spec.ts`, or a compiled integrity header
 *   (a multi-target file such as `AGENTS.md` compiled from `CLAUDE.md.spec.ts`
 *   has no sibling spec and is still compiled);
 * - `opted-out`: the {@link REQUIRE_INSTRUCTIONS_SPEC_DISABLE} marker — kept
 *   hand-written on purpose, and that decision is remembered;
 * - `redirect`: nothing but a pointer whose target carries the obligation
 *   (`./instruction-kind.ts`), so no spec is owed for it (#765);
 * - `hand-written`: none of these.
 *
 * The order is the precedence: a redirect someone already adopted into a spec
 * stays `spec-managed`, so the new state can only lift a demand, never move a
 * file that was under a spec.
 *
 * Pure: the caller says whether the sibling spec exists and what the file is.
 */
export type InstructionSpecState =
  | "spec-managed"
  | "opted-out"
  | "redirect"
  | "hand-written";

export function instructionSpecState(
  content: string,
  siblingSpecExists: boolean,
  kind: InstructionKind,
): InstructionSpecState {
  if (siblingSpecExists || findIntegrityHeader(content) !== null)
    return "spec-managed";
  if (REQUIRE_INSTRUCTIONS_SPEC_DISABLE_RE.test(content)) return "opted-out";
  return kind.kind === "redirect" ? "redirect" : "hand-written";
}
