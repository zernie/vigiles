import {
  htmlBlockTokens,
  htmlInlineChildren,
  type MarkdownRef,
  type MarkdownToken,
} from "./markdown.js";

/**
 * vigiles — the references a markdown file's PROSE makes: a link's or an
 * image's destination, and a code span that is not inside a link's text, each
 * with its 1-based line. The sibling of `markdownRefs` (`./markdown.ts`),
 * which reads every line outside a fence; this one also leaves out indented
 * code, raw HTML blocks (a `<!-- -->` comment included), blockquotes, the
 * contents of an inline HTML comment, and a code span inside a double-quoted
 * phrase ("`scripts/check.sh` fails on Y"), which is an example sentence, not
 * a pointer. The parser decides each of those, never
 * a test over the characters of a line.
 *
 * It walks the HTML-aware parse `./markdown.ts` already builds for
 * `proseLines` — raw HTML on, so a comment is a token rather than paragraph
 * text. That parser percent-encodes a link destination on the way in (a
 * space, a non-ASCII name), so a destination is decoded back to what the
 * author wrote.
 *
 * Two opt-outs, both HTML comments the parser recognises: a block
 * `<!-- vigiles:ignore-file -->` silences the whole file, and an inline
 * `<!-- vigiles:ignore -->` silences the line it is on — the markers
 * `refs.ts` and `doc-refs.ts` already read. A marker quoted inside a code span
 * is code, so it silences nothing.
 *
 * Like `markdownRefs`, inline content is parsed ONE LINE AT A TIME so each
 * reference keeps its own line number; a link split across two source lines,
 * and a reference-style link (`[x][id]` with `[id]: path` elsewhere), are not
 * recovered.
 */

type MdToken = MarkdownToken;

/**
 * Block tokens whose lines are not the author's prose: code (fenced and
 * indented), raw HTML, and a blockquote, which quotes someone else's text
 * rather than pointing at a file of this repository.
 */
const NOT_PROSE_BLOCKS: ReadonlySet<string> = new Set([
  "fence",
  "code_block",
  "html_block",
  "blockquote_open",
]);

/** Which attribute carries the destination, per inline token type. */
const DESTINATION_ATTR: Readonly<Record<string, string | undefined>> = {
  link_open: "href",
  image: "src",
};

/** A whole-file opt-out, written as its own HTML block. */
const IGNORE_FILE_MARK = /^<!--\s*vigiles:ignore-file\s*-->$/;
/** A one-line opt-out, written as an inline comment on the line it silences. */
const IGNORE_LINE_MARK = /^<!--\s*vigiles:ignore\s*-->$/;

/** The 0-based source lines the non-prose blocks cover. */
function nonProseLines(tokens: readonly MdToken[]): ReadonlySet<number> {
  return new Set(
    tokens.flatMap((t) => {
      if (!NOT_PROSE_BLOCKS.has(t.type) || t.map === null) return [];
      const [start, end] = t.map;
      return Array.from({ length: end - start }, (_, k) => start + k);
    }),
  );
}

/** A destination as the author wrote it; a malformed escape stays as it came. */
function writtenDestination(href: string): string {
  try {
    return decodeURI(href);
  } catch {
    return href;
  }
}

/** One step of the walk over a line's inline children. */
interface InlineWalk {
  /** How deep inside a link's text the walk is: a code span there is display. */
  readonly depth: number;
  /** How many double quotes the line's text has opened so far: odd means inside a quotation. */
  readonly quotes: number;
  readonly refs: readonly MarkdownRef[];
}

/** The double quotes a text child carries, straight and curly. */
const quotesIn = (child: Readonly<MdToken>): number =>
  child.type === "text"
    ? (child.content.match(/["\u201C\u201D]/g) ?? []).length
    : 0;

/** A code span here is the author's own prose: not a link's text, not inside a quotation. */
const standsInProse = (walk: InlineWalk): boolean =>
  walk.depth === 0 && walk.quotes % 2 === 0;

/** The reference one inline child makes, if any. */
function refOfChild(
  child: Readonly<MdToken>,
  walk: InlineWalk,
  line: number,
): readonly MarkdownRef[] {
  const attr = DESTINATION_ATTR[child.type];
  const dest = attr === undefined ? null : child.attrGet(attr);
  if (dest !== null && dest !== "")
    return [{ kind: "link", value: writtenDestination(dest), line }];
  return child.type === "code_inline" && standsInProse(walk)
    ? [{ kind: "code", value: child.content, line }]
    : [];
}

/** The walk after one child: `link_open`/`link_close` move the depth; any child may add a reference. */
function stepInline(
  walk: InlineWalk,
  child: Readonly<MdToken>,
  line: number,
): InlineWalk {
  const opens = child.type === "link_open" ? 1 : 0;
  const closes = child.type === "link_close" ? 1 : 0;
  return {
    depth: walk.depth + opens - closes,
    quotes: walk.quotes + quotesIn(child),
    refs: [...walk.refs, ...refOfChild(child, walk, line)],
  };
}

/** The references one prose line makes, or none when an inline `<!-- vigiles:ignore -->` sits on it. */
function refsOnLine(text: string, line: number): readonly MarkdownRef[] {
  const children = htmlInlineChildren(text);
  const silenced = children.some(
    (c) => c.type === "html_inline" && IGNORE_LINE_MARK.test(c.content.trim()),
  );
  if (silenced) return [];
  return children.reduce<InlineWalk>((w, c) => stepInline(w, c, line), {
    depth: 0,
    quotes: 0,
    refs: [],
  }).refs;
}

/** Whether the parse carries the whole-file opt-out. */
const ignoresFile = (tokens: readonly MdToken[]): boolean =>
  tokens.some(
    (t) => t.type === "html_block" && IGNORE_FILE_MARK.test(t.content.trim()),
  );

/** Every reference the prose of `src` makes, in source order (see the module header). */
export function proseRefs(src: string): readonly MarkdownRef[] {
  const tokens = htmlBlockTokens(src);
  if (ignoresFile(tokens)) return [];
  const skipped = nonProseLines(tokens);
  return src
    .split("\n")
    .flatMap((text, i) =>
      skipped.has(i) || (!text.includes("`") && !text.includes("]("))
        ? []
        : refsOnLine(text, i + 1),
    );
}
