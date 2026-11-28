/**
 * Does the PROSE around a path say the file is not meant to be there? The
 * third half of the dead-reference detector: `./prose-refs.ts` finds the
 * reference and hands over the words around it, `./reference-shape.ts` decides
 * the token is a path, and this module reads the words. Pure, node-free,
 * harness-agnostic.
 *
 * Measured on 100 labelled findings from public repositories: about half of
 * what resolved nowhere was a path the sentence itself marked as not a pointer
 * to an existing file. Each class below is one such marking, with the words
 * that carry it. They are WORD LISTS, a heuristic over free text, which is one
 * reason the rule stays experimental; each list is small on purpose, and every
 * word has a fixture that fires and a clean twin that stays silent
 * (`./prose-cues.test.ts`).
 *
 * The words come from the PARSE, never the raw line: a code span's own text is
 * left out (a path named `upcoming/x.md` says nothing about the future), and
 * the unit is the markdown block the reference sits in (a paragraph, a list
 * item, a table row), so "`a.json` and `b.json` … are both deleted" reaches
 * both spans across a line break.
 *
 * WHAT IT CANNOT SEE: a cue in another block than the reference's (a heading
 * "Deprecated" over a list), a negation the author spelled with other words,
 * and a cue word used about something else in the same block ("removed the
 * flag; see `docs/x.md`" silences `docs/x.md`). The last is the accepted cost:
 * a missed finding, never a wrong one.
 */

/** The words around one reference, lowercased, code spans left out. */
export interface ProseContext {
  /** Every prose word of the block the reference sits in. */
  readonly block: readonly string[];
  /** The block's prose words before the reference, nearest last. */
  readonly before: readonly string[];
  /**
   * The words of the paragraph that introduces the reference's list or
   * paragraph, when that paragraph ends in a colon ("Example: when building a
   * skill … the analysis shows:" over a numbered list); else empty.
   */
  readonly lead: readonly string[];
}

/** Why the prose says the path is not a pointer to an existing file. */
export type ProseCue =
  /** Named as an example of a kind of file: "Examples: `references/finance.md` for …". */
  | "example"
  /** Named to say it is gone: "`x.json` is deleted", "it no longer exists". */
  | "gone"
  /** Read only when it happens to exist: "`a.md`, if present". */
  | "conditional"
  /** Not there yet: "(coming soon)". */
  | "future"
  /** The sentence tells the reader to make it: "then add `tests/checks.py`". */
  | "to-create"
  /** The sentence says it is kept out of git: "never commit `.claude/poc/`". */
  | "uncommitted";

/** Words that introduce an example. `e.g` is how the tokenizer leaves "e.g.". */
const EXAMPLE_WORDS: ReadonlySet<string> = new Set([
  "example",
  "examples",
  "e.g",
  "eg",
]);

/** Single words saying the file was taken away. */
const GONE_WORDS: ReadonlySet<string> = new Set([
  ...["deleted", "deleting", "removed", "gone", "obsolete", "superseded"],
]);

/** Word pairs saying the same, or saying it is local or not there yet. */
const PHRASES: ReadonlyMap<string, ProseCue> = new Map([
  ["no longer", "gone"],
  ["if present", "conditional"],
  ["coming soon", "future"],
  ["not yet", "future"],
  ["never commit", "uncommitted"],
  ["not committed", "uncommitted"],
  ["don't commit", "uncommitted"],
  ["not tracked", "uncommitted"],
]);

/** Verbs whose direct object is a file the reader is to make. */
const CREATE_VERBS: ReadonlySet<string> = new Set([
  ...["add", "adds", "create", "initialize", "initialise", "scaffold"],
]);

/**
 * Words that put a path in a verb's ADVERBIAL rather than its object: in "add
 * a row to `docs/x.md`" the file is the container and must exist already.
 */
const CONTAINER_WORDS: ReadonlySet<string> = new Set([
  ...["to", "in", "into", "under", "from", "of", "on", "at", "inside"],
]);

/** Conditions on existence: "if", "when" or "whether", then within three words "exist(s)". */
const CONDITION_WORDS: ReadonlySet<string> = new Set(["if", "when", "whether"]);
const EXIST_WORDS: ReadonlySet<string> = new Set(["exist", "exists"]);

/** How many words a verb or a condition may stand from what it governs. */
const REACH = 3;

/** The prose words of a run of text: lowercased, split on what is not part of a word. */
export function proseWords(text: string): readonly string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}.'-]+/u)
    .map(trimmed)
    .filter((w) => w !== "");
}

/** A letter or a digit: what a word starts and ends with. */
const isWordChar = (c: string): boolean => /[\p{L}\p{N}]/u.test(c);

/** `w` without the dots, apostrophes and hyphens around it ("e.g." → "e.g"). */
function trimmed(w: string): string {
  const chars = Array.from(w);
  const start = chars.findIndex(isWordChar);
  const end = chars.reduce((e, c, i) => (isWordChar(c) ? i + 1 : e), 0);
  return start === -1 ? "" : chars.slice(start, end).join("");
}

/** The cue the first of {@link PHRASES} found in `words` carries. */
function phraseCue(words: readonly string[]): ProseCue | null {
  const pairs = words.slice(1).map((w, i) => `${words[i] ?? ""} ${w}`);
  return pairs.map((p) => PHRASES.get(p)).find((c) => c !== undefined) ?? null;
}

/** Whether a condition word stands at most {@link REACH} words before an existence word. */
function conditionsExistence(words: readonly string[]): boolean {
  return words.some(
    (w, i) =>
      EXIST_WORDS.has(w) &&
      words
        .slice(Math.max(0, i - REACH), i)
        .some((c) => CONDITION_WORDS.has(c)),
  );
}

/**
 * Whether the words right before the reference are a create verb and its
 * object's modifiers ("add a root-level"), with no container word between.
 */
function governedByCreate(before: readonly string[]): boolean {
  const window = before.slice(-REACH);
  const verb = window.map((w) => CREATE_VERBS.has(w)).lastIndexOf(true);
  return (
    verb !== -1 && !window.slice(verb + 1).some((w) => CONTAINER_WORDS.has(w))
  );
}

/** The cues that read the whole block. */
function blockCue(block: readonly string[]): ProseCue | null {
  if (block.some((w) => GONE_WORDS.has(w))) return "gone";
  return (
    phraseCue(block) ?? (conditionsExistence(block) ? "conditional" : null)
  );
}

/**
 * The cue the prose around one reference carries, or `null` when it reads as a
 * plain pointer. An example cue applies to a code span only: a link is the
 * author's explicit pointer even in an example ("for example the
 * [record-video](../record-video/SKILL.md) skill").
 */
export function proseCue(
  ctx: ProseContext,
  via: "link" | "code",
): ProseCue | null {
  const plain = blockCue(ctx.block);
  if (plain !== null) return plain;
  if (governedByCreate(ctx.before)) return "to-create";
  const example = [...ctx.block, ...ctx.lead].some((w) => EXAMPLE_WORDS.has(w));
  return via === "code" && example ? "example" : null;
}
