/**
 * import-lines.ts — is a document NOTHING but import lines? The shape question
 * behind a redirect file (#765), answered on source lines and cross-checked by
 * the markdown parser.
 */

import { proseLines } from "./markdown.js";

/**
 * The tokens a document consists of when EVERY non-blank source line is one
 * token `isToken` accepts, else `undefined` — the shape of a redirect file
 * (`@AGENTS.md` and nothing else).
 *
 * 🔴 WHY SOURCE LINES AND NOT {@link proseLines}. The parser drops what is not
 * prose, and for this question everything it drops is content the harness
 * still loads: a fenced or indented block, a `<rules>` HTML block, frontmatter,
 * and a link reference definition (`[//]: # (never push)`, which emits no token
 * at all). Measured: `proseLines` returns `["@AGENTS.md"]` for each of those
 * files. The accepted language here is so small (a token per line, up to three
 * spaces of indent, blank lines) that the parser could only widen it — so the
 * source decides, and the parser must AGREE (same lines as prose) or the answer
 * is `undefined`, which catches an entity like `@AGENTS&#46;md` that the parser
 * decodes and the harness does not.
 */
export function importOnlyTokens(
  src: string,
  isToken: (word: string) => boolean,
): readonly string[] | undefined {
  const lines = src
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "");
  const tokens = lines.map((line) => line.trim());
  const shaped =
    tokens.length > 0 &&
    lines.every((line) => /^ {0,3}\S/.test(line)) &&
    tokens.every(isToken);
  const agreed = proseLines(src).join("\n") === tokens.join("\n");
  return shaped && agreed ? tokens : undefined;
}
