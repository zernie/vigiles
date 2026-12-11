/**
 * Faithful markdown → typed-spec adoption: the deterministic half of `init`
 * auto-adopt.
 *
 * Turns an existing instruction file (CLAUDE.md / AGENTS.md) into an
 * `instructionFile()` spec source that compiles back to EXACTLY the same file:
 * `adopt → compile → eject` hands the user their bytes back (eject adds one
 * marker line, see `ejectMarkdown`). Every `#`/`##` heading starts a section,
 * no rule is invented, nothing is dropped or reformatted. The agentic path (the
 * `adopt-spec` skill) restructures a file into rules; this is the zero-model
 * floor, and it changes nothing.
 *
 * WHY IT IS LOSSLESS BY CONSTRUCTION: the file's lines are partitioned into
 * consecutive runs, one per heading (plus the lines before the first heading),
 * and each run becomes a section holding its own heading line. The spec says
 * `layout: "verbatim"`, which compiles the sections joined by one newline and
 * adds nothing, so compiling is the inverse of the split. The section key is
 * only a label (the heading text) and never reaches the file. Paths that
 * resolve become `file()`/`dir()` refs, which render as the same backticked
 * text they replace.
 */

import { DEFAULT_MAX_SECTION_LINES } from "./compile.js";
import { parseIntegrityHeader } from "./integrity.js";
import { fencedLineFlags } from "./markdown.js";

export interface AdoptResult {
  /** Generated `.spec.ts` source (compiles back to exactly the original file). */
  source: string;
  /**
   * Backticked paths that RESOLVED at adoption time and were emitted as verified
   * `file()`/`dir()` refs. Empty when no `kindOf` probe was supplied (the faithful,
   * extract-nothing behaviour) or when nothing resolved.
   */
  adoptedRefs?: readonly string[];
  /** Number of sections produced. */
  sectionCount: number;
}

/**
 * The intermediate adoption result: the `instructionFile()` spec FIELDS (before
 * rendering to source). Exposed so the renderer and the round-trip tests share
 * one parse — the test can feed `sections` straight into `compileInstructionFile` and
 * assert the file is reproduced, without evaluating generated TS source.
 */
export interface AdoptedSpec {
  target: string;
  /**
   * Label → the section's exact text, its heading line included, in document
   * order. Joined by one newline they are the adopted file.
   */
  sections: Record<string, string>;
  /** Set only when a faithful section exceeds the compiler's 200-line guard. */
  maxSectionLines?: number;
}

/** One run of consecutive lines: the lines before the first heading, or a heading and its body. */
interface Block {
  /** Heading text, or null for the leading run before any heading. */
  heading: string | null;
  /** Every line of the run, the heading line first. */
  lines: string[];
}

// A top-level heading is `#` or `##` (the levels the compiler reserves for
// document/section structure). `###`+ stay inside a section body. A CRLF file's
// line keeps its `\r`, which the heading text leaves out.
const HEADING_RE = /^ {0,3}(#{1,2})\s+(.*?)\r?$/;

// Mirrors compile.ts RESERVED_SECTION_KEYS — keys that clash with the structured
// `commands`/`keyFiles`/`rules` fields and would be a compile error as a section.
const RESERVED_SECTION_KEYS = new Set([
  "commands",
  "keyFiles",
  "key-files",
  "key_files",
  "rules",
]);

/**
 * Partition a markdown body into consecutive runs of lines: the run before the
 * first top-level (`#`/`##`) heading, then one per heading. Fence-aware, so a
 * `## ` inside a fenced code block is not a split point (matching the
 * compiler's own section validator). Every line lands in exactly one run, in
 * order, so joining the runs' lines with `\n` gives `body` back.
 */
function splitIntoBlocks(body: string): Block[] {
  const lines = body.split("\n");
  const fenced = fencedLineFlags(body);
  return lines.reduce<Block[]>(
    (blocks, line, i) => {
      const m = fenced[i] ? null : HEADING_RE.exec(line);
      if (m) return [...blocks, { heading: m[2].trim(), lines: [line] }];
      blocks[blocks.length - 1].lines.push(line);
      return blocks;
    },
    [{ heading: null, lines: [] }],
  );
}

/**
 * The label a heading gives its section. A reserved lowercase key
 * (`commands`/`rules`/…) is capitalized, and a key JavaScript would not keep in
 * place is prefixed: an array-index key (`## 2`) is moved to the front of the
 * object's entries, and `__proto__` sets the prototype instead of a section.
 * The label never reaches the file, so changing it costs nothing.
 */
function safeKey(heading: string): string {
  if (RESERVED_SECTION_KEYS.has(heading))
    return heading.charAt(0).toUpperCase() + heading.slice(1);
  const reordered = /^(0|[1-9]\d*)$/.test(heading);
  return reordered || heading === "__proto__" ? `Section ${heading}` : heading;
}

/**
 * Allocate a unique section key, disambiguating a duplicate with ` (2)`, ` (3)`,
 * … and recording it in `used`. Shared by the real-heading loop and the
 * synthesized `Overview`, so no two sections collide on one object key (which
 * would silently drop the earlier one's content).
 */
function allocKey(base: string, used: Set<string>): string {
  let key = base;
  for (let n = 2; used.has(key); n++) key = `${base} (${n})`;
  used.add(key);
  return key;
}

/**
 * Emit a readable multi-line TS template literal for arbitrary section content,
 * escaping the sequences that would change it: backslash, backtick, the
 * `${` interpolation opener, plus a carriage return, which a template literal
 * would read as a line feed. TS un-escapes them back to the original string, so
 * the round-trip is exact.
 */
function tsTemplate(s: string): string {
  const esc = s
    .replace(/\\/g, "\\\\")
    .replace(/`/g, "\\`")
    .replace(/\$\{/g, "\\${")
    // A template literal reads a raw CR (and CRLF) as LF, so a CRLF file would
    // lose its CRs; the escape keeps them.
    .replace(/\r/g, "\\r");
  return "`" + esc + "`";
}

/**
 * A backticked token that looks like a repo-relative path: contains a slash and
 * no whitespace. Deliberately loose — the DECIDING filter is not the shape, it is
 * whether the path RESOLVES (see {@link sectionParts}).
 */
const PATH_LIKE = /`([^`\s]+)`/;

/**
 * What a path is at adoption time, as the caller's disk answers. A file and a
 * directory are different references (`file()` vs `dir()`), and compile checks
 * each by its own rule, so "it exists" is not enough to pick the helper.
 */
export type PathKind = "file" | "dir" | "missing";

/**
 * One piece of an adopted section: verbatim text, or a path that resolved
 * today, tagged by the helper that will verify it. The renderer picks the
 * template form from these, so no caller can put a ref in an untagged template.
 */
export type SectionPart =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "dir"; readonly path: string };

/** The helper a ref part compiles through, named as `vigiles/spec` exports it. */
type RefHelper = Exclude<SectionPart["kind"], "text">;

/** What a backticked token adopts as: a ref helper, or nothing (stays prose). */
function adoptableRef(
  token: string,
  kindOf: (p: string) => PathKind,
): RefHelper | null {
  // A path claim, not a symbol or a command: it has a separator.
  if (!token.includes("/")) return null;
  // Someone else's world — a URL, an absolute path, a home path, an escape.
  if (/^[a-z][a-z0-9+.-]*:/i.test(token)) return null;
  if (token.startsWith("/") || token.startsWith("~")) return null;
  if (token.includes("..")) return null;
  // 🔴 THE WHOLE DESIGN IS THIS LINE. Adoption emits a ref ONLY for a path that
  // resolves in THIS repo right now.
  const kind = kindOf(token);
  return kind === "missing" ? null : kind;
}

const text = (t: string): SectionPart => ({ kind: "text", text: t });

/**
 * Merge adjacent text parts, so the renderer escapes each run of text whole and
 * a `$` ending one part never meets a `{` starting the next unescaped.
 */
function mergeText(parts: readonly SectionPart[]): readonly SectionPart[] {
  return parts.reduce<readonly SectionPart[]>((acc, part) => {
    const prev = acc.at(-1);
    return part.kind === "text" && prev?.kind === "text"
      ? [...acc.slice(0, -1), text(prev.text + part.text)]
      : [...acc, part];
  }, []);
}

/**
 * The parts of one unfenced line. Splitting on the capturing {@link PATH_LIKE}
 * puts every backticked token at an odd index, the text between at even ones.
 */
function lineParts(
  line: string,
  kindOf: (p: string) => PathKind,
): readonly SectionPart[] {
  return line.split(PATH_LIKE).map((segment, i): SectionPart => {
    if (i % 2 === 0) return text(segment);
    const helper = adoptableRef(segment, kindOf);
    return helper === null
      ? text("`" + segment + "`")
      : { kind: helper, path: segment };
  });
}

/**
 * Split a section into parts, turning every backticked path that RESOLVES TODAY
 * into a verified `file()` or `dir()` part. Without `kindOf` the section is one
 * text part (the faithful, extract-nothing behaviour).
 *
 * WHY THIS EXISTS. Adoption used to transcribe faithfully and extract NOTHING —
 * `rules: {}`, every reference left as inert prose — on the stated grounds that
 * cross-referencing is `strengthen`'s later job. An adopter measured what that
 * trade actually costs (2026-08-28, a 51-skill monorepo): running
 * `vigiles init --target=CLAUDE.md` turned the file into one opaque template with
 * zero refs extracted, so "the price is paid immediately — the file becomes a
 * build artifact, hand edits are blocked by a hook, every backtick is escaped —
 * while the benefit is deferred until a human rewrites every reference by hand."
 * The checker was never the problem: he hand-wrote two `file()` calls and compile
 * correctly reported `[stale-file]`, exit 1. The ADOPTION PATH did not populate it,
 * so nobody reached the value and the second step never happened.
 *
 * WHY RESOLVE-NOW IS THE RIGHT FILTER, and not a heuristic. The undecidable
 * question is "is this OUR path or a path inside the third-party repo this
 * document DESCRIBES?" — the same wall that made `doc-refs` default to off after
 * scoring 0 true positives, and that the adopter hit independently (1560
 * path-shaped strings in his corpus, 907 unresolvable, single-digit true
 * positives after filtering; almost all the rest were paths in repos his skills
 * merely describe). Asking instead "does it resolve HERE, right now?" sidesteps
 * it: a described repo's path does not exist locally, so it is never emitted.
 *
 * The consequences are the ones adoption needs:
 *  - ZERO new failures at adoption time — only already-green refs are emitted,
 *    each through the helper compile checks it by (`dir()` for a directory), so
 *    `compile` cannot start red on a file that was fine a second earlier;
 *  - value from the FIRST compile rather than after a manual pass — the ref goes
 *    red exactly when the file moves, which is the entire point of marking it;
 *  - a false emit is benign (an extra verified ref), while a false SKIP costs
 *    only what the old behaviour already cost.
 *
 * Fence-awareness goes through the shared `fencedLineFlags` oracle, never a
 * private toggle: a path inside a fenced block is example code, and hand-rolled
 * fence state is the exact defect that oracle exists to make unrepresentable.
 */
export function sectionParts(
  content: string,
  kindOf?: (p: string) => PathKind,
): readonly SectionPart[] {
  if (!kindOf) return [text(content)];
  const fenced = fencedLineFlags(content);
  return mergeText(
    content
      .split("\n")
      .flatMap((line, i) => [
        ...(i > 0 ? [text("\n")] : []),
        ...(fenced[i] ? [text(line)] : lineParts(line, kindOf)),
      ]),
  );
}

/** One part as template-literal source: escaped text, or a `${helper("…")}` call. */
function renderPart(part: SectionPart): string {
  switch (part.kind) {
    case "text":
      return tsTemplate(part.text).slice(1, -1);
    case "file":
    case "dir":
      return "${" + part.kind + "(" + JSON.stringify(part.path) + ")}";
  }
}

/**
 * THE one renderer of a section's source. A ref stringifies to
 * "[object Object]" in an untagged template, so the form is read off the parts:
 * any ref → a `prose` tagged template (which keeps the ref as a fragment), none →
 * a plain template. Under the tag the cooked strings are the same text the
 * plain template would yield, so the compiled bytes do not change.
 */
export function renderSection(parts: readonly SectionPart[]): {
  readonly source: string;
  readonly helpers: ReadonlySet<RefHelper>;
} {
  const helpers: ReadonlySet<RefHelper> = new Set(
    parts.flatMap((p) => (p.kind === "text" ? [] : [p.kind])),
  );
  const body = "`" + parts.map(renderPart).join("") + "`";
  return { source: helpers.size > 0 ? "prose" + body : body, helpers };
}

/** The `vigiles/spec` names a spec using `helpers` imports, in a fixed order. */
function specImports(helpers: ReadonlySet<RefHelper>): string {
  const names = [
    "instructionFile",
    ...(helpers.size > 0 ? ["prose"] : []),
    ...(["file", "dir"] as const).filter((h) => helpers.has(h)),
  ];
  return `import { ${names.join(", ")} } from "vigiles/spec";`;
}

function renderSpecSource(
  spec: AdoptedSpec,
  kindOf?: (p: string) => PathKind,
): { readonly source: string; readonly refs: readonly string[] } {
  const targetLine =
    spec.target !== "CLAUDE.md"
      ? `\n  target: ${JSON.stringify(spec.target)},`
      : "";
  // The raised guard is rendered WITH the debt spelled out. A bare number reads
  // as a considered setting; the comment says it was accepted as-is and by how
  // much, so the next author sees a debt rather than a decision.
  const over = (spec.maxSectionLines ?? 0) - DEFAULT_MAX_SECTION_LINES;
  const maxLine =
    spec.maxSectionLines !== undefined
      ? `\n  // Adopted as-is: the longest section is ${String(spec.maxSectionLines)} lines, ` +
        `${String(over)} over the ${String(DEFAULT_MAX_SECTION_LINES)}-line budget.` +
        `\n  // Lower this as you split that section up; it is a debt, not a setting.` +
        `\n  maxSectionLines: ${String(spec.maxSectionLines)},`
      : "";
  const rendered = Object.entries(spec.sections).map(([key, content]) => {
    const parts = sectionParts(content, kindOf);
    return { key, parts, ...renderSection(parts) };
  });
  const refs = rendered.flatMap(({ parts }) =>
    parts.flatMap((p) => (p.kind === "text" ? [] : [p.path])),
  );
  const helpers: ReadonlySet<RefHelper> = new Set(
    rendered.flatMap(({ helpers: h }) => [...h]),
  );
  const entries = rendered
    .map(({ key, source }) => `    ${JSON.stringify(key)}: ${source},`)
    .join("\n");
  const sectionsBlock = entries
    ? `\n  sections: {\n${entries}\n  },`
    : `\n  sections: {},`;
  const source = `// Adopted from ${spec.target} by \`vigiles init\`. Each section is the file's own
// text, heading included, and \`layout: "verbatim"\` compiles them back byte for
// byte. No rules were inferred: the \`/strengthen\` skill upgrades prose to
// verified enforce()/guard() rules.
${specImports(helpers)}

export default instructionFile({${targetLine}
  layout: "verbatim",${maxLine}${sectionsBlock}
  rules: {},
});
`;
  return { source, refs };
}

/**
 * Parse an instruction file's markdown into the faithful `instructionFile()` spec FIELDS.
 * The shared core of {@link adoptMarkdown} and the round-trip tests.
 *
 * @param markdown the file's current content (an existing integrity header, if
 *   any, is stripped — we adopt the body)
 * @param target   the bare target filename (`"CLAUDE.md"` / `"AGENTS.md"`)
 */
export function adoptToSpec(markdown: string, target: string): AdoptedSpec {
  const header = parseIntegrityHeader(markdown);
  const body = header ? header.body : markdown;

  // Only the run before a leading heading can be empty; dropping it keeps the
  // join exact.
  const blocks = splitIntoBlocks(body).filter((b) => b.lines.length > 0);
  const usedKeys = new Set<string>();
  const sections: Record<string, string> = Object.fromEntries(
    blocks.map((block) => [
      allocKey(
        block.heading === null ? "Preamble" : safeKey(block.heading),
        usedKeys,
      ),
      block.lines.join("\n"),
    ]),
  );

  // A faithful section can legitimately be long, and adoption must not fail on
  // prose the user already has — so the 200-line guard is raised to EXACTLY the
  // longest section, never above it.
  //
  // IT USED TO BE `longest + 50`, and that headroom is the bug this block exists
  // to name: the guard was disarmed hardest for the population that needs it
  // most — someone adopting a spec over a file that is already oversized — and
  // the next fifty lines of growth were pre-approved, silently, by the tool
  // meant to notice them. Raising to `longest` keeps adoption green on the file
  // as it stands and makes the very next line that grows trip the gate. The
  // override is rendered with a comment stating how far above the budget it
  // sits, so the debt is visible in the spec rather than inferable from a number
  // nobody reads.
  const longest = blocks.reduce((n, b) => Math.max(n, b.lines.length), 0);

  return {
    target,
    sections,
    maxSectionLines: longest > DEFAULT_MAX_SECTION_LINES ? longest : undefined,
  };
}

/**
 * Convert an instruction file's markdown into a faithful `instructionFile()` spec source
 * (the deliverable `init` writes).
 */
export function adoptMarkdown(
  markdown: string,
  target: string,
  opts: { readonly kindOf?: (p: string) => PathKind } = {},
): AdoptResult {
  const spec = adoptToSpec(markdown, target);
  const { source, refs } = renderSpecSource(spec, opts.kindOf);
  return {
    source,
    sectionCount: Object.keys(spec.sections).length,
    adoptedRefs: refs,
  };
}
