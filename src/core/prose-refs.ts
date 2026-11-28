import {
  htmlBlockTokens,
  htmlInlineChildren,
  type MarkdownRef,
  type MarkdownToken,
} from "./markdown.js";
import { proseWords, type ProseContext } from "./prose-cues.js";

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
 *
 * Each reference carries the PROSE around it ({@link ProseContext}): the words
 * of the block it sits in (a paragraph, a list item, a table row) with code
 * spans left out, the words before it in that block, and the paragraph that
 * introduces its list when that one ends in a colon. `./prose-cues.ts` reads
 * them; the block and its lead-in are the parser's, never a guess from blank
 * lines.
 */

/** A reference with the prose around it. */
export interface ProseRef extends MarkdownRef {
  readonly prose: ProseContext;
}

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
  /** The line's prose words so far, code spans left out. */
  readonly words: readonly string[];
  readonly refs: readonly LineRef[];
}

/** A reference on one line, with the line's prose words before it and in all. */
interface LineRef extends MarkdownRef {
  readonly before: readonly string[];
  readonly onLine: readonly string[];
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
): readonly LineRef[] {
  const attr = DESTINATION_ATTR[child.type];
  const dest = attr === undefined ? null : child.attrGet(attr);
  const before = walk.words;
  if (dest !== null && dest !== "")
    return [
      {
        kind: "link",
        value: writtenDestination(dest),
        line,
        before,
        onLine: [],
      },
    ];
  return child.type === "code_inline" && standsInProse(walk)
    ? [{ kind: "code", value: child.content, line, before, onLine: [] }]
    : [];
}

/** The prose words one inline child adds: a text child's, nothing for code or HTML. */
const wordsOfChild = (child: Readonly<MdToken>): readonly string[] =>
  child.type === "text" ? proseWords(child.content) : [];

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
    words: [...walk.words, ...wordsOfChild(child)],
    refs: [...walk.refs, ...refOfChild(child, walk, line)],
  };
}

/** The references one prose line makes, or none when an inline `<!-- vigiles:ignore -->` sits on it. */
function refsOnLine(text: string, line: number): readonly LineRef[] {
  const children = htmlInlineChildren(text);
  const silenced = children.some(
    (c) => c.type === "html_inline" && IGNORE_LINE_MARK.test(c.content.trim()),
  );
  if (silenced) return [];
  const walk = children.reduce<InlineWalk>((w, c) => stepInline(w, c, line), {
    depth: 0,
    quotes: 0,
    words: [],
    refs: [],
  });
  return walk.refs.map((r) => ({ ...r, onLine: walk.words }));
}

/** The prose of one block: its words, by 0-based source line, and its lead-in. */
interface Block {
  readonly start: number;
  readonly lines: readonly (readonly string[])[];
  readonly lead: readonly string[];
}

/** An inline token's prose words split by the source line they sit on. */
function wordsByLine(
  inline: Readonly<MdToken>,
  span: number,
): readonly (readonly string[])[] {
  const empty: readonly (readonly string[])[] = Array.from(
    { length: Math.max(1, span) },
    () => [],
  );
  return (inline.children ?? []).reduce(
    (acc, c) => {
      if (c.type === "softbreak" || c.type === "hardbreak")
        return { at: acc.at + 1, lines: acc.lines };
      const i = Math.min(acc.at, acc.lines.length - 1);
      const lines = acc.lines.map((l, k) =>
        k === i ? [...l, ...wordsOfChild(c)] : l,
      );
      return { at: acc.at, lines };
    },
    { at: 0, lines: empty },
  ).lines;
}

/** The words of a lead-in paragraph, when its text ends in a colon; else none. */
function leadWords(inline: Readonly<MdToken> | undefined): readonly string[] {
  const texts = (inline?.children ?? []).filter(
    (c) => c.type === "text" && c.content.trim() !== "",
  );
  const last = texts.at(-1)?.content.trimEnd() ?? "";
  return last.endsWith(":") ? texts.flatMap((c) => proseWords(c.content)) : [];
}

/**
 * The walk over the block tokens: the lead-in of every open list, the lead-in
 * of the paragraph just opened, the last inline and block token seen, the blocks.
 */
interface BlockWalk {
  readonly leads: readonly (readonly string[])[];
  readonly opened: readonly string[];
  readonly last: Readonly<MdToken> | undefined;
  readonly prev: Readonly<MdToken> | undefined;
  readonly blocks: readonly Block[];
}

/** The lead-in of a token that opens a list or a paragraph: the paragraph right before it. */
const leadBefore = (walk: BlockWalk): readonly string[] =>
  walk.prev?.type === "paragraph_close" ? leadWords(walk.last) : [];

/** A list's lead-in for the items inside it, else a lone paragraph's own. */
const leadOf = (walk: BlockWalk): readonly string[] =>
  walk.leads.at(-1) ??
  (walk.prev?.type === "paragraph_open" ? walk.opened : []);

/** The walk after a token that opens or closes a list, or opens a paragraph; `null` for any other. */
function stepContainer(
  walk: BlockWalk,
  t: Readonly<MdToken>,
): BlockWalk | null {
  if (t.type.endsWith("list_open"))
    return { ...walk, leads: [...walk.leads, leadBefore(walk)] };
  if (t.type.endsWith("list_close"))
    return { ...walk, leads: walk.leads.slice(0, -1) };
  return t.type === "paragraph_open"
    ? { ...walk, opened: leadBefore(walk) }
    : null;
}

/** The walk after one block token. */
function stepBlock(walk: BlockWalk, t: Readonly<MdToken>): BlockWalk {
  const moved = stepContainer(walk, t);
  if (moved !== null) return { ...moved, prev: t };
  if (t.type !== "inline" || t.map === null) return { ...walk, prev: t };
  const [start, end] = t.map;
  const block = {
    start,
    lines: wordsByLine(t, end - start),
    lead: leadOf(walk),
  };
  return { ...walk, prev: t, last: t, blocks: [...walk.blocks, block] };
}

/** Every block of the parse, in source order. */
const blocksOf = (tokens: readonly MdToken[]): readonly Block[] =>
  tokens.reduce<BlockWalk>(stepBlock, {
    leads: [],
    opened: [],
    last: undefined,
    prev: undefined,
    blocks: [],
  }).blocks;

/** The prose around a reference on 0-based line `i`, from the blocks that cover it. */
function contextAt(
  blocks: readonly Block[],
  i: number,
  ref: LineRef,
): ProseContext {
  const covering = blocks.filter(
    (b) => b.start <= i && i < b.start + b.lines.length,
  );
  // A table cell's inline token carries no source map: the row's own line is its block.
  if (covering.length === 0)
    return { block: ref.onLine, before: ref.before, lead: [] };
  const earlier = covering.flatMap((b) => b.lines.slice(0, i - b.start).flat());
  return {
    block: covering.flatMap((b) => b.lines.flat()),
    before: [...earlier, ...ref.before],
    lead: covering[0]?.lead ?? [],
  };
}

/** Whether the parse carries the whole-file opt-out. */
const ignoresFile = (tokens: readonly MdToken[]): boolean =>
  tokens.some(
    (t) => t.type === "html_block" && IGNORE_FILE_MARK.test(t.content.trim()),
  );

/** Every reference the prose of `src` makes, in source order (see the module header). */
export function proseRefs(src: string): readonly ProseRef[] {
  const tokens = htmlBlockTokens(src);
  if (ignoresFile(tokens)) return [];
  const skipped = nonProseLines(tokens);
  const blocks = blocksOf(tokens);
  return src.split("\n").flatMap((text, i) =>
    skipped.has(i) || (!text.includes("`") && !text.includes("]("))
      ? []
      : refsOnLine(text, i + 1).map(
          (r): ProseRef => ({
            kind: r.kind,
            value: r.value,
            line: r.line,
            prose: contextAt(blocks, i, r),
          }),
        ),
  );
}
