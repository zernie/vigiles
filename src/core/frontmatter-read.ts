import { createRequire } from "node:module";
import type { LoadOptions } from "js-yaml";
import { assertNever } from "./assert-never.js";
import { salvageField, salvageList, splitList } from "./frontmatter-salvage.js";
import { type ParseEvent, valueLineMappingLine } from "./yaml-events.js";
// ES module: `require` does not exist; this one keeps the lazy, synchronous loads.
const require = createRequire(import.meta.url); /**
 * Lenient frontmatter reader — ONE reader for the SKILL.md / subagent `---` block,
 * shared by `scan` and the PreToolUse rail (`agent-runtime`). It is deliberately
 * fault-tolerant: it audits arbitrary third-party files, so it must never throw
 * and must salvage the few scalar/list fields it needs even from a block that
 * isn't valid YAML.
 *
 * The strategy is "real parser, with a safety net": try `js-yaml` (so block
 * scalars, quoted/multi-line values, and flow arrays parse correctly for free);
 * if the block isn't valid YAML, fall back to a regex salvage of the requested
 * field and record `malformed: true` (the signal the `frontmatter-valid` rule
 * reports). A single bad line therefore never blanks out a whole file's metadata.
 *
 * This replaces three divergent hand-parsers (the old `readField` in scan.ts and
 * the regex parse in agent-runtime.ts); `core/frontmatter.ts` is a DIFFERENT
 * concern (the Level-1 `vigiles:` rule block) and is untouched.
 */
/**
 * 🔴 `js-yaml` IS REQUIRED LAZILY, AND THAT IS A MEASUREMENT, NOT A STYLE. The
 * same wrapper is in `core/settings-codec.ts` and `core/markdown.ts` with the
 * reason recorded: a top-level import puts the parser into the module graph of
 * every HOOK DECISION, because the hook runtime reaches the adapter registry
 * and from there a layout. This module became reachable that way on 2026-09-21
 * through `PluginLayout.instructionChain` (a rule's `paths:` frontmatter is
 * what decides whether it loads at launch) — measured by
 * `src/hook-runtime-graph.test.ts`: 37 modules became 71 with an eager import.
 * `tsc` lowers this to CommonJS, so the `require` does not run until a
 * frontmatter block is actually parsed, and {@link frontmatterBody}, which needs
 * no YAML at all, never triggers it.
 */
export const yaml = (): typeof import("js-yaml") =>
  require("js-yaml") as typeof import("js-yaml");

export interface FrontmatterRead {
  /** Parsed mapping when the block is valid YAML, else null (malformed or scalar). */
  readonly data: Record<string, unknown> | null;
  /** Raw text inside the leading `---` fences, or null when there's no block. */
  readonly block: string | null;
  /** True when a leading `---` block EXISTS but is NOT valid YAML. */
  readonly malformed: boolean;
}

// Frontmatter is the very first thing in the file. Anchoring at the start — not
// `(?:^|\n)` — means a `---` horizontal rule in the BODY is never mistaken for
// frontmatter (which matters for the malformed-YAML verdict). A leading BOM is
// stripped first; an optional leading HTML comment is allowed too, which is what
// lets this reader still parse files compiled BEFORE 2026-08-17, when vigiles put
// the `<!-- vigiles:sha256:… -->` stamp above the `---` and thereby hid the
// frontmatter from every stricter reader. Since then the stamp goes BELOW the
// frontmatter (placeIntegrityHeader), so this branch is backward compatibility,
// not a description of what the compiler emits today.
const BLOCK_RE = /^\uFEFF?(<!--[\s\S]*?-->\s*)?---\r?\n([\s\S]*?)\r?\n---/;

/**
 * The markdown BODY — everything after the leading frontmatter block, or the
 * whole text when there is none.
 *
 * Lives here, beside {@link readFrontmatter}, because `BLOCK_RE` above is the
 * ONE statement of where frontmatter ends; a caller slicing the body for itself
 * would be a second one, free to disagree (and the header records what the
 * first one already has to know about BOMs and legacy stamp comments).
 */
export function frontmatterBody(markdown: string): string {
  const m = BLOCK_RE.exec(markdown);
  return m === null ? markdown : markdown.slice(m[0].length);
}

/**
 * True when a frontmatter block opens the file itself (after at most a BOM).
 * {@link readFrontmatter} also accepts one behind a leading HTML comment, for
 * files compiled before 2026-08-17; a caller that must not credit a header a
 * strict loader may skip asks this first.
 */
export function frontmatterAtStart(markdown: string): boolean {
  const m = BLOCK_RE.exec(markdown);
  return (
    m !== null && !m[0].startsWith("<!--", m[0].startsWith("\uFEFF") ? 1 : 0)
  );
}

/**
 * One YAML parse of a block: a mapping, a value that is not one (a bare scalar
 * or a list: valid YAML that holds no fields), or js-yaml's refusal with the
 * line it stopped at.
 */
export type YamlBlock =
  | { readonly kind: "mapping"; readonly data: Record<string, unknown> }
  | { readonly kind: "not-a-mapping" }
  | { readonly kind: "rejected"; readonly reason: string };

/**
 * js-yaml's `load`, refusing the one shape js-yaml 4.3 began to load that 4.1
 * and Bun.YAML refuse (#1182): a node property (an anchor or a tag) opening a
 * block mapping on the line of the key whose value it is, as in
 * `description: &x a: b` or `description: !!str a: b`. 4.3 reads that as the
 * mapping `{a: b}`; taking it would turn a block a harness parsing with Bun
 * drops into one vigiles calls loaded. The same property at the top level, on
 * a sequence item or after an explicit `:` stays loaded, as do a flow mapping
 * on the line and a block mapping on the next one.
 * `frontmatter-read.differential.test.ts` holds the cases, each with Bun's
 * recorded outcome.
 *
 * This is an approximation, not the harness's parser: Claude Code parses
 * frontmatter with Bun.YAML, and js-yaml is a different implementation. The
 * differential test pins every difference measured so far; a shape outside it
 * may still be read differently. TODO(#1186): close the gap so a drift cannot
 * pass silently.
 *
 * Found from js-yaml's own parse events, never a pattern over the text; the
 * refusal is a `YAMLException` with 4.1's reason and line.
 */
export function loadYaml(
  block: string,
  options: Readonly<LoadOptions>,
): unknown {
  const events = new Array<ParseEvent>();
  const parsed = yaml().load(block, {
    ...options,
    listener: (type, state) => {
      // eslint-disable-next-line functional/immutable-data -- js-yaml reports parse events only through this callback; the log lives for one load.
      events.push({
        type,
        line: state.line,
        position: state.position,
        kind: state.kind,
        input: state.input,
      });
    },
  });
  const line = valueLineMappingLine(events);
  if (line === null) return parsed;
  return refuseBadIndentation(block, line);
}

/** Throw the refusal js-yaml 4.1 gave the shape, at the same 0-based line. */
function refuseBadIndentation(block: string, line: number): never {
  const mark = { name: "", buffer: block, position: 0, line, column: 0 };
  const reason = "bad indentation of a mapping entry";
  throw new (yaml().YAMLException)(reason, { ...mark, snippet: "" });
}

/** Parse `block` with js-yaml, never throwing on bad YAML; `json` lets a later duplicate key win. */
export function parseYamlBlock(block: string, json = false): YamlBlock {
  try {
    const parsed = loadYaml(block, { json });
    return parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed)
      ? { kind: "mapping", data: parsed as Record<string, unknown> }
      : { kind: "not-a-mapping" };
  } catch (e) {
    if (!(e instanceof yaml().YAMLException)) throw e;
    const at = `line ${String(e.mark.line + 1)} of the frontmatter`;
    return { kind: "rejected", reason: `${e.reason} (${at})` };
  }
}

/** The raw text inside the leading `---` fences, or null when the file has none. */
export function frontmatterBlock(markdown: string): string | null {
  return BLOCK_RE.exec(markdown)?.[2] ?? null;
}

/**
 * Extract + parse the leading frontmatter block, never throwing.
 *
 * This answers vigiles's OWN question, "is this strictly valid YAML?" — not
 * "does the harness load it?", which {@link loadFrontmatter} answers from the
 * dialect. The two differ: a harness may read a block
 * js-yaml rejects (#1108).
 */
// TODO(#999): an adapter port, not core: not every harness writes skills as Markdown with YAML frontmatter.
export function readFrontmatter(markdown: string): FrontmatterRead {
  const block = frontmatterBlock(markdown);
  if (block === null) return { data: null, block: null, malformed: false };
  const parsed = parseYamlBlock(block);
  return {
    data: mappingOf(parsed),
    block,
    malformed: parsed.kind === "rejected",
  };
}

/**
 * A top-level scalar field — from parsed YAML when valid, else a regex salvage
 * from the raw block (handling a block scalar `>`/`|` and a quoted value that
 * starts on the next indented line).
 */
export function frontmatterScalar(
  fm: FrontmatterRead,
  key: string,
): string | undefined {
  if (fm.data && Object.prototype.hasOwnProperty.call(fm.data, key)) {
    const v = fm.data[key];
    if (typeof v === "string") return v.trim() || undefined;
    if (typeof v === "number" || typeof v === "boolean") return String(v);
    return undefined; // an array/object/null isn't a scalar field
  }
  return fm.block === null ? undefined : salvageField(fm.block, key);
}

/**
 * A tool-list field (`tools:` / `disallowedTools:`) — an array or a comma list,
 * normalized to string[]. Returns `null` when the key is ABSENT (the "no
 * contract / inherits all" signal the rail honors) and `[]` when the key is
 * PRESENT but empty ("no tools"). Salvages from the raw block when YAML is
 * malformed, so the rail still reads the contract.
 */
export function frontmatterList(
  fm: FrontmatterRead,
  key: string,
): string[] | null {
  if (fm.data && Object.prototype.hasOwnProperty.call(fm.data, key)) {
    const v = fm.data[key];
    if (v === null) return []; // `key:` with nothing after it → empty contract
    if (Array.isArray(v))
      return v.map((x) => String(x).trim()).filter((s) => s.length > 0);
    if (typeof v === "string") return splitList(v);
    return [];
  }
  return fm.block === null ? null : salvageList(fm.block, key);
}

// --- what the HARNESS loads (#1108) -----------------------------------------

/**
 * A rewrite a harness applies to a frontmatter block js-yaml rejects before it
 * reads the block again. A closed set of YAML FORMAT facts, so the core names
 * no harness; a dialect lists the ones its harness applies, each proven live.
 *
 * - `quote-plain-value`: a column-0 `key: value` line whose one-line plain value
 *   holds `: ` or opens with `[`, `{`, `@` or a backtick, and that does not
 *   parse on its own, is read as that text, quoted. A value that opens with a
 *   quote, a block indicator, an anchor, alias or tag is never rewritten.
 * - `tab-indented-list-item`: a block-sequence item indented with tabs
 *   (`\t- Read`) is read as if indented with spaces.
 * - `last-duplicate-key-wins`: a key given twice takes its last value.
 *
 * @public
 */
export type FrontmatterLeniency =
  | "quote-plain-value"
  | "tab-indented-list-item"
  | "last-duplicate-key-wins";

/** One key per {@link FrontmatterLeniency}: a member added to the type and not here does not compile. */
const IMPLEMENTED_LENIENCIES: { readonly [L in FrontmatterLeniency]: true } = {
  "quote-plain-value": true,
  "tab-indented-list-item": true,
  "last-duplicate-key-wins": true,
};

/** Every {@link FrontmatterLeniency} the reader implements, for a JavaScript-authored dialect's check. */
export const FRONTMATTER_LENIENCIES: readonly string[] = Object.keys(
  IMPLEMENTED_LENIENCIES,
);

/**
 * How a harness loads a frontmatter block: `strict` drops a block js-yaml
 * rejects; `retry` reads a rejected block again with its `leniencies` and drops
 * it only when that fails too. `capturedFrom` names the evidence (the harness
 * version and the probe).
 *
 * @public
 */
export type FrontmatterLoadRules =
  | { readonly kind: "strict" }
  | {
      readonly kind: "retry";
      readonly leniencies: readonly FrontmatterLeniency[];
      readonly capturedFrom: string;
    };

/**
 * What a harness makes of a file's frontmatter. Two questions live here and
 * stay apart: whether the harness LOADS the block (the kind), and whether it is
 * strictly valid YAML (`loaded-strict` only; `loaded-lenient` carries the
 * strict parser's refusal for a warning, never for an error).
 *
 * - `absent`: no leading `---` block.
 * - `loaded-strict`: js-yaml parses it; `data` is null for a non-mapping.
 * - `loaded-lenient`: js-yaml rejects it, the harness reads it; `data` is what
 *   the harness reads.
 * - `dropped`: the harness ignores every field in it.
 */
export type LoadVerdict =
  | { readonly kind: "absent" }
  | {
      readonly kind: "loaded-strict";
      readonly data: Record<string, unknown> | null;
      readonly block: string;
    }
  | {
      readonly kind: "loaded-lenient";
      readonly data: Record<string, unknown>;
      readonly block: string;
      readonly strictError: string;
    }
  | {
      readonly kind: "dropped";
      readonly block: string;
      readonly reason: string;
    };

/** The one dialect fact {@link loadFrontmatter} reads; absent means `strict`. */
export interface FrontmatterDialect {
  readonly experimental_frontmatterLoad?: FrontmatterLoadRules;
}

const STRICT: FrontmatterLoadRules = { kind: "strict" };

/**
 * Whether the harness whose dialect this is loads the file's frontmatter, and
 * what it reads. The dialect is a required argument, so no caller can ask the
 * question without naming the harness it asks about.
 */
export function loadFrontmatter(
  markdown: string,
  dialect: FrontmatterDialect,
): LoadVerdict {
  const block = frontmatterBlock(markdown);
  if (block === null) return { kind: "absent" };
  const strict = parseYamlBlock(block);
  if (strict.kind !== "rejected")
    return { kind: "loaded-strict", data: mappingOf(strict), block };
  return retryLoad(
    block,
    strict.reason,
    dialect.experimental_frontmatterLoad ?? STRICT,
  );
}

/** The fields a parse holds: its mapping, or null for valid YAML that is not one. */
function mappingOf(
  parsed: YamlBlock,
): Readonly<Record<string, unknown>> | null {
  return parsed.kind === "mapping" ? parsed.data : null;
}

/** A block js-yaml rejected (`strictError`), as a harness with `rules` loads it. */
function retryLoad(
  block: string,
  strictError: string,
  rules: FrontmatterLoadRules,
): LoadVerdict {
  const dropped: LoadVerdict = { kind: "dropped", block, reason: strictError };
  if (rules.kind === "strict") return dropped;
  const retried = parseYamlBlock(
    rewriteBlock(block, rules.leniencies),
    rules.leniencies.includes("last-duplicate-key-wins"),
  );
  return retried.kind === "mapping"
    ? { kind: "loaded-lenient", data: retried.data, block, strictError }
    : dropped;
}

/**
 * The fields of a verdict, in the shape {@link frontmatterScalar} and
 * {@link frontmatterList} read: what the harness reads when it loads the
 * block, and the salvage of a dropped one (a diagnostic still wants the
 * author's intent; a score must ask the verdict instead).
 */
export function loadedFields(verdict: LoadVerdict): FrontmatterRead {
  switch (verdict.kind) {
    case "absent":
      return { data: null, block: null, malformed: false };
    case "loaded-strict":
    case "loaded-lenient":
      return { data: verdict.data, block: verdict.block, malformed: false };
    case "dropped":
      return { data: null, block: verdict.block, malformed: true };
    default:
      return assertNever(verdict);
  }
}

/**
 * Whether the harness ignores every field of the block — the one verdict that
 * makes a declared contract unread. A block it reads leniently is read.
 */
export function droppedByHarness(verdict: LoadVerdict): boolean {
  switch (verdict.kind) {
    case "dropped":
      return true;
    case "absent":
    case "loaded-strict":
    case "loaded-lenient":
      return false;
    default:
      return assertNever(verdict);
  }
}

/** A value `quote-plain-value` may quote: it holds `: ` or opens with `[`, `{`, `@` or a backtick. */
const QUOTABLE_VALUE_RE = /: |^[[{@`]/;
/** A value it never quotes: a quote, block scalar, anchor, alias, tag, directive, key, comment or item. */
const UNQUOTABLE_START_RE = /^["'|>&*!%?#-]/;
/** A column-0 `key: value` line with a one-line value (trailing blanks trimmed after). */
const PLAIN_LINE_RE = /^([A-Za-z_][\w-]*):[ \t]+(\S.*)$/;
/** The tabs before a block-sequence item. */
const TAB_LIST_ITEM_RE = /^\t+(?=-(?:[ \t]|$))/;

/** The block as the harness re-reads it, with each listed leniency applied. */
function rewriteBlock(
  block: string,
  leniencies: readonly FrontmatterLeniency[],
): string {
  const tabs = leniencies.includes("tab-indented-list-item");
  const quote = leniencies.includes("quote-plain-value");
  return block
    .split(/\r?\n/)
    .map((line) => (tabs ? untabListItem(line) : line))
    .map((line) => (quote ? quotePlainValue(line) : line))
    .join("\n");
}

function untabListItem(line: string): string {
  return line.replace(TAB_LIST_ITEM_RE, (tabs) => "  ".repeat(tabs.length));
}

function quotePlainValue(line: string): string {
  const m = PLAIN_LINE_RE.exec(line);
  if (m === null) return line;
  const value = m[2].trimEnd();
  // A line that parses on its own keeps its YAML meaning (a valid flow list
  // stays a list); only a value YAML cannot read becomes a string.
  const quotable =
    QUOTABLE_VALUE_RE.test(value) &&
    !UNQUOTABLE_START_RE.test(value) &&
    parseYamlBlock(line).kind === "rejected";
  return quotable ? `${m[1]}: ${JSON.stringify(value)}` : line;
}
