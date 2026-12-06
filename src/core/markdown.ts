import { createRequire } from "node:module";
// ES module: `require` does not exist; this one keeps the lazy, synchronous loads.
const require = createRequire(import.meta.url); /**
 * vigiles — the ONE markdown-structure helper.
 *
 * Every place that needs to know "is this source line inside a fenced code
 * block?" routes through here, so no detector hand-rolls a fence toggle again.
 * The naive `inFence = !inFence` toggle (copy-pasted across five detectors
 * before this) is WRONG on nested / unbalanced fences: a 4-backtick block
 * containing a bare ``` line mis-toggles, and a `##` inside the block leaks out
 * as a real heading (demonstrated against `adopt`'s block splitter). Backed by
 * markdown-it (CommonMark) — the same "use the real parser, not regex"
 * discipline this repo already applies to Bash (mvdan-sh), code (ast-grep),
 * YAML (js-yaml), and TOML (@iarna/toml). Markdown was the one structured format
 * still parsed by hand.
 *
 * Node-free by construction: markdown-it is pure JS with no node builtins, so
 * this bundles clean in the browser scan engine (reached via skill-resources).
 */
/**
 * 🔴 `markdown-it` IS REQUIRED LAZILY, AND THAT IS A MEASUREMENT, NOT A STYLE.
 * The same wrapper is in `core/settings-codec.ts` with the reason recorded: a
 * top-level import puts the parser into the module graph of every HOOK
 * DECISION, because the hook runtime reaches the adapter registry and from
 * there a layout. This module became reachable that way on 2026-09-21 when
 * `PluginLayout.instructionChain` landed — measured by
 * `src/hook-runtime-graph.test.ts`: the react graph went from 37 modules to 92
 * with an eager import, and that test now names `markdown-it` so the regression
 * cannot come back unnamed. `tsc` lowers this to CommonJS, so the `require`
 * genuinely does not run until a parse is asked for.
 *
 * Each parser is built on FIRST USE and kept: construction is not free, and
 * `parse()` is stateless across calls, so one instance per configuration is
 * both correct and what the eager version did.
 */
type MarkdownItCtor = typeof import("markdown-it").default;
type MarkdownItParser = InstanceType<MarkdownItCtor>;
const MarkdownIt = (): MarkdownItCtor =>
  require("markdown-it") as MarkdownItCtor;

// One reusable parser; parse() is stateless across calls.
let mdCached: MarkdownItParser | null = null;
const md = (): MarkdownItParser => (mdCached ??= new (MarkdownIt())());

/**
 * A SECOND parser, used only by {@link markdownRefs}, with link handling turned
 * down to "report exactly what the author wrote":
 *
 * - `normalizeLink` is neutered because the default percent-ENCODES the
 *   destination. A detector downstream reads `%NN` as the signature of a URL or
 *   of a documentation example about escaping spaces, and skips it; letting
 *   markdown-it encode on the way in would manufacture that signature for any
 *   destination holding a space or a non-ASCII character.
 * - `validateLink` is opened because the default silently REFUSES to build a
 *   link token for schemes it distrusts (`javascript:`, `data:`), which would
 *   turn "a destination this tool declines to resolve" into "no destination at
 *   all". Skipping by scheme is the caller's job and it already does it.
 */
let mdRefsCached: MarkdownItParser | null = null;
const mdRefs = (): MarkdownItParser => {
  if (mdRefsCached === null) {
    const parser = new (MarkdownIt())();
    parser.normalizeLink = (url: string): string => url;
    parser.validateLink = (): boolean => true;
    mdRefsCached = parser;
  }
  return mdRefsCached;
};

/**
 * A boolean per source line (0-based): `true` when the line lies inside a fenced
 * code block (` ``` ` or `~~~`), the delimiter lines included — matching the
 * scope of the hand-rolled `FENCE` regexes this replaces. Indented code blocks
 * are deliberately NOT flagged, to preserve the prior detectors' behavior (they
 * only ever recognized fenced blocks). Correct on nested and unbalanced fences,
 * which the naive toggle was not.
 *
 * Pass the SAME string the caller iterates with `.split("\n")` so the returned
 * indices line up 1:1 with the caller's line array.
 */
export function fencedLineFlags(src: string): boolean[] {
  const lineCount = src.split("\n").length;
  const flags = new Array<boolean>(lineCount).fill(false);
  for (const tok of md().parse(src, {})) {
    // Only real ``` / ~~~ fences (a block-level token); markdown-it's `map` is
    // a [start, end) 0-based line range covering the delimiters + body.
    if (tok.type !== "fence" || tok.map === null) continue;
    const [start, end] = tok.map;
    for (let i = start; i < end && i < lineCount; i++) flags[i] = true;
  }
  return flags;
}

/**
 * A THIRD parser, with `html: true`, used only by {@link proseLines}.
 *
 * The default `md` above has HTML disabled, so `<!-- maintainer note -->` comes
 * back as ordinary paragraph TEXT rather than as an `html_block` token — which
 * would put an author's commented-out line into the prose a caller is reading.
 * Measured: with the default parser, `"<!-- note -->\n\n@AGENTS.md"` yields two
 * prose lines; with this one, one. Enabling html on the shared parser would
 * change what every existing caller sees, so this is a sibling rather than a
 * setting, exactly as `mdRefs` is.
 */
let mdProseCached: MarkdownItParser | null = null;
const mdProse = (): MarkdownItParser =>
  (mdProseCached ??= new (MarkdownIt())({ html: true }));

/**
 * The document's PROSE, as CommonMark sees it: one entry per source line that
 * carries author text, with fenced code, indented code, raw HTML blocks, inline
 * code spans and inline HTML removed, and blank lines dropped.
 *
 * 🔴 WHY A CALLER MUST NOT DO THIS BY SPLITTING LINES. The module header already
 * records that the naive `inFence = !inFence` toggle was copy-pasted into five
 * detectors and is wrong on nested or unbalanced fences. The same applies to
 * every other part of "what is the author actually saying here": a `<!-- -->`
 * spanning three lines, a four-backtick block containing a bare three-backtick
 * line, an indented continuation. The parser has all of it.
 *
 * What it also does, and what a hand-written reader gets wrong quietly: block
 * parsing strips the leading INDENT, normalises CRLF, and drops trailing
 * whitespace and trailing blank lines — so `@AGENTS.md`, `  @AGENTS.md`,
 * `@AGENTS.md  ` and a CRLF-terminated copy all arrive as the same string
 * (measured against this repo's markdown-it, 2026-09-21).
 *
 * ⚠️ THE ONE THING IT DOES NOT NORMALISE IS A UTF-8 BOM: markdown-it hands back
 * `"\uFEFF@AGENTS.md"` for a BOM-prefixed first line, so this strips it. That is
 * a measurement, not a precaution.
 */
export function proseLines(src: string): readonly string[] {
  return inlineRuns(src)
    .flatMap((pieces) => {
      const prose = pieces.filter((p) => !NOT_PROSE.has(p.type));
      return [...new Set(prose.map((p) => p.row))].map((n) =>
        prose
          .filter((p) => p.row === n)
          .map((p) => p.content)
          .join(""),
      );
    })
    .map((line) => line.replace(/^\uFEFF/, ""))
    .filter((line) => line !== "");
}

/**
 * Inline children that are not the author's prose: a code span and an inline
 * `<!-- -->`. The corpus that motivated {@link proseLines} is full of
 * `@dataclass`-shaped text inside them, and none of it names a file.
 */
const NOT_PROSE: ReadonlySet<string> = new Set(["code_inline", "html_inline"]);

type MdToken = ReturnType<MarkdownItParser["parse"]>[number];

/** One child of an inline token, where it is in the block, and its source line. */
interface InlinePiece {
  readonly type: string;
  readonly content: string;
  /** The break-separated row of its inline token — what {@link proseLines} groups by. */
  readonly row: number;
  /** The 1-based line of `src` the piece starts on, found in the block's own text. */
  readonly line: number;
}

/** The 0-based source line range of token `i`: its own map, else the nearest before it. */
const mapOfToken = (
  tokens: readonly MdToken[],
  i: number,
): readonly [number, number] => {
  const map = tokens[i]?.map;
  if (map !== null && map !== undefined) return [map[0], map[1]];
  return i <= 0 ? [0, 0] : mapOfToken(tokens, i - 1);
};

/** Where a child sits in its block's source: `[start, end)` offsets, or `null` when not found. */
function spanOf(
  block: string,
  child: Readonly<MdToken>,
  from: number,
): readonly [number, number] | null {
  if (child.type === "code_inline") {
    // The content has its line breaks turned into spaces, so it cannot be
    // searched for; its backtick fences can.
    const open = block.indexOf(child.markup, from);
    const close =
      open === -1
        ? -1
        : block.indexOf(child.markup, open + child.markup.length);
    return close === -1 ? null : [open, close + child.markup.length];
  }
  if (child.type === "softbreak" || child.type === "hardbreak") {
    const nl = block.indexOf("\n", from);
    return nl === -1 ? null : [nl, nl + 1];
  }
  if (child.content === "") return null;
  const at = block.indexOf(child.content, from);
  return at === -1 ? null : [at, at + child.content.length];
}

/**
 * An inline token's children, each with its source line.
 *
 * 🔴 THE LINE IS FOUND IN THE BLOCK'S OWN TEXT, NOT COUNTED FROM BREAKS.
 * markdown-it keeps no position on inline children, and it drops the line
 * break inside a code span (into a space) and inside an inline `<!-- -->`, so
 * counting soft and hard breaks put every later line of such a paragraph one
 * too high. Instead each child, in order, is located in the source lines the
 * block's `map` covers, from where the previous one ended: a code span by its
 * backtick fences, everything else by its content. A child that cannot be
 * located (an escape or entity the parser decoded) takes the line the cursor
 * is on, and the cursor stays.
 */
function inlinePieces(
  tok: Readonly<MdToken>,
  [first, last]: readonly [number, number],
  srcLines: readonly string[],
): readonly InlinePiece[] {
  const block = srcLines.slice(first, Math.max(first + 1, last)).join("\n");
  const lineAt = (offset: number): number =>
    first + 1 + block.slice(0, offset).split("\n").length - 1;
  return (tok.children ?? []).reduce<{
    readonly row: number;
    readonly cursor: number;
    readonly out: readonly InlinePiece[];
  }>(
    (acc, child) => {
      const span = spanOf(block, child, acc.cursor);
      const cursor = span === null ? acc.cursor : span[1];
      if (child.type === "softbreak" || child.type === "hardbreak")
        return { ...acc, row: acc.row + 1, cursor };
      const piece: InlinePiece = {
        type: child.type,
        content: child.content,
        row: acc.row,
        line: lineAt(span === null ? acc.cursor : span[0]),
      };
      return { ...acc, cursor, out: [...acc.out, piece] };
    },
    { row: 0, cursor: 0, out: [] },
  ).out;
}

/**
 * Every inline token of `src` (a paragraph, heading, list item or table cell),
 * as its children with their lines. A table cell's inline token carries no
 * `map` — only its row does — which is why the range is looked up backwards.
 */
function inlineRuns(src: string): readonly (readonly InlinePiece[])[] {
  const tokens = mdProse().parse(src, {});
  const srcLines = src.split("\n");
  return tokens.flatMap((tok, i) =>
    tok.type === "inline"
      ? [inlinePieces(tok, mapOfToken(tokens, i), srcLines)]
      : [],
  );
}

/**
 * `src`'s lines, one per source line (same count, same lengths), with
 * everything CommonMark reads as CODE blanked to spaces: fenced and indented
 * code blocks (also inside a list item or a blockquote) and code spans,
 * including a span that wraps onto the next line. What is left is what a
 * reader of the document sees as prose or raw HTML, at its original column.
 *
 * #1055: the line scanner this replaces recognised a fence only at 0–3
 * spaces and a code span only within one line, so a documented example
 * nested in a list or a quote was read as a live mark.
 */
export function codeMaskedLines(src: string): readonly string[] {
  const lines = src.split("\n");
  const tokens = mdProse().parse(src, {});
  const masked = new Map<number, string>();
  tokens.forEach((tok, i) => {
    for (const [row, text] of maskedRows(tok, mapOfToken(tokens, i), lines))
      masked.set(row, text);
  });
  return lines.map((line, row) => masked.get(row) ?? line);
}

const CODE_BLOCKS: ReadonlySet<string> = new Set(["fence", "code_block"]);

/** Blank every non-newline character, keeping the length. */
const blank = (text: string): string => text.replace(/[^\n]/g, " ");

/** The rows token `tok` masks, as `[row, masked text]`: a code block whole, an inline run's code spans. */
function maskedRows(
  tok: Readonly<MdToken>,
  [start, end]: readonly [number, number],
  lines: readonly string[],
): readonly (readonly [number, string])[] {
  const rows = lines.slice(start, end);
  if (CODE_BLOCKS.has(tok.type) && tok.map !== null)
    return rows.map((line, k) => [start + k, blank(line)]);
  if (tok.type !== "inline") return [];
  // A span opens with N backticks and closes with exactly N (CommonMark), and
  // never leaves its inline run, so the run's lines are matched as one text.
  return rows
    .join("\n")
    .replace(/(`+)[\s\S]*?\1/g, blank)
    .split("\n")
    .map((line, k) => [start + k, line]);
}

/** A markdown-it token, for the sibling that walks the HTML-aware parse (`./prose-refs.ts`). */
export type { MdToken as MarkdownToken };

/** The block tokens of `src` under the HTML-aware parser {@link proseLines} reads. */
export const htmlBlockTokens = (src: string): readonly MdToken[] =>
  mdProse().parse(src, {});

/** The inline children of one line of `src` under the same parser. */
export const htmlInlineChildren = (line: string): readonly MdToken[] =>
  mdProse()
    .parseInline(line, {})
    .flatMap((t) => t.children ?? []);

/** The whitespace-separated words of one run of prose text. */
export function wordsOf(text: string): readonly string[] {
  return text.split(/\s+/).filter((word) => word !== "");
}

/** A whitespace-separated word of the author's prose, and its 1-based line. */
export interface ProseWord {
  readonly word: string;
  readonly line: number;
}

/**
 * The words of `src`'s PROSE — only markdown-it's `text` children, so code
 * fences, indented code, code spans, raw and inline HTML are excluded by the
 * parser, never by a heuristic over the line. Link TEXT is text; a link's URL
 * is an attribute, not a child, so it is not a word. Each word carries the
 * line of the text it is in, found in the source ({@link inlinePieces}).
 */
export function proseWords(src: string): readonly ProseWord[] {
  return inlineRuns(src).flatMap((pieces) =>
    pieces
      .filter((p) => p.type === "text")
      .flatMap((p) =>
        wordsOf(p.content.replace(/^\uFEFF/, "")).map((word) => ({
          word,
          line: p.line,
        })),
      ),
  );
}

/** One fenced code block: its BODY (delimiters excluded) and where the body starts. */
export interface FencedBlock {
  /** The block's contents, without the opening/closing fence lines. */
  readonly body: string;
  /** 1-BASED line number of the body's first line, for a caller's messages. */
  readonly start: number;
}

/**
 * Every fenced code block in `src`, in document order — the same parser
 * {@link fencedLineFlags} uses, for callers that want the CONTENTS rather than a
 * per-line flag.
 *
 * 🔴 THE CLOSING FENCE MUST MATCH THE OPENING ONE, and every hand-rolled version
 * of this in the repo got that wrong the same way: any line beginning with three
 * backticks TOGGLED. CommonMark says a closing fence uses the same CHARACTER as
 * the opener and is at least as LONG, so a four-backtick block wrapping an
 * ordinary ``` example closes early — the block is cut in half, and the prose
 * after it becomes "another block" whose text is then read as commands. That
 * makes a document-rule check both MISS commands and JUDGE prose. `~~~` fences
 * were not recognized at all.
 *
 * Backed by markdown-it (CommonMark), so delimiter character, delimiter length,
 * `~~~`, indented fences inside list items and an unterminated final fence are
 * all decided by the grammar rather than re-derived here. Measured 2026-08-12 on
 * each of those shapes.
 *
 * One deliberate difference from a hand-rolled toggle, and it is the grammar's:
 * a fence indented FOUR or more spaces at top level is an indented code block,
 * not a fence, and is not returned. Line numbers count from the ORIGINAL source,
 * so a caller's message points at the real line.
 */
export function fencedCodeBlocks(src: string): FencedBlock[] {
  const out: FencedBlock[] = [];
  for (const tok of md().parse(src, {})) {
    if (tok.type !== "fence" || tok.map === null) continue;
    // `content` is the body only; `map[0]` is the OPENING delimiter's 0-based
    // line, so the body's first line is 1-based `map[0] + 2`.
    out.push({ body: tok.content.replace(/\n$/, ""), start: tok.map[0] + 2 });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Structural references (links + code spans)
// ---------------------------------------------------------------------------

/**
 * How a reference appeared in the markdown.
 *
 * `link` is a DESTINATION — the thing the reader follows: an inline link's
 * target, or an image's `src`. `code` is a bare backtick span standing on its
 * own in prose.
 */
export type MarkdownRefKind = "link" | "code";

/** One reference recovered from markdown STRUCTURE. */
export interface MarkdownRef {
  readonly kind: MarkdownRefKind;
  /**
   * For `link`, the destination exactly as written. For `code`, the span's
   * content. Never the display text of a link — see {@link markdownRefs}.
   */
  readonly value: string;
  /** 1-based source line the reference sits on. */
  readonly line: number;
}

/**
 * Every reference a markdown body makes, taken from the PARSE rather than from
 * the characters.
 *
 * 🔴 WHY THIS EXISTS: A LINK'S TEXT IS NOT A REFERENCE. The detector this
 * replaces ran two regexes over each line — one for `[..](..)`, one for
 * `` `..` `` — and the second one could not see that it was standing inside the
 * first. Measured 2026-08-17 on `microsoft/power-platform-skills`:
 *
 *     See [`references/dataverse-reference.md` § Setting Lookups](../add-dataverse/references/dataverse-reference.md#setting-lookups)
 *
 * The DESTINATION resolves — the file is 23KB and present. The backtick span in
 * the link's TEXT is a human-readable label for it. vigiles reported the label
 * as a missing bundled resource, i.e. it accused a correct link of being broken
 * by reading the half of it that is display. The same shape cost
 * `rohitg00/pro-workflow` a second false accusation.
 *
 * So a code span nested inside a link's (or an image's) text is NOT emitted.
 * The destination is right there, it is what the agent follows, and it is
 * returned instead. The bug is not fixed here so much as made unsayable: a
 * caller of this function is never handed link text at all.
 *
 * Fenced and indented code blocks contribute nothing ({@link fencedLineFlags}
 * decides which lines those are, so no caller re-derives it).
 *
 * ⚠️ ONE LINE AT A TIME, and the reason is the line number. Callers report a
 * reference by source line, and markdown-it's inline tokens carry no line
 * information — only the enclosing block does — so a paragraph-wide parse would
 * point every reference in a paragraph at the paragraph's first line. Parsing
 * each line's inline content keeps the number exact. The cost is a construct
 * split across two source lines (a link whose `](` sits on the next line),
 * which is not recovered — the regexes this replaces did not recover it either.
 */
export function markdownRefs(src: string): MarkdownRef[] {
  const lines = src.split("\n");
  const fenced = fencedLineFlags(src);
  const out: MarkdownRef[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    // Cheap reject: no link syntax and no backtick means no reference, and most
    // lines of a real corpus are that.
    if (fenced[i] || (!line.includes("`") && !line.includes("]("))) continue;
    for (const tok of mdRefs().parseInline(line, {})) {
      refsInInline(tok.children ?? [], i + 1, out);
    }
  }
  return out;
}

/** Which attribute carries the DESTINATION, per inline token type. */
const DESTINATION_ATTR: Record<string, string | undefined> = {
  link_open: "href",
  image: "src",
};

/**
 * Walk ONE line's inline token stream, appending its references.
 *
 * `linkDepth` is the whole point: markdown-it emits `link_open` … `link_close`
 * around the link's TEXT, so a `code_inline` seen while the depth is non-zero
 * is display, and its destination has already been recorded.
 */
function refsInInline(
  children: readonly {
    type: string;
    content: string;
    attrGet: (n: string) => string | null;
  }[],
  line: number,
  out: MarkdownRef[],
): void {
  let linkDepth = 0;
  for (const child of children) {
    if (child.type === "link_close") {
      linkDepth--;
      continue;
    }
    if (child.type === "link_open") linkDepth++;
    // An image's alt text is a nested inline stream markdown-it keeps in
    // `children`; it is display, exactly like link text, so only the `src` is
    // taken and the alt is not descended into.
    const destAttr = DESTINATION_ATTR[child.type];
    const dest = destAttr === undefined ? null : child.attrGet(destAttr);
    if (dest) out.push({ kind: "link", value: dest, line });
    else if (child.type === "code_inline" && linkDepth === 0)
      out.push({ kind: "code", value: child.content, line });
  }
}

/**
 * The fragment ids a markdown file defines — what `file.md#<id>` can land on.
 *
 * Two sources, because both are how real files are linked into:
 *
 * - every HEADING, slugged the way GitHub slugs it (lowercase; drop everything
 *   that is not a letter, number, space, `-` or `_`; spaces to `-`; a repeated
 *   slug gets `-1`, `-2`, …), with the heading's text taken from the parser's
 *   inline token, so emphasis and code spans do not leak their markers in;
 * - every explicit `id="…"` / `name="…"` on raw HTML (`<a id="why"></a>`), which
 *   is how a file in a non-Latin language gives its sections stable ASCII ids.
 *
 * Other renderers slug differently (GitLab, mkdocs). A link that resolves on
 * GitHub and nowhere else is still a link this accepts; one that resolves
 * NOWHERE — a renamed heading — is what it exists to catch.
 */
export function markdownAnchors(src: string): ReadonlySet<string> {
  // The html-enabled parser: with the shared one, `<a id="x">` is paragraph
  // text and its id would be invisible.
  const tokens: readonly MdNode[] = mdProse().parse(src, {});
  const headings = tokens.flatMap((t, i) =>
    t.type === "heading_open" ? [headingSlug(tokens[i + 1])] : [],
  );
  const explicit = tokens
    .flatMap(htmlOf)
    .flatMap((h) => [...h.matchAll(HTML_ID)].map((m) => m[1]));
  return new Set([...numberRepeats(headings), ...explicit]);
}

/** The part of a markdown-it token the anchor scan reads. */
interface MdNode {
  readonly type: string;
  readonly content: string;
  readonly children?: readonly MdNode[] | null;
}

/** An explicit `id="…"` / `name="…"` on raw HTML. */
const HTML_ID = /\b(?:id|name)\s*=\s*["']([^"']+)["']/g;

/** A heading's GitHub slug before repeats are numbered, from its inline token. */
function headingSlug(inline: MdNode | undefined): string {
  return (inline?.children ?? [])
    .filter((c) => c.type === "text" || c.type === "code_inline")
    .map((c) => c.content)
    .join("")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");
}

/** GitHub's numbering of a repeated slug: `x`, `x-1`, `x-2`, … */
function numberRepeats(bases: readonly string[]): readonly string[] {
  return bases.map((base, i) => {
    const k = bases.slice(0, i).filter((b) => b === base).length;
    return k === 0 ? base : `${base}-${String(k)}`;
  });
}

/** The raw HTML a token carries: a block, an inline, or an inline run's HTML. */
function htmlOf(t: MdNode): readonly string[] {
  if (t.type === "html_block" || t.type === "html_inline") return [t.content];
  if (t.type !== "inline") return [];
  return (t.children ?? [])
    .filter((c) => c.type === "html_inline")
    .map((c) => c.content);
}
