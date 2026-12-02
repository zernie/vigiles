/**
 * Claude Code's instruction chain — what a repo-root session loads without
 * being asked, in the order it is concatenated, and why each remaining
 * instruction-shaped file does not load.
 *
 * Every rule below is quoted from the vendor page
 * (`https://code.claude.com/docs/en/memory`, fetched 2026-09-21 and recorded
 * verbatim in zernie/vigiles#262) rather than paraphrased, because two of them
 * reverse what `alwaysLoaded` did:
 *
 * > All discovered files are **concatenated into context rather than overriding
 * > each other**. … Within each directory, `CLAUDE.local.md` is **appended
 * > after** `CLAUDE.md`, so your personal notes are the last thing Claude reads
 * > at that level.
 *
 * > Claude also discovers `CLAUDE.md` and `CLAUDE.local.md` files in
 * > subdirectories under your current working directory. Instead of loading
 * > them at launch, they are **included when Claude reads files in those
 * > subdirectories**.
 *
 * > If you work in a large monorepo where other teams' CLAUDE.md files get
 * > picked up, use `claudeMdExcludes` to skip them.
 *
 * So: local files load and are LAST; subdirectory files do NOT load at launch;
 * and the repository's own settings can remove a file from the chain. The glob
 * list this replaced got the first right by accident (it counted
 * `CLAUDE.local.md` into a published GRADE — see the scope rule), and had no
 * expression at all for the other two.
 *
 * ── AND `AGENTS.md`, WHICH REVERSES WHAT THIS ADAPTER USED TO CLAIM ─────────
 * Same page, same fetch (2026-09-21). Until v2.1.277 Claude Code read only
 * `CLAUDE.md`; it now reads `AGENTS.md` natively, and the switch between the
 * two families is a PRESENCE test, not a merge:
 *
 * > Claude Code can read `AGENTS.md` as your project instructions, so a
 * > repository already set up for other coding agents works without adding a
 * > `CLAUDE.md`, an import, or a setting.
 *
 * > By default, Claude reads `AGENTS.md` only when you have no `CLAUDE.md` in
 * > your working directory or above it. Here's which of your files count for
 * > that check:
 * > * **Count, so Claude reads them instead of `AGENTS.md`**: a `CLAUDE.md`,
 * >   `.claude/CLAUDE.md`, or `CLAUDE.local.md` in your working directory or
 * >   any directory above it
 * > * **Don't count, and keep loading alongside `AGENTS.md`**: your
 * >   `~/.claude/CLAUDE.md`, your organization's managed `CLAUDE.md`, and
 * >   `.claude/rules/` files
 *
 * > When none count, here's what Claude reads and how you can tell:
 * > * **At session start**: every `AGENTS.md` and `.claude/AGENTS.md` in your
 * >   working directory and the directories above it.
 * > * **As Claude works in subdirectories**: a subdirectory's `AGENTS.md`, when
 * >   Claude opens a file there with the Read tool and that subdirectory has
 * >   none of the three `CLAUDE.md` files of its own
 * > * **Inside each `AGENTS.md`**: `@path` imports are expanded,
 * >   `claudeMdExcludes` patterns apply, and subagents that skip project
 * >   instructions skip these files too
 * > * **Not read**: `AGENTS.local.md`, `AGENTS.override.md`, or anything under
 * >   a `.agents/` directory
 *
 * > Because `CLAUDE.local.md` counts, adding one to keep your own uncommitted
 * > instructions in a project that relies on `AGENTS.md` stops Claude from
 * > reading `AGENTS.md` for you.
 *
 * 🔴 THE LAST PARAGRAPH IS THE ONE THAT COSTS A NUMBER, not the first. A
 * GITIGNORED FILE CHANGES THE MEMBERSHIP OF THE LOAD, NOT ITS SIZE. Every other
 * per-machine effect in this module is additive — `CLAUDE.local.md` appends its
 * own bytes, so `effectiveTotal = committedTotal + locals` and the two numbers
 * only ever move apart upward. Here the local file SUBTRACTS a committed file:
 * a teammate on the same commit loads `AGENTS.md` and this working copy loads
 * nothing of it. The chain says so with {@link NotLoadedReason} `superseded`,
 * whose `byScope` is what lets `weighInstructions` keep BOTH totals right; a
 * design that only recorded "did not load" would have silently dropped a
 * committed file out of the committed total.
 *
 * ── THREE LIMITS, DECLARED RATHER THAN DISCOVERED LATER ─────────────────────
 *
 * ⚠️ 1. WHICH OF THE THREE MODES A SESSION RUNS IN IS NOT IN THE REPOSITORY.
 * The vendor's setting selects `claude-md-or-agents-md` (the default, and the
 * only one modelled here), `claude-md-and-agents-md` (both families load, so
 * nothing is superseded) or `managed-only`. It lives under the built-in
 * `agents-md` plugin's ID in `pluginConfigs`, and the page is explicit about
 * where that is read from:
 *
 * > Add it under the built-in `agents-md` plugin's ID in `pluginConfigs`, in
 * > `~/.claude/settings.json`, a `--settings` file, or managed settings.
 * > **Claude Code ignores it in project and local settings files.**
 *
 * A repository scan therefore CANNOT know the mode, and no file in the repo
 * says which: the same commit loads a different instruction set for two
 * different people. This is not a gap a better parse closes — the fact is not
 * in the scanned tree. It is stated at {@link supersederOf}, the line that
 * assumes the default, so a reader meets it where the assumption is made.
 *
 * ⚠️ 2. THE SUPPORT IS VERSION-GATED AND ABSENT IN SOME SESSIONS.
 *
 * > Reading `AGENTS.md` directly requires Claude Code v2.1.277 or later. In
 * > some sessions, such as those on Amazon Bedrock or with telemetry disabled,
 * > Claude can't read `AGENTS.md`, so import it from a `CLAUDE.md` there
 * > instead.
 *
 * It ships as a built-in PLUGIN, so the same session also loses it under
 * `disableAllHooks` / `allowManagedHooksOnly`, with that plugin disabled, and
 * in the first session after an upgrade. The chain models a modern session with
 * the feature available; on an older or restricted one it OVER-reports
 * `AGENTS.md`, which is the safe direction (an under-report reads as "you are
 * fine").
 *
 * ⚠️ 3. A SUBDIRECTORY `AGENTS.md` IS ON DEMAND, and gets the treatment a
 * `paths:`-scoped rule gets, for the same reason — see {@link takeSubdirectories}.
 * The vendor's extra condition on it ("that subdirectory has none of the three
 * `CLAUDE.md` files of its own") is NOT modelled, and the measurement saying
 * why it cannot be, from the map either engine builds, is at that function.
 *
 * ⏳ 4. TWO QUESTIONS THE VENDOR HAS NOT ANSWERED ARE HELD OPEN RATHER THAN
 * GUESSED, each stated where it bites: whether a `CLAUDE.md` removed by
 * `claudeMdExcludes` still counts for the presence check ({@link supersederOf}),
 * and whether an explicit `@` token naming one of the "Not read" files is
 * expanded ({@link isNeverRead}). Both are settled by ONE observation, and the
 * vendor names the instrument: the `AGENTS.md loaded` line an interactive
 * session prints, or an `InstructionsLoaded` hook transcript.
 */
/**
 * 🔴 `minimatch` IS REQUIRED LAZILY, FOR THE REASON `core/markdown.ts` AND
 * `core/settings-codec.ts` RECORD: this module hangs off `claudeCodeLayout`,
 * and the layout is on the HOOK path, so a top-level import puts a glob parser
 * into the graph of every hook decision. Measured by
 * `src/hook-runtime-graph.test.ts` — 37 modules became 92 with this and the
 * markdown parser loaded eagerly, and that test names both so the regression
 * cannot return unnamed.
 */
type MinimatchCtor = typeof import("minimatch").Minimatch;
const Minimatch = (): MinimatchCtor =>
  (require("minimatch") as typeof import("minimatch")).Minimatch;

import type {
  InstructionChain,
  InstructionScope,
  LoadedInstruction,
  NamedImport,
  SettingsSource,
  UnloadedInstruction,
} from "../../core/instruction-chain.js";
import {
  isRepoRootedImport,
  resolveImportPath,
  siblingNamed,
} from "../../core/instruction-chain.js";
import {
  frontmatterBody,
  readFrontmatter,
} from "../../core/frontmatter-read.js";
import { importOnlyTokens } from "../../core/import-lines.js";
import { proseWords } from "../../core/markdown.js";
import { createRequire } from "node:module";
// ES module: `require` does not exist; this one keeps the lazy, synchronous loads.
const require = createRequire(import.meta.url);

/**
 * The settings key that removes files from the chain, and the frontmatter key
 * that makes a rule load ON DEMAND instead of at launch. Both are Claude Code's
 * own words; they live here and nowhere in the core, which is the boundary the
 * `no-harness-names` lint polices.
 */
const EXCLUDES_KEY = "claudeMdExcludes";
const PATH_SCOPE_KEY = "paths";

/**
 * The cross-tool instruction filename Claude Code now reads natively — "Claude
 * Code can read `AGENTS.md` as your project instructions".
 *
 * 🔴 IT IS A LITERAL HERE, AND DELIBERATELY NOT A FIELD ON `PluginLayout`.
 * `layout.instructionFile` answers "which file does this harness WRITE and
 * own"; the answer is still `CLAUDE.md` — that is what `vigiles init` compiles
 * into and what `detect` scores on. `AGENTS.md` is a file this harness READS
 * and another harness owns, which is a different question, and putting it in
 * the layout would make `layoutClaims` say Claude Code claims `AGENTS.md` —
 * i.e. two registered adapters claiming the same path, which is the collision
 * `claims` exists to prevent. So it lives beside {@link EXCLUDES_KEY} and
 * {@link PATH_SCOPE_KEY}: Claude Code's own words, in Claude Code's adapter,
 * and nowhere in the core.
 */
const AGENTS_FILE = "AGENTS.md";

/** The directory the vendor names in its "Not read" list. */
const AGENTS_DIR = ".agents";

/**
 * The two cross-tool per-machine siblings, DERIVED through the one
 * `siblingNamed` spelling rather than written out: Claude Code names its
 * per-machine file with `local`, Codex with `override`, and both spellings of
 * the `AGENTS.md` family are gitignored by convention.
 *
 * 🔴 USED FOR TWO DIFFERENT THINGS, and that is the point of it being a set
 * rather than two comparisons inside {@link isNeverRead}. It answers "does this
 * harness ever go looking for this name" (no), and it answers "is this file one
 * machine's" — which is what {@link takeImportsOf} needs, because an imported
 * file inherits the IMPORTER's scope, and a committed `AGENTS.md` importing
 * `@AGENTS.local.md` would otherwise put a gitignored file into a published
 * `committedTotal`. That is the very defect {@link InstructionScope} exists to
 * prevent: the browser twin reads a GitHub tree and can never see the file.
 *
 * ⚠️ THE SECOND USE IS A CONVENTION, NOT A VENDOR RULE, and it is the SAME
 * convention this module already applies to `CLAUDE.local.md` by name — the
 * `.local.` / `.override.` infix means "one machine's", for both vendors. So
 * this is the cross-tool family catching up with the rule its twin already
 * follows, not a new one. What it costs if the convention is wrong in some
 * repository — a committed `AGENTS.local.md` — is that the file leaves
 * `committedTotal`; it stays in `effectiveTotal` and on its own breakdown row,
 * so it is moved rather than dropped. Identical to the cost already accepted
 * for `CLAUDE.local.md`.
 */
const CROSS_TOOL_LOCAL_LEAVES: ReadonlySet<string> = new Set([
  siblingNamed(AGENTS_FILE, "local"),
  siblingNamed(AGENTS_FILE, "override"),
]);

/** Is this path one machine's file by NAME — `X.local.md` / `X.override.md`? */
function isPerMachineName(path: string): boolean {
  return CROSS_TOOL_LOCAL_LEAVES.has(path.slice(path.lastIndexOf("/") + 1));
}

/**
 * Cross-tool instruction files Claude Code NEVER reads, at any depth. Vendor:
 *
 * > **Not read**: `AGENTS.local.md`, `AGENTS.override.md`, or anything under a
 * > `.agents/` directory.
 *
 * 🔴 A NAMED PREDICATE BECAUSE THE DEFAULT IS WRONG FOR THIS FAMILY, and it is
 * wrong QUIETLY. {@link takeSubdirectories} recognises an instruction file by
 * its LEAF NAME, so `.agents/AGENTS.md` — which the domain's bound really does
 * enumerate, it is dot-directory markdown — would come out classified
 * "on-demand". The number is the same either way (an on-demand file weighs
 * nothing), so no total would move and nothing would go red; only the printed
 * REASON would be a confident wrong answer about a file the harness will never
 * open. That is the class this whole module exists to remove.
 *
 * The two sibling names come from {@link CROSS_TOOL_LOCAL_LEAVES}, which
 * derives them through the one `siblingNamed` spelling rather than writing them
 * out, for the reason {@link localSiblingOf} is derived: a second literal is a
 * second thing to keep in step.
 *
 * ⚠️ WHAT THIS DOES NOT DO, stated rather than discovered later: a file it
 * refuses is named by NOTHING — it appears in neither `loaded` nor `unloaded`.
 * `NotLoadedReason` has no member for "this harness never reads this name", and
 * inventing one for a single vendor sentence would put a branch into every
 * consumer of the union for a file that weighs nothing. Silence here is the
 * same answer the bound already gives every non-instruction file.
 *
 * ⏳ AND AN EXPLICIT `@` TOKEN NAMING ONE OF THESE FILES IS AN OPEN QUESTION,
 * raised by the corpus rather than imagined: of the three real imports in the
 * 214-file `AGENTS.md` sample (`core/instruction-chain.ts#resolveImports`), ONE
 * is `@AGENTS.local.md` — a name this predicate refuses, written on purpose by
 * the file beside it. The vendor's two sentences are peers in one bulleted
 * list and neither qualifies the other:
 *
 * > **Inside each `AGENTS.md`**: `@path` imports are expanded …
 * > **Not read**: `AGENTS.local.md`, `AGENTS.override.md`, or anything under a
 * > `.agents/` directory
 *
 * Read as DISCOVERY, the second says where the loader goes looking and the
 * token still loads the file. Read FLATLY, the name is never opened at all and
 * the token resolves to nothing. {@link takeImportsOf} does not consult this
 * predicate, so today the token IS honoured — but that is the behaviour that
 * was already there, not a verdict reached here, and it is left alone rather
 * than changed on a coin-flip. Settled by the same instrument as the exclusion
 * question at {@link supersederOf}: one session, the documented `AGENTS.md
 * loaded` line, or an `InstructionsLoaded` hook transcript.
 *
 * 🔴 WHAT IS DECIDED, BECAUSE IT IS RIGHT UNDER BOTH READINGS, is the SCOPE
 * such a file gets if it is counted at all — see {@link isPerMachineName} and
 * {@link takeImportsOf}. Under the flat reading the file is never taken and
 * that code is simply unreachable; under the discovery reading it is taken, and
 * scoring a `.local.` file as `repo` would put a gitignored file into a
 * published `committedTotal`. Neither answer to the open question makes `repo`
 * correct, which is what makes this one safe to take now.
 */
function isNeverRead(path: string): boolean {
  const leaf = path.slice(path.lastIndexOf("/") + 1);
  return path.startsWith(`${AGENTS_DIR}/`) || CROSS_TOOL_LOCAL_LEAVES.has(leaf);
}

/**
 * `@path/to/file.md` — how Claude Code names another file from inside an
 * instruction file.
 *
 * 🔴 THIS IS A MODEL OF A LOADER, NOT A PARSE OF A FORMAT, and a reader who
 * misses that will "fix" it in the wrong direction. `@path` is not in CommonMark
 * or in any other specification, so there is no authority to parse against:
 * markdown-it hands back `@AGENTS.md` as ordinary TEXT, correctly, because to
 * markdown it is ordinary text. What we assume, stated so it can be argued with:
 * a leading `@` followed by a path, written in PROSE (never inside a code fence
 * or a code span), naming a markdown file. Anything beyond that — how the real
 * loader treats a path relative to the importing file, a `~` reference, a
 * recursive import — is inferred from the vendor documentation and from a
 * 198-file corpus of public `CLAUDE.md`s, and a divergence from the real loader
 * is discoverable only by OBSERVING it, never by reading a grammar.
 *
 * WHERE A TOKEN CAN BE is the parser's answer, not this module's: only the
 * `text` children of markdown-it's inline tokens are read ({@link proseWords}),
 * so a fence, a code span, raw HTML and the frontmatter are out by
 * construction. A loose `@` over the corpus matches Python decorators, Blade
 * templates, npm scopes and CSS at-rules — all inside code the parser drops.
 * WHAT A TOKEN IS — `@` and a path {@link isImportablePath} accepts — is the
 * one rule left here.
 */
function importIn(word: string): string | null {
  return word.startsWith("@")
    ? importEndingAt(word, word.lastIndexOf(".md"))
    : null;
}

/**
 * The token `word` holds up to the `.md` at `end`, else at an earlier one.
 *
 * The path ends at a `.md` only where the WORD ends — or where nothing but
 * closing prose punctuation follows (`@AGENTS.md,` · `@AGENTS.md).`). A `.md`
 * followed by more of a name (`README.md.bak`) or by `/` (`dir.md/`) is inside
 * a path, not the end of one. A `#` fragment also ends it, as it did before
 * this was a token walk: how Claude Code treats `@file.md#anchor` is not
 * measured, so the old reading is kept rather than guessed at.
 */
function importEndingAt(word: string, end: number): string | null {
  if (end <= 0) return null;
  const rest = word.slice(end + ".md".length);
  if (!endsPath(rest))
    return importEndingAt(word, word.lastIndexOf(".md", end - 1));
  const token = word.slice(0, end + ".md".length);
  return isImportablePath(token.slice(1)) ? token : null;
}

/** Closing prose punctuation — what may follow a path's `.md` in a sentence. */
const CLOSING = new Set([",", ";", ":", "!", "?", ")", "]", "'", '"', "."]);

/** Is `rest` nothing but closing punctuation (or nothing)? */
const onlyClosing = (rest: string): boolean =>
  rest === "" || (CLOSING.has(rest.charAt(0)) && onlyClosing(rest.slice(1)));

/** Can `rest` follow the `.md` that ends a path? Nothing, a `#` fragment, or only closing punctuation. */
const endsPath = (rest: string): boolean =>
  rest.startsWith("#") || onlyClosing(rest);

/** A letter, digit or `_` — the characters a path's `.md` may not run into. */
const isWordChar = (c: string): boolean =>
  (c >= "a" && c <= "z") ||
  (c >= "A" && c <= "Z") ||
  (c >= "0" && c <= "9") ||
  c === "_";

/**
 * Is `path` (the text after `@`) one this reports as an import?
 *
 * 🔴 ONLY A MARKDOWN FILE, AND THAT IS A PRECISION CHOICE, NOT THE LOADER'S
 * RULE. Claude Code also expands `@package.json` or `@README`; accepting every
 * `@word` would read `@username` mentions and `@scope/pkg` npm names as files
 * that do not exist. Refusing a non-`.md` path under-reports — that file's size
 * is not weighed and a missing one is not flagged — and never over-reports.
 * The first character must start a path (no `@-` or `@/`). A word has no
 * whitespace in it, so neither does the path.
 */
function isImportablePath(path: string): boolean {
  const first = path.charAt(0);
  return (
    path.length > ".md".length &&
    path.endsWith(".md") &&
    (isWordChar(first) || first === ".")
  );
}

/** One `@import` token as written, and the 1-based line of the file it is on. */
interface WrittenToken {
  readonly token: string;
  readonly line: number;
}

/**
 * Every `@import` token in one file, deduplicated, in first-seen order, each
 * with the line it is first written on — counted in the WHOLE file, so the
 * frontmatter the prose reader skips is added back as an offset.
 */
function importTokens(text: string): readonly WrittenToken[] {
  const body = frontmatterBody(text);
  const offset =
    text.slice(0, text.length - body.length).split("\n").length - 1;
  return proseWords(body).reduce<readonly WrittenToken[]>(
    (out, { word, line }) => {
      const token = importIn(word);
      return token === null || out.some((t) => t.token === token)
        ? out
        : [...out, { token, line: line + offset }];
    },
    [],
  );
}

/**
 * The imports this file consists of (tokens without `@`), or `undefined` when
 * it carries anything else — a REDIRECT, not instructions.
 *
 * Binary, never a threshold: every non-blank source line is one bare import
 * token, and there is at least one. "Mostly imports" would be a number nobody
 * can defend, and an empty file is empty rather than a redirect. The shape is
 * {@link importOnlyTokens}, which decides on source lines because everything
 * the markdown parser drops (a fence, an HTML block, frontmatter, a link
 * reference definition) is content Claude Code still loads (#765).
 */
export function redirectTargets(text: string): readonly string[] | undefined {
  return importOnlyTokens(text, (word) => importIn(word) === word)?.map(
    (token) => token.slice(1),
  );
}

/** Is this file nothing but imports? See {@link redirectTargets}. */
function isPureRedirect(text: string): boolean {
  return redirectTargets(text) !== undefined;
}

/**
 * The `claudeMdExcludes` patterns this chain can APPLY, compiled.
 *
 * ⚠️ THE VENDOR MATCHES THESE AGAINST ABSOLUTE PATHS and the chain is handed
 * repo-relative keys, so a pattern anchored at the filesystem root cannot be
 * applied here at all. Rather than guess a root, only the `**\/`-prefixed form
 * is applied — that leading segment matches zero or more directories, so such a
 * pattern means the same thing against an absolute path and against a
 * repo-relative one, which is exactly the subset that needs no root. Every other
 * pattern is left UNAPPLIED, which counts a file that would not have loaded.
 * That over-reports, and over-reporting is the safe direction: an under-report
 * reads as "you are fine", which is the failure this feature exists to prevent.
 *
 * Matching is `minimatch`, the parser the rest of this repo's exclusion policy
 * already uses (`src/exclude.ts`) — a glob is a LANGUAGE, and hand-rolling a
 * second interpreter for it is precisely the defect being removed here.
 */
function compileExcludes(
  settings: readonly string[],
): readonly InstanceType<MinimatchCtor>[] {
  if (settings.length === 0) return [];
  const ctor = Minimatch();
  return settings
    .filter((p) => p.startsWith("**/"))
    .map((p) => new ctor(p, { dot: true }));
}

/** `claudeMdExcludes` from one settings file's text, or `[]` if it says nothing. */
function excludesIn(
  text: string | undefined,
  parse: (t: string) => Record<string, unknown>,
): readonly string[] {
  if (text === undefined) return [];
  let value: Record<string, unknown>;
  try {
    value = parse(text);
  } catch {
    // A settings file mid-merge or mid-edit must not decide which instructions
    // load. Reporting "nothing is excluded" over-reports, the safe direction.
    return [];
  }
  const raw = value[EXCLUDES_KEY];
  return Array.isArray(raw)
    ? raw.filter((p): p is string => typeof p === "string")
    : [];
}

/** Does this rule file declare a `paths:` scope — i.e. load only on demand? */
function isPathScoped(text: string): boolean {
  const { data } = readFrontmatter(text);
  if (data === null || !Object.hasOwn(data, PATH_SCOPE_KEY)) return false;
  // A SCOPE IS A NON-EMPTY LIST OF GLOBS, not the presence of the key.
  // `paths: []` names no file to load on and a scalar is not the documented
  // shape; reading either as on-demand would let one frontmatter line drop a
  // rule's whole size from the always-loaded total — an under-report, the
  // direction that reads as "you are fine". So both count as always-loaded.
  const value: unknown = data[PATH_SCOPE_KEY];
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((g) => typeof g === "string")
  );
}

/** Inputs the layout supplies so this module names no path of its own. */
export interface ClaudeCodeChainInput {
  /** `CLAUDE.md`. */
  readonly instructionFile: string;
  /** `.claude`. */
  readonly userSurfaceRoot: string;
  /**
   * The settings files, in precedence order (repo, then the local sibling),
   * each with its SCOPE — a pattern out of the gitignored sibling may not
   * change what a teammate on this commit is scored for.
   */
  readonly settingsSources: readonly SettingsSource[];
  /** The layout's own codec — this module does not know the encoding. */
  readonly parseSettings: (text: string) => Record<string, unknown>;
  /** {@link RULE_FILE_LEAF_RE}, compiled against the rules dir. */
  readonly ruleRe: RegExp;
  /** A rule file in a folder's own rules dir (`folderRuleFileRe`). */
  readonly folderRuleRe: Readonly<RegExp>;
}

/**
 * `CLAUDE.md` → `CLAUDE.local.md`: the per-machine sibling, DERIVED so the two
 * names cannot drift apart the way a second constant would.
 */
export function localSiblingOf(instructionFile: string): string {
  return siblingNamed(instructionFile, "local");
}

/** The mutable halves of a chain under construction, shared by the passes. */
interface Building {
  readonly files: Readonly<Record<string, string>>;
  readonly loaded: LoadedInstruction[];
  readonly unloaded: UnloadedInstruction[];
  readonly imports: NamedImport[];
  /**
   * The settings source that excludes `path`, or `undefined`. A VERDICT rather
   * than a boolean, because the caller has to know whether the pattern came
   * from a file a teammate also has — see `NotLoadedReason` in core.
   */
  readonly excluderOf: (path: string) => SettingsSource | undefined;
}

/** Into `loaded`, or into `unloaded` with the settings reason; absent → nothing. */
function take(
  b: Building,
  path: string,
  entry: Omit<LoadedInstruction, "path">,
): void {
  if (b.files[path] === undefined) return;
  const excluder = b.excluderOf(path);
  if (excluder !== undefined) {
    b.unloaded.push({
      path,
      ...entry,
      reason: {
        kind: "excluded-by-settings",
        key: EXCLUDES_KEY,
        by: excluder.path,
        byScope: excluder.scope,
      },
    });
    return;
  }
  b.loaded.push({ path, ...entry });
}

/**
 * Into `unloaded` as loading on demand — unless a `claudeMdExcludes` pattern
 * names it, and then with that reason. The harness never loads an excluded
 * file, so the on-demand check must not weigh it; before this, both on-demand
 * passes skipped the exclusion and filed such a file as on-demand.
 */
function defer(
  b: Building,
  path: string,
  entry: Omit<LoadedInstruction, "path"> & {
    readonly when: "path-scoped" | "subdirectory";
  },
): void {
  const { when, ...loaded } = entry;
  const excluder = b.excluderOf(path);
  b.unloaded.push({
    path,
    ...loaded,
    reason: excluder
      ? {
          kind: "excluded-by-settings",
          key: EXCLUDES_KEY,
          by: excluder.path,
          byScope: excluder.scope,
        }
      : { kind: "on-demand", when },
  });
}

/**
 * Every file under the rules dir: loaded, unless it declares a `paths:` scope.
 *
 * 🔴 THE CLAUDE CODE OVER-REPORT, FIXED HERE. A `paths:`-scoped rule is included
 * when Claude reads a matching file, not at launch, so counting it as
 * always-loaded inflated the one number this whole feature reports. Sorted by
 * path for determinism; the vendor states that the files are concatenated, not
 * in which order the project-scope ones arrive.
 */
function takeRules(b: Building, ruleRe: RegExp): void {
  for (const path of Object.keys(b.files).sort()) {
    if (!ruleRe.test(path)) continue;
    const text = b.files[path];
    if (text === undefined) continue;
    if (isPathScoped(text)) {
      defer(b, path, { role: "rule", scope: "repo", when: "path-scoped" });
      continue;
    }
    take(b, path, { role: "rule", scope: "repo" });
  }
}

/**
 * Every rule file in a FOLDER's own rules dir, IF the caller handed one over:
 * on demand, `subdirectory` when unscoped and `path-scoped` with `paths:`. Like
 * {@link takeSubdirectories}, the domain's bound never enumerates one; only
 * the on-demand walk hands these over. Runs after the imports pass for the
 * same reason that pass does: a rule file a loaded file imports is taken there.
 */
function takeFolderRules(
  b: Readonly<Building>,
  folderRuleRe: Readonly<RegExp>,
): void {
  const named = new Set([...b.loaded, ...b.unloaded].map((e) => e.path));
  // A plain sort, not remeda's `sortBy`: this module is on the hook runtime's path and remeda
  // is 179 files to load on every tool call (src/hook-runtime-graph.test.ts).
  const rules = Object.entries(b.files)
    .filter(([path]) => !named.has(path) && folderRuleRe.test(path))
    .sort(([a], [z]) => Number(a > z) - Number(a < z));
  rules.forEach(([path, text]) => {
    defer(b, path, {
      role: "rule",
      scope: "repo",
      when: isPathScoped(text) ? "path-scoped" : "subdirectory",
    });
  });
}

/**
 * A subdirectory's own instruction file, IF the caller handed one over.
 *
 * The domain's bound never enumerates one ({@link INSTRUCTION_SHAPES}), so this
 * is reached only by a caller holding a wider map — and then the honest answer
 * is "included when Claude reads files in those subdirectories", not "always".
 *
 * 🔴 `AGENTS.md` GETS THE SAME TREATMENT AS A `paths:`-SCOPED RULE, and the
 * vendor puts the two in the same list for the same reason — neither is read at
 * launch: "As Claude works in subdirectories: a subdirectory's `AGENTS.md`,
 * when Claude opens a file there with the Read tool". Counting one would inflate
 * the single number this feature exists to report, which is the over-report
 * `alwaysLoaded` shipped.
 *
 * 🔴 THE VENDOR'S EXTRA CONDITION IS NOT MODELLED, AND THE REASON IS A
 * MEASUREMENT RATHER THAN A PREFERENCE. "…when Claude opens a file there with
 * the Read tool AND THAT SUBDIRECTORY HAS NONE OF THE THREE `CLAUDE.md` FILES
 * OF ITS OWN": with one of them beside it, a nested `AGENTS.md` is never read
 * at all rather than read on demand. Both answers weigh zero, so the only thing
 * at stake is the printed REASON — which is worth getting right, since "same
 * number, confident wrong reason" is the class {@link isNeverRead} exists for.
 *
 * ⚠️ IT CANNOT BE ANSWERED FROM THE MAP THIS METHOD IS HANDED. Its only
 * caller, `boundedInstructionFiles` (`surface-discovery-fs.ts`), builds the map
 * over either view as `instructionCandidatePaths(...)` UNION the paths the
 * imports pass resolved — nothing else. `instructionCandidatePaths` keeps
 * `^[^/]+\\.md$` and `^\\.[^/]+\\/[^/]+\\.md$`, so NO `<dir>/…` path is ever a
 * candidate. A subdirectory `AGENTS.md` therefore reaches this loop only
 * because something IMPORTED it, and its sibling `<dir>/CLAUDE.md` is in the
 * map only if something imported that too. Absence of the sibling carries no
 * information at all, so a supersede verdict built on it would be a guess
 * wearing a vendor quote.
 *
 * 🔴 AND WIDENING THE BOUND TO GET IT WOULD BE THE WRONG TRADE. The bound is
 * what stops registering an adapter from widening the read in someone else's
 * repository — the construction this whole port rests on. Enumerating every
 * directory's `CLAUDE.md` family to decide a printed reason on a file that
 * weighs nothing spends the load-bearing thing on a cosmetic one. So the
 * condition is declared here, unmodelled, and the file keeps the honest
 * "on-demand": it says what this chain knows, not what the loader would do.
 *
 * ✅ HALF OF IT IS NOW ANSWERED, BY THE ONE CALLER THAT READS FOLDERS. The
 * on-demand check (`core/on-demand-limits.ts`) hands over every folder's
 * instruction files, so for it a sibling's PRESENCE is information:
 * {@link folderSuperseder} files such an `AGENTS.md` as superseded. Absence
 * still is not, for a bounded map — a missing sibling leaves the file on
 * demand, which over-reports rather than hides.
 *
 * ⚠️ AND THE CONDITION IS MOOT FOR AN IMPORTED FILE, WHICH IS WHY THIS PASS NOW
 * RUNS LAST. A `<dir>/CLAUDE.md` that something `@`-imports is taken by the
 * imports pass before this loop sees it, so the only paths reaching here are
 * the ones nothing imported — the ones the condition was always about. The
 * ordering, and the bug that came from the other order, are stated at the call.
 *
 * `reserved` holds the paths this chain owns at the root level. Without it, a
 * `.claude/AGENTS.md` that the supersede pass has not yet classified would be
 * read as a SUBDIRECTORY file, because it has a slash and the right basename —
 * and the dot-directory is not a subdirectory of the project in the vendor's
 * sense. It is empty-set-safe: every root candidate is already in `named` on
 * the paths that reach this today.
 *
 * `ruleRe` holds a folder's rules dir back for {@link takeFolderRules}: a file
 * there is a rule whatever its name, so a `pkg/.claude/rules/AGENTS.md` beside
 * a `pkg/.claude/rules/CLAUDE.md` is weighed as a rule, never superseded.
 */
function takeSubdirectories(b: Building, pass: SubdirectoryPass): void {
  const named = new Set([...b.loaded, ...b.unloaded].map((e) => e.path));
  for (const path of Object.keys(b.files).sort()) {
    if (named.has(path) || pass.reserved.has(path) || !path.includes("/")) {
      continue;
    }
    if (pass.ruleRe.test(path) || isNeverRead(path)) continue;
    if (!pass.leafNames.has(path.slice(path.lastIndexOf("/") + 1))) continue;
    const by = folderSuperseder(b, path);
    if (!by) {
      defer(b, path, { role: "root", scope: "repo", when: "subdirectory" });
    } else {
      b.unloaded.push({
        path,
        role: "root",
        scope: "repo",
        reason: { kind: "superseded", by: by.path, byScope: by.scope },
      });
    }
  }
}

/** What {@link takeSubdirectories} claims, and what it leaves to others. */
interface SubdirectoryPass {
  /** The instruction-file basenames this pass recognises. */
  readonly leafNames: ReadonlySet<string>;
  /** Root-level paths this chain owns, never a subdirectory file. */
  readonly reserved: ReadonlySet<string>;
  /** A folder's rules dir, left to {@link takeFolderRules}. */
  readonly ruleRe: Readonly<RegExp>;
}

/**
 * The folder's own `CLAUDE.md` family member that keeps the folder's
 * `AGENTS.md` from ever being read — the vendor's extra condition, quoted in
 * the header above. It is answerable only for a caller that read the folder:
 * the on-demand check hands over every folder's instruction files, so a
 * sibling's PRESENCE is information there (its absence still is not, for a
 * bounded map, which is why a missing sibling leaves the file on demand).
 */
function folderSuperseder(b: Building, path: string): Superseder | undefined {
  if (!path.endsWith(`/${AGENTS_FILE}`)) return undefined;
  const dir = path.slice(0, path.lastIndexOf("/"));
  const family: readonly Superseder[] = [
    { path: `${dir}/CLAUDE.md`, scope: "repo" },
    { path: `${dir}/.claude/CLAUDE.md`, scope: "repo" },
    { path: `${dir}/CLAUDE.local.md`, scope: "local" },
  ];
  return family.find(
    (c) => Object.hasOwn(b.files, c.path) && !b.excluderOf(c.path),
  );
}

/** One of the three files whose presence turns `AGENTS.md` off, and its scope. */
interface Superseder {
  readonly path: string;
  readonly scope: InstructionScope;
}

/**
 * Which file, if any, stops this repository's `AGENTS.md` being read — vendor:
 * "a `CLAUDE.md`, `.claude/CLAUDE.md`, or `CLAUDE.local.md` in your working
 * directory or any directory above it".
 *
 * 🔴 AN EXCLUDED `CLAUDE.md` DOES NOT SUPERSEDE, AND THAT IS A MEASUREMENT.
 * Two vendor rules meet here and the vendor composes neither: the supersede
 * rule is phrased about files you HAVE ("look for a `CLAUDE.md`… if you find
 * one"), while `claudeMdExcludes` takes a file out of the chain without taking
 * it off the disk. The page answers neither way, so this was run rather than
 * argued — Claude Code **2.1.278**, fixtures and runner under
 * `test/fixtures/instruction-chain-vendor/`, each file holding a codeword the
 * model is then asked to recite with the file-reading tools denied:
 *
 *   c0  both files, no settings                  → ALPHA only. Supersede happens at all.
 *   c1  `claudeMdExcludes` hides the CLAUDE.md   → **BETA, and no ALPHA**. The AGENTS.md LOADS.
 *   c3  root hidden, `.claude/CLAUDE.md` kept    → GAMMA only. A SURVIVING candidate still supersedes.
 *
 * c0 is the control: without it, c1 is a reading of an instrument nobody
 * checked. c3 is what fixes the SHAPE of the fix — the answer is not "ignore
 * exclusions", it is "the first candidate that is present AND not excluded",
 * and the survivor is what gets named in `by`. Hence the predicate below
 * rather than a boolean bypass.
 *
 * 🔴 AND THE OBVIOUS INSTRUMENT IS THE WRONG ONE, which is worth a line here
 * because it nearly reversed this conclusion. An `InstructionsLoaded` hook
 * looks like the exact tool for the job and is BLIND TO `AGENTS.md`: case c2 —
 * a repository holding only an `AGENTS.md` — recites BETA (so the file
 * plainly loaded) while the hook logs NOTHING. Read on the hook alone, c1's
 * silence says "nothing loaded" and this whole function stays as it was. The
 * silence is a fact about the hook. Both instruments are in the runner, with
 * c2 as the case that tells them apart.
 *
 * ⚠️ WHAT THE MEASUREMENT DOES NOT COVER: it was taken on ONE build, and the
 * vendor has already reversed a neighbouring fact once (`AGENTS.md` auto-load,
 * v2.1.277). So the build number is part of the claim, not decoration. Re-run
 * the fixtures before trusting this on a much later version.
 *
 * 🔴 A COMMITTED SUPERSEDER WINS OVER THE PER-MACHINE ONE, and the order of
 * this array is the whole of that rule. Both can be present; picking the local
 * file then would put `AGENTS.md` into `committedTotal`, claiming a teammate
 * loads it — but that teammate has the `CLAUDE.md`, so they do not. The
 * per-machine file is therefore last, and only answers when nothing committed
 * did.
 *
 * ⚠️ THIS ASSUMES THE DEFAULT MODE, AND THE REPOSITORY CANNOT CONFIRM IT. The
 * vendor's `claude-md-or-agents-md` (default) is what supersedes at all;
 * `claude-md-and-agents-md` loads both families and supersedes nothing, and
 * `managed-only` loads neither. The setting is read only from user-level, a
 * `--settings` file or managed settings — "Claude Code ignores it in project
 * and local settings files" — so a repo scan cannot see it, and the same
 * commit therefore loads a different instruction set for two different people
 * with no file in the tree saying which. Nothing in this function can close
 * that; it is the module header's limit 1, restated at the line that assumes.
 *
 * ⚠️ AND THE THREE NON-COUNTING FILES ARE ABSENT BY CONSTRUCTION, not by an
 * omission: `~/.claude/CLAUDE.md` and a managed `CLAUDE.md` are outside a
 * repository audit entirely (reading `~` for a grade is wrong on its face), and
 * `.claude/rules/` files "keep loading alongside `AGENTS.md`" — they are taken
 * by {@link takeRules} in both modes and are not consulted here. Stated because
 * a reader who adds the rules dir to this array would turn `AGENTS.md` off in
 * every repository that has one.
 */
function supersederOf(
  files: Readonly<Record<string, string>>,
  input: ClaudeCodeChainInput,
  isExcluded: (path: string) => boolean,
): Superseder | undefined {
  const candidates: readonly Superseder[] = [
    { path: input.instructionFile, scope: "repo" },
    {
      path: `${input.userSurfaceRoot}/${input.instructionFile}`,
      scope: "repo",
    },
    { path: localSiblingOf(input.instructionFile), scope: "local" },
  ];
  // PRESENT AND NOT EXCLUDED — c3 is why both halves are here. A bypass that
  // just skipped the check when anything was excluded would name the wrong
  // file in `by`, or none at all, in a repo that excludes one candidate and
  // keeps another.
  return candidates.find(
    (c) => files[c.path] !== undefined && !isExcluded(c.path),
  );
}

/** One loaded file's `@import` tokens, reported only — never taken. */
function nameImportsOf(b: Building, entry: LoadedInstruction): void {
  const text = b.files[entry.path];
  if (text === undefined) return;
  const named = importTokens(text)
    .filter(({ token }) => isRepoRootedImport(token.slice(1)))
    .map(({ token, line }) => ({
      path: resolveImportPath(entry.path, token.slice(1)),
      token,
      from: entry.path,
      fromScope: entry.scope,
      line,
    }))
    .filter(
      (n) => !b.imports.some((m) => m.path === n.path && m.from === n.from),
    );
  b.imports.push(...named);
}

/** One loaded file's `@import` tokens: reported, and TAKEN when already present. */
function takeImportsOf(b: Building, entry: LoadedInstruction): void {
  const text = b.files[entry.path];
  if (text === undefined) return;
  const known = new Set([...b.loaded, ...b.unloaded].map((e) => e.path));
  for (const { token, line } of importTokens(text)) {
    // The token as WRITTEN carries the `@`; the path is what it resolves to —
    // against the IMPORTING FILE's directory, measured, see `resolveImportPath`.
    const written = token.slice(1);
    if (!isRepoRootedImport(written)) continue;
    const path = resolveImportPath(entry.path, written);
    if (!b.imports.some((n) => n.path === path && n.from === entry.path)) {
      b.imports.push({
        path,
        token,
        from: entry.path,
        fromScope: entry.scope,
        line,
      });
    }
    if (b.files[path] === undefined || known.has(path)) continue;
    // The importer's scope is INHERITED: a committed file pulled in only by
    // `CLAUDE.local.md` does not load for a teammate, so it must not be in the
    // committed total either. And `via` travels with it, so the report can say
    // WHY a file nobody expected is in the count.
    //
    // 🔴 EXCEPT WHEN THE IMPORTED FILE IS ONE MACHINE'S BY NAME, which is not a
    // hypothetical: `@AGENTS.local.md` is one of the three real imports in the
    // measured 214-file corpus. Inheriting `repo` there would put a gitignored
    // file into a published `committedTotal` — the browser twin reads a GitHub
    // tree and can never see it, so the CLI and the browser would disagree
    // about the same commit. That is the defect `InstructionScope` exists to
    // prevent, and a token in a committed file does not make the target
    // committed. Inheritance still applies in the other direction: a `local`
    // importer keeps `local`, because `"local"` is the narrower answer.
    //
    // ⏳ THIS LINE DOES NOT DECIDE WHETHER THE TOKEN SHOULD LOAD AT ALL — that
    // is the open question at `isNeverRead`, and this predicate is right under
    // either of its answers. See the note there before "simplifying" this.
    take(b, path, {
      role: "import",
      scope: isPerMachineName(path) ? "local" : entry.scope,
      via: { from: entry.path, token },
    });
  }
}

export function claudeCodeInstructionChain(
  files: Readonly<Record<string, string>>,
  input: ClaudeCodeChainInput,
): InstructionChain {
  // PER SOURCE, not flattened. Flattening lost which file a pattern came from,
  // and that is the whole fact `byScope` needs — see the measurement on
  // `excluded-by-settings` in core.
  const excluders = input.settingsSources.map((source) => ({
    source,
    matchers: compileExcludes(
      excludesIn(files[source.path], input.parseSettings),
    ),
  }));
  const b: Building = {
    files,
    loaded: [],
    unloaded: [],
    imports: [],
    excluderOf: (path) =>
      excluders.find((e) => e.matchers.some((m) => m.match(path)))?.source,
  };

  // ORDER. The one ordering fact the vendor states is that the local file is
  // LAST — "the last thing Claude reads at that level" — so it is taken after
  // the rules rather than beside the root file it is named for.
  take(b, input.instructionFile, { role: "root", scope: "repo" });
  take(b, `${input.userSurfaceRoot}/${input.instructionFile}`, {
    role: "root",
    scope: "repo",
  });

  // THE CROSS-FAMILY SWITCH. "At session start: every `AGENTS.md` and
  // `.claude/AGENTS.md` in your working directory" — but only "when you have no
  // CLAUDE.md in your working directory or above it". Both spellings, in the
  // same root-then-dot-directory order as the two takes above; the vendor states
  // no order BETWEEN them, and it cannot matter to a sum.
  const superseder = supersederOf(
    files,
    input,
    (p) => b.excluderOf(p) !== undefined,
  );
  const crossToolPaths = [
    AGENTS_FILE,
    `${input.userSurfaceRoot}/${AGENTS_FILE}`,
  ];
  if (superseder === undefined) {
    for (const path of crossToolPaths) {
      take(b, path, { role: "root", scope: "repo" });
    }
  }

  takeRules(b, input.ruleRe);
  take(b, localSiblingOf(input.instructionFile), {
    role: "root-local",
    scope: "local",
  });

  // THE IMPORTS PASS, ONE LEVEL. It reads a SNAPSHOT of what is loaded so far,
  // so a file pulled in by an import is not itself scanned for imports — see
  // `resolveImports` in the core for the corpus measurement behind that, and for
  // what it costs. Every path reported literally occurs in the file that names
  // it, which is the property that keeps this from being a widening the ADAPTER
  // chose rather than one the repo owner wrote.
  //
  // 🔴 IT RUNS BEFORE THE SUPERSEDE VERDICT, AND THAT ORDER IS A VENDOR ROW
  // RATHER THAN A CONVENIENCE. The third row of the vendor's own table reads:
  // "A `CLAUDE.md` that already imports `AGENTS.md`" → "Your `CLAUDE.md`, with
  // `AGENTS.md` included through the import". So the idiom four of the six real
  // imports in the measured corpus use — a `CLAUDE.md` holding `@AGENTS.md` —
  // still LOADS that file, and marking it superseded first would have deleted
  // the whole redirect finding. Both passes see `known`, so whichever gets there
  // first owns the entry; this one is meant to.
  //
  // It also settles the two vendor sentences about what happens INSIDE an
  // `AGENTS.md` at no extra cost, because both passes are role-blind: "`@path`
  // imports are expanded" is this loop over any loaded entry, and
  // "`claudeMdExcludes` patterns apply" is `take` above. Asserted rather than
  // assumed — `instruction-chain.test.ts` runs each against an `AGENTS.md` that
  // got in as a ROOT file, since a role-keyed version of either would pass every
  // `CLAUDE.md` case and fail exactly those two.
  const firstHop = [...b.loaded];
  for (const entry of firstHop) takeImportsOf(b, entry);
  // THE SECOND HOP IS NAMED, NEVER TAKEN. One level is what this reads (the
  // corpus measurement is on `resolveImports`), but the vendor follows up to
  // four, so an imported file's own tokens are real weight this number lacks.
  // Recording them as imports — not loading them — lets the weight list them
  // as unread instead of silently dropping them.
  for (const entry of b.loaded.filter((e) => !firstHop.includes(e))) {
    nameImportsOf(b, entry);
  }

  // THE SUBDIRECTORY PASS, AFTER THE IMPORTS AND NOT BEFORE THEM. Order is the
  // whole of a fixed bug: this pass claims ANY slash path whose leaf is an
  // instruction name, and `takeImportsOf` skips a path already `known`. Running
  // it first therefore swallowed `@pkg/CLAUDE.md` and `@pkg/AGENTS.md` — a
  // file the root instruction file literally imports, which the loader expands
  // at session start (measured on 2.1.278, case `q2-import`: an `InstructionsLoaded` entry reading
  // `pkg/CLAUDE.md | load_reason: include | parent_file_path: CLAUDE.md`) — and
  // filed it `on-demand/subdirectory`, dropping its bytes from BOTH totals. Only
  // the leaf name decided it, so `@pkg/style.md` was counted and `@pkg/CLAUDE.md`
  // was not: the same import, reported two ways.
  //
  // 🔴 THE FIX IS THE ORDER, NOT A CONDITION, and that is why it is cheap. A
  // sibling test — "is there a `pkg/CLAUDE.md` next to this `pkg/AGENTS.md`" —
  // is the shape this pass CANNOT answer (see its own header: no `<dir>/…` path
  // is ever a candidate, so absence carries no information). Letting the imports
  // pass go first makes the question moot BY CONSTRUCTION: an imported file is
  // taken because a token names it, and what this pass then sees is exactly the
  // set nothing imported. The bound is untouched — no new path is read.
  takeSubdirectories(b, {
    leafNames: new Set([input.instructionFile, AGENTS_FILE]),
    reserved: new Set(crossToolPaths),
    ruleRe: input.folderRuleRe,
  });
  takeFolderRules(b, input.folderRuleRe);

  // THE VERDICT, LAST: anything cross-tool that the passes above did not claim
  // is present, unread, and the reason is a file rather than a setting. `scope`
  // stays `"repo"` — this IS a committed file — and `byScope` carries whether
  // the thing that silenced it is committed too, which is what decides whether a
  // teammate loads it. See `weighInstructions`.
  if (superseder !== undefined) {
    const named = new Set([...b.loaded, ...b.unloaded].map((e) => e.path));
    for (const path of crossToolPaths) {
      if (b.files[path] === undefined || named.has(path)) continue;
      b.unloaded.push({
        path,
        role: "root",
        scope: "repo",
        reason: {
          kind: "superseded",
          by: superseder.path,
          byScope: superseder.scope,
        },
      });
    }
  }

  return {
    loaded: b.loaded,
    unloaded: b.unloaded,
    imports: b.imports,
    patterns: [],
    // A loaded file that is NOTHING BUT imports is a redirect, not instructions
    // — reported as a shape so the report can say so instead of printing the
    // reassuring size of a fourteen-byte pointer.
    redirects: b.loaded.flatMap((entry) => {
      const text = files[entry.path];
      if (text === undefined || !isPureRedirect(text)) return [];
      const to = b.imports
        .filter((i) => i.from === entry.path)
        .map((i) => i.path);
      return to.length === 0 ? [] : [{ path: entry.path, to }];
    }),
  };
}
