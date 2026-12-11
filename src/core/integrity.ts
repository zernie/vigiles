/**
 * Integrity check: verify a compiled markdown file hasn't been hand-edited.
 *
 * Every compiled file has a SHA-256 hash in its first line:
 *   <!-- vigiles:sha256:<hash> compiled from CLAUDE.md.spec.ts -->
 *
 * If the body content's hash no longer matches what's recorded, someone
 * edited the compiled output directly. The check is one-pass and ~free.
 *
 * This is the entire freshness story now: no input fingerprinting, no
 * recompile diffing. Those responsibilities belong elsewhere:
 *
 * - Hand-edit detection → this module
 * - "Did the spec change?" → guard() rules emitting compile hooks
 * - "Are referenced linter rules / files / scripts still valid?"
 *   → enforce() / file() / cmd() catch this at compile time
 * - "Are committed compiled files actually fresh?"
 *   → CI runs `vigiles compile` then `git diff --exit-code`
 */

import { sha256short } from "./hash.js";
import { stampIntegrity, type StampIntegrity } from "./compiled-stamp.js";

// The header parser and the hand-written predicate live in a node-free leaf so
// the browser scan twin (`scan-files.ts`) can ask them without pulling
// `node:crypto` in through `./hash.js`; re-exported so every existing import
// from this module is unchanged.
import {
  splitFrontmatter,
  findIntegrityHeader,
  REQUIRE_INSTRUCTIONS_SPEC_DISABLE,
} from "./integrity-header.js";
export {
  splitFrontmatter,
  findIntegrityHeader,
  REQUIRE_INSTRUCTIONS_SPEC_DISABLE,
  instructionSpecState,
  type InstructionSpecState,
} from "./integrity-header.js";

/** Render the header in its correct position for this content. */
export function placeIntegrityHeader(
  content: string,
  hash: string,
  specFile: string,
): string {
  const stamp = `<!-- vigiles:sha256:${hash} compiled from ${specFile} -->`;
  const { head, body } = splitFrontmatter(content);
  return head ? `${head}\n${stamp}\n\n${body}` : `${stamp}\n\n${body}`;
}

/**
 * The fatal line for a compiled file whose stamp no longer matches, naming both
 * cures: recompile from the spec (the edit is lost; make it in the spec), or
 * keep the edit and eject the file to hand-written markdown.
 */
export function tamperedMessage(file: string, spec: string): string {
  // `compile` stamps the spec root-relative (`repoPath(root, spec)`), and the
  // command runs from the root, so the stamped path is used as written.
  return (
    `${file} was edited after it was compiled from ${spec}: ` +
    `make the change in the spec and run \`vigiles compile ${spec}\`, ` +
    `or keep the edit and run \`vigiles eject ${file}\` to make the file hand-written`
  );
}

/**
 * The integrity verdict of one file: unstamped (hand-written — nothing to
 * check), intact, or tampered. The union itself, so a caller cannot read an
 * unchecked file as a passing one.
 */
export function checkIntegrity(content: string): StampIntegrity {
  // One verifier for every compiled file: the same reader the scan uses for
  // compiled skills and agents, given the node hash here.
  return stampIntegrity(content, sha256short);
}

/**
 * Parse the `vigiles:sha256 … compiled from <spec>` integrity header, if the
 * file carries one. Returns the referenced spec path and the body below the
 * header; `null` when the file is plain markdown (no header).
 */
export function parseIntegrityHeader(
  content: string,
): { specFile: string; body: string } | null {
  const found = findIntegrityHeader(content);
  if (!found) return null;
  return { specFile: found.specFile, body: found.withoutHeader };
}

/**
 * "Eject" a compiled instruction file to plain, hand-owned markdown: strip the
 * integrity header so the file is no longer spec-managed, and prepend a
 * one-line `require-instructions-spec` disable marker so `vigiles lint` won't
 * ask for a spec back. Pure — the caller writes the file and removes the spec. Returns
 * `null` when there is no header to strip (nothing to eject). Idempotent: a body
 * that already carries the marker is not double-marked.
 *
 * The disable marker is added ONLY for instruction-file bodies. A compiled
 * SKILL.md / subagent body begins with YAML frontmatter (`---`) that MUST stay in
 * first position — prepending an HTML comment there would push the frontmatter
 * out of the lead block and the harness would lose the skill's name/description/
 * tools. The marker is also meaningless for those surfaces (require-instructions-
 * spec doesn't apply to them), so a frontmatter-led body is ejected as-is.
 */
export function ejectMarkdown(
  content: string,
): { markdown: string; specFile: string } | null {
  const parsed = parseIntegrityHeader(content);
  if (!parsed) return null;
  // A frontmatter-led body is a skill/agent — strip the header, add nothing.
  if (/^---\r?\n/.test(parsed.body)) {
    return { markdown: parsed.body, specFile: parsed.specFile };
  }
  // One line, nothing else: the body below it is the compiled file exactly, so
  // a file adopted by `init` comes back as the user wrote it plus this line.
  const markdown = parsed.body.startsWith(REQUIRE_INSTRUCTIONS_SPEC_DISABLE)
    ? parsed.body
    : `${REQUIRE_INSTRUCTIONS_SPEC_DISABLE}\n${parsed.body}`;
  return { markdown, specFile: parsed.specFile };
}
