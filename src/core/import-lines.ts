/**
 * import-lines.ts — is a document NOTHING but import lines? The shape question
 * behind a redirect file (#765), answered by the markdown parser alone.
 *
 * 🔴 WHY THE TOKEN STREAM, NOT THE PROSE. The prose view (`proseLines`)
 * drops what is not prose, and for this question everything it drops is text
 * the harness still loads: a fenced or indented block, a `<rules>` HTML block,
 * frontmatter, and a link reference definition (`[//]: # (never push)`), which
 * the parser consumes without emitting any token. So the check reads the block
 * tokens themselves, and three parser facts decide:
 *
 * 1. every block is a plain paragraph (a fence, list, heading, `hr`, HTML or
 *    code block refuses);
 * 2. every non-blank source line lies inside some block's line range (`map`):
 *    a line the parser swallowed without a token, like a reference
 *    definition, refuses;
 * 3. each paragraph's raw source equals its plain text: any inline markup, and
 *    an entity like `@AGENTS&#46;md` that the parser decodes and the harness
 *    does not, refuses.
 *
 * Measured against this repo's markdown-it (HTML-aware parse), 2026-12-02.
 */

import { htmlBlockTokens, type MarkdownToken } from "./markdown.js";

const PARAGRAPH = new Set(["paragraph_open", "inline", "paragraph_close"]);
const PLAIN = new Set(["text", "softbreak"]);

/** Every non-blank source line sits inside some block token's line range. */
function everyLineInABlock(
  src: string,
  tokens: readonly MarkdownToken[],
): boolean {
  const inBlock = (row: number): boolean =>
    tokens.some((t) => t.map !== null && t.map[0] <= row && row < t.map[1]);
  return src
    .split("\n")
    .every((line, row) => line.trim() === "" || inBlock(row));
}

/** The paragraph's raw source is exactly its plain text: no markup, no entity. */
function literal(inline: Readonly<MarkdownToken>): boolean {
  const kids = inline.children ?? [];
  const text = kids
    .map((k) => (k.type === "softbreak" ? "\n" : k.content))
    .join("");
  return kids.every((k) => PLAIN.has(k.type)) && text === inline.content;
}

/**
 * The lines a document consists of when it is nothing but plain paragraphs
 * whose every line is one token `isToken` accepts, else `undefined` — the
 * shape of a redirect file (`@AGENTS.md` and nothing else).
 */
export function importOnlyTokens(
  src: string,
  isToken: (word: string) => boolean,
): readonly string[] | undefined {
  const bare = src.startsWith("﻿") ? src.slice(1) : src;
  // The parser reads CRLF and a lone CR as a line break: split the same text it
  // saw, or a CR-only file is one row here and three lines to the parser.
  const body = bare.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  const tokens = htmlBlockTokens(body);
  const inlines = tokens.filter((t) => t.type === "inline");
  const words = inlines.flatMap((t) => t.content.split("\n"));
  const shaped =
    words.length > 0 &&
    tokens.every((t) => PARAGRAPH.has(t.type)) &&
    inlines.every(literal) &&
    everyLineInABlock(body, tokens);
  return shaped && words.every(isToken) ? words : undefined;
}
