/**
 * The raw HTML of a markdown document, line by line, as CommonMark reads it.
 *
 * Every testbud mark is an HTML comment, so a reader of marks needs exactly
 * this: what the parser takes as HTML, and nothing it takes as code. A line
 * scanner cannot tell the two apart (#1055): it read a comment inside a list
 * item's fence, an indented block, a quote's fence, or a code span that
 * wrapped or followed an escaped backtick, as a live mark.
 */
import { htmlBlockTokens, inlineRuns } from "./markdown.js";

/**
 * `src`'s lines, one entry per source line, holding only the raw HTML that
 * CommonMark reads there: an HTML block's lines whole, and each inline HTML
 * piece (a `<!-- … -->`) on the line it sits on. Prose and code are gone.
 */
export function rawHtmlLines(src: string): readonly string[] {
  const blockRows = new Set(
    htmlBlockTokens(src).flatMap(({ type, map }) =>
      type === "html_block" && map !== null
        ? Array.from({ length: map[1] - map[0] }, (_, k) => map[0] + k)
        : [],
    ),
  );
  const inline = inlineRuns(src)
    .flat()
    .filter((p) => p.type === "html_inline");
  return src.split("\n").map((line, row) =>
    blockRows.has(row)
      ? line
      : inline
          .filter((p) => p.line === row + 1)
          .map((p) => p.content)
          .join(" "),
  );
}
