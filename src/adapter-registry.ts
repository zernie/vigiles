/**
 * Adapter registry — the composition-root list the CLI uses to auto-detect which
 * harness a repo targets. The library API selects an adapter by import
 * (`testbud/harness/claude-code`); the CLI can't, so it walks this registry. Claude Code
 * is the default, so detection is backwards-compatible: an undetected repo (or a
 * repo with no adapter markers) resolves to Claude Code exactly as before.
 *
 * Adding a harness = add its `HarnessAdapter` to `ADAPTERS` (and a
 * `testbud/<harness>` export). Order matters only if two adapters could both
 * match a repo; `detect()` returns a specificity score so the strongest signal
 * wins regardless of order.
 */
import { existsSync, readdirSync, type Dirent } from "node:fs";
import { join } from "node:path";

import type { HarnessAdapter } from "./core/adapter.js";
import type { TestableAdapter } from "./core/harness-test-spec.js";
import type { HarnessDeclaration } from "./core/types.js";
import { normalizeSurfaceRoots } from "./core/surface-scopes.js";
import { detectInstructionMirror } from "./core/compose.js";
import {
  harnessEvidence,
  type HarnessEvidence,
} from "./core/harness-evidence.js";
import {
  harnessSecretFiles,
  type HarnessSecretFiles,
} from "./core/harness-secrets.js";
import { excludeSet, excludedBy } from "./exclude.js";
import { claudeCodeAdapter } from "./adapters/claude-code/adapter.js";
import { codexAdapter } from "./adapters/codex/adapter.js";

/**
 * The default adapter on its harness-testing arm, for a harness-agnostic test
 * that drives `runHarnessTest(adapter, spec)` without naming a harness.
 */
export const defaultHarnessTestAdapter =
  claudeCodeAdapter satisfies TestableAdapter;

/**
 * The default adapter's own type, so a harness-agnostic spec (an eval arm's
 * `extensions`) is typed by what that harness loads, not by any string.
 */
export type DefaultTestAdapter = typeof defaultHarnessTestAdapter;

/** The default adapter when detection finds no harness markers. */
export const defaultAdapter: HarnessAdapter = defaultHarnessTestAdapter;

/**
 * All registered adapters. detect() specificity (not order) breaks ties.
 *
 * 🔴 `as const satisfies`, NOT a `readonly HarnessAdapter[]` ANNOTATION, and the
 * difference is the whole of {@link HarnessName}. An annotation widens
 * `name: "claude-code"` to `string`, so the registry cannot say which names
 * exist and every consumer that needed to know had to write the list out again
 * — which is how `ProbeHarness = "claude-code" | "codex"` and the lint rule's
 * `DEFAULT_NAMES` came to be hand-maintained copies of this array. `satisfies`
 * keeps the literal types while still checking each element against the port.
 */
export const ADAPTERS = [
  claudeCodeAdapter,
  codexAdapter,
] as const satisfies readonly HarnessAdapter[];

/**
 * Every registered harness's login files (HOME-relative), as each adapter's
 * runtime declares them: what the real confiner denies to every confined run.
 * All of them, not the detected harness's: a confined hook of one harness's
 * plugin can read another harness's login just as well. A function, so a
 * module that imports the registry inside an import cycle reads `ADAPTERS`
 * only once it is initialised.
 */
export function registeredHarnessSecrets(): HarnessSecretFiles {
  return harnessSecretFiles(ADAPTERS.map((a) => a.runtime));
}

/**
 * Every registered harness name, derived from {@link ADAPTERS} — `"claude-code"
 * | "codex"` today, and whatever the array holds tomorrow.
 *
 * ⚠️ WHAT THIS DOES NOT CATCH, stated because the type looks stronger than it
 * is: two adapters declaring the SAME name collapse the union silently (a union
 * of duplicates is that one member), so this type would still read
 * `"claude-code" | "codex"` with three adapters registered and two of them
 * called `codex`. `adapter-contract.test.ts` asserts the set size instead —
 * a test, because there is no type-level cardinality to assert against.
 *
 * ⚠️ AND IT IS NOT A CEILING ON COMPARING NAMES. A branded or literal string is
 * still comparable to a string literal in TypeScript (`===` uses comparability,
 * not assignability — measured in the redesign's section 7), so this type cannot
 * make `adapter.name === "codex"` an error. What stops that is the
 * `local/no-harness-names` lint rule; what this type does is remove the REASON
 * to write such a comparison, by letting the one list be the only list.
 */
export type HarnessName = (typeof ADAPTERS)[number]["name"];

/** The result of auto-detecting a harness from a repo's layout. */
export interface DetectResult {
  readonly adapter: HarnessAdapter;
  /** True when detection found no harness markers and fell back to the default. */
  readonly fallback: boolean;
  /**
   * Other adapters that matched at the same top specificity — a non-empty list
   * means the repo looks like more than one harness (e.g. a CLAUDE.md + an
   * AGENTS.md), so the pick is ambiguous; resolve with `--harness`.
   */
  readonly ambiguousWith: readonly string[];
}

/**
 * Auto-detect the harness for a repo at `root` by highest detect() specificity.
 *
 * SCOPE (2026-07-21): `testbud audit` is CLAUDE-CODE-FOCUSED for now. This is
 * file-marker detection (a specificity score); it picks ONE harness (or the CC
 * default) and reports `ambiguousWith` when several genuinely match. Mirror-collapse
 * (below) is done; the rest — treating a LONE `AGENTS.md` (an AAIF cross-tool
 * standard, not a Codex signal) as harness-agnostic, and auditing ALL detected
 * harnesses (shared-once + per-harness slice) — is DEFERRED. Full design + research:
 * `research/audit-harness-dx.md`.
 */
export function detectAdapterResult(root: string): DetectResult {
  // 🔴 THE DOMAIN OWNS THE FILESYSTEM, THE ADAPTER OWNS THE QUESTION. `detect`
  // used to be handed `root` and reach for `node:fs` itself, so an adapter
  // could enumerate anything under it — the inversion `claims` exists to
  // prevent, sitting right next to it. This predicate is the whole of what an
  // adapter can do, and `adapter-properties.test.ts` asserts each one asks only
  // about paths its own `claims` covers.
  const exists = (repoRelative: string): boolean =>
    existsSync(join(root, repoRelative));
  const scored = ADAPTERS.map((a) => ({ a, signal: a.detect(exists) })).filter(
    (s) => s.signal.specificity > 0,
  );
  if (scored.length === 0) {
    return { adapter: defaultAdapter, fallback: true, ambiguousWith: [] };
  }
  const top = Math.max(...scored.map((s) => s.signal.specificity));
  const atTop = scored.filter((s) => s.signal.specificity === top);
  let winners = atTop.map((s) => s.a);

  // Mirror-collapse: the only false-"both" tie is at the weak instruction-file level
  // (top === 1 — Claude Code via CLAUDE.md, Codex via AGENTS.md). When those two files
  // are a MIRROR (symlink or byte-identical, per detectInstructionMirror), that's ONE
  // logical config, not two harnesses — `AGENTS.md` is a cross-tool standard bridged to
  // CLAUDE.md, not an independent Codex target (research/audit-harness-dx.md). Drop codex
  // so it resolves to Claude Code without a spurious "matches claude-code, codex" notice.
  // A genuine dual instruction file (different content, or a real .codex/config.toml at
  // score 3) is NOT a mirror at top 1 → stays ambiguous, exactly as it should.
  //
  // 🔴 IT USED TO NAME A HARNESS TO DO THIS — `winners.some(w => w.name ===
  // "codex")` and then `filter(w => w.name !== "codex")`, in the composition
  // root, with the tie-break decided by which literal was typed here. What the
  // rule is actually about is the KIND of marker that matched, which is what
  // `DetectSignal.via` now carries: every winner matched only by its
  // instruction file, and those files are a mirror, so it is one config. A
  // third harness reading `AGENTS.md` now collapses correctly with no edit
  // here. Which single adapter survives is settled just below.
  if (
    winners.length > 1 &&
    atTop.every((s) => s.signal.via === "instruction-file")
  ) {
    if (detectInstructionMirror(root) !== null) {
      // 🔴 THE MIRROR SAYS THESE ARE ONE CONFIG. IT DOES NOT SAY WHOSE — and a
      // first draft of this collapse read the symlink's DIRECTION as if it did,
      // keeping whichever adapter reads the link's real target. That silently
      // reversed a repo with `CLAUDE.md -> AGENTS.md`: the audit selected the
      // AGENTS-reading harness and then looked for its surfaces, missing
      // `.claude/skills` entirely. The direction is a BRIDGING artifact — an
      // AGENTS-first repository adds the `CLAUDE.md` link precisely so that
      // Claude Code works — so if anything it is evidence FOR the linking
      // side, and certainly not against it. Byte-identical mirrors (what
      // rulesync and Ruler produce) carry no direction at all, which is the
      // same problem with the ambiguity visible instead of hidden.
      //
      // So BOTH shapes are treated the same way: the collapse still has to
      // produce ONE answer, because that is its whole job — the files are one
      // config, and a "matches claude-code, codex" notice would be wrong — and
      // the tie is broken by REGISTRY ORDER, deterministically, with the reason
      // written here rather than left to whoever reads `winners[0]` later.
      // That is the answer this repository shipped before the collapse was
      // rewritten to stop naming a harness, reached without comparing a name
      // against a literal in this file.
      //
      // ⏳ WHAT IS GENUINELY OPEN, stated rather than buried: a repository that
      // means an AGENTS-reading harness AND keeps a `CLAUDE.md` bridge has no
      // way to say so at this level, and registry order will answer Claude
      // Code. The signal that would settle it is a STRONGER marker (a real
      // `.codex/config.toml`, an explicit `harness` in config, `--harness=`),
      // all of which already outrank this branch — `atTop.every(via ===
      // "instruction-file")` is exactly the guard that keeps them from
      // reaching here. Guessing from the link direction is not a substitute.
      winners = [winners[0]];
    }
  }

  return {
    adapter: winners[0],
    fallback: false,
    ambiguousWith: winners.slice(1).map((a) => a.name),
  };
}

/**
 * The detected adapter (highest specificity), else the default (Claude Code).
 *
 * ⚠️ LEGACY, KEPT FOR CALLERS THAT NEVER GRADE AND NEVER WRITE CONFIG: the hook
 * runtime (`src/hook-runtime.ts`, via {@link resolveAdapter}), the records
 * recorder and the edit nudge (`harnessLayoutFor` in `src/cli-main.ts`), and
 * the leaderboard (`src/leaderboard.ts`). A hook may not start refusing on a
 * repository that only has an `AGENTS.md`, so they keep this guess for now
 * (#1025). Everything that grades or writes goes through
 * {@link resolveHarnessSelection}, which refuses to guess.
 */
export function detectAdapter(root: string): HarnessAdapter {
  return detectAdapterResult(root).adapter;
}

/**
 * Short-name aliases accepted anywhere a harness name is supplied (config,
 * `--harness=`). `init` historically uses `"claude"`; the canonical adapter name
 * is `"claude-code"`. Normalizing here keeps selection and the registry in sync.
 */
const HARNESS_ALIASES: Readonly<Record<string, string>> = {
  claude: "claude-code",
};

/** Lower-case, trim, and map a short alias to its canonical adapter name. */
export function normalizeHarnessName(name: string): string {
  const n = name.trim().toLowerCase();
  return HARNESS_ALIASES[n] ?? n;
}

/** Look up a registered adapter by `name` (alias-aware, e.g. `claude`). */
export function getAdapter(name: string): HarnessAdapter | undefined {
  const canonical = normalizeHarnessName(name);
  return ADAPTERS.find((a) => a.name === canonical);
}

/**
 * The adapter whose instruction file is `filename` (e.g. `AGENTS.md` → codex,
 * `CLAUDE.md` → claude-code), if any. The per-spec disambiguation signal: a
 * `<file>.spec.ts` compiles a `<file>` instruction file, so the filename names
 * the harness more specifically than config/detect for THAT spec.
 */
export function adapterForInstructionFile(
  filename: string,
): HarnessAdapter | undefined {
  return ADAPTERS.find((a) => a.layout.instructionFile === filename);
}

/**
 * Resolve the adapter for a command: an explicit `--harness <name>` wins (throws
 * if unknown); otherwise auto-detect from `root`. The single entry point the CLI
 * uses so detection + override live in one place.
 */
export function resolveAdapter(root: string, harness?: string): HarnessAdapter {
  if (harness !== undefined && harness !== "") {
    const a = getAdapter(harness);
    if (!a) {
      const known = ADAPTERS.map((x) => x.name).join(", ");
      throw new Error(`Unknown harness "${harness}". Known: ${known}.`);
    }
    return a;
  }
  return detectAdapter(root);
}

/** Normalize a config `harness` value (string | string[]) to a canonical list. */
export function normalizeHarnessList(
  harness?: string | readonly string[],
): string[] {
  if (harness === undefined) return [];
  const arr = Array.isArray(harness) ? harness : [harness as string];
  return arr.map(normalizeHarnessName).filter(Boolean);
}

import {
  selectionOf,
  type HarnessAdapterSet,
  type HarnessSelection,
} from "./harness-selection.js";

export {
  basisText,
  harnessLine,
  harnessRefusal,
  isNeedsChoice,
  selectedAdapter,
  type HarnessAdapterSet,
  type HarnessBasis,
  type HarnessSelection,
  type NeedsChoice,
  type NeedsChoiceReason,
} from "./harness-selection.js";

/**
 * Every FILE under `dir` (repo-relative), sorted, through the exclusion floor
 * (`node_modules`, `.git`, …) — the evidence walk, which only ever looks into a
 * harness's own dot-directories.
 */
function listFilesUnder(root: string, dir: string): readonly string[] {
  const excluded = excludedBy(excludeSet(root, undefined));
  // A link the loader follows (a linked skill folder) is one evidence path when
  // its target exists; it is never walked into, so a cycle cannot loop.
  const entryPaths = (e: Readonly<Dirent>, path: string): readonly string[] => {
    if (e.isSymbolicLink()) return existsSync(join(root, path)) ? [path] : [];
    return e.isDirectory() ? walk(path) : [path];
  };
  const walk = (rel: string): readonly string[] =>
    readdirSync(join(root, rel), { withFileTypes: true })
      .map((e) => ({ e, path: `${rel}/${e.name}` }))
      .filter(({ path }) => !excluded(join(root, path)))
      .flatMap(({ e, path }) => entryPaths(e, path));
  return existsSync(join(root, dir))
    ? [...walk(dir)].sort((a, b) => a.localeCompare(b))
    : [];
}

/** What `root`'s own files say about its harness, judged against {@link ADAPTERS}. */
export function harnessEvidenceAt(root: string): HarnessEvidence {
  return harnessEvidence<HarnessAdapter>(ADAPTERS, {
    exists: (rel) => existsSync(join(root, rel)),
    listFiles: (dir) => listFilesUnder(root, dir),
  });
}

/** The selection `evidence` alone gives, among the registered harnesses. */
export function selectionFromEvidence(
  evidence: HarnessEvidence,
): HarnessSelection {
  return selectionOf(evidence, [ADAPTERS[0], ...ADAPTERS.slice(1)]);
}

/**
 * Resolve the single harness a command should use, with explicit precedence:
 *
 *   1. `--harness=` flag (wins; throws if unknown).
 *   2. `.testbudrc.json#harnesses` naming one harness → it; several → the
 *      first, with a loud notice. A config WITHOUT that key declares nothing.
 *   3. otherwise the repository's OWN files ({@link harnessEvidenceAt}): the
 *      strongest wins, a notice when several harnesses have own files, and
 *      `needs-choice` when only shared files (or none) exist.
 *
 * `configHarness` is parsed once (alias-normalized) at the call site and passed
 * in; this function re-normalizes idempotently so it's safe either way.
 */
export function resolveHarnessSelection(opts: {
  root: string;
  flag?: string;
  configHarness?: string | readonly string[];
}): HarnessSelection {
  const { root, flag, configHarness } = opts;
  if (flag !== undefined && flag !== "") {
    return {
      kind: "one",
      adapter: resolveAdapter(root, flag),
      basis: { kind: "flag" },
    };
  }
  const list = normalizeHarnessList(configHarness);
  return list.length === 0
    ? selectionFromEvidence(harnessEvidenceAt(root))
    : configSelection(root, list);
}

/** A `harnesses` declaration of one harness is `ok`; of several, the first with a notice. */
function configSelection(
  root: string,
  list: readonly string[],
): HarnessSelection {
  const adapter = resolveAdapter(root, list[0]);
  const basis = { kind: "config" } as const;
  return list.length === 1
    ? { kind: "one", adapter, basis }
    : {
        kind: "several",
        adapter,
        basis,
        notice: `repo targets ${list.join(", ")} — compiling for ${adapter.name}; override with --harness=`,
      };
}

/**
 * The FULL adapter set a compile-time INSTALL should fan out to. Unlike
 * `resolveHarnessSelection` (which picks ONE dialect for a single-output compile,
 * since you emit a markdown file in one harness's format), an install writes the
 * SAME artifact into EVERY enabled harness's native config — so a repo targeting
 * both harnesses gets a compiled hook in `.claude/settings.json` AND
 * `.codex/config.toml`, not just the first. Precedence mirrors the single picker:
 *
 *   1. `--harness=` flag → just that one (an explicit override is singular).
 *   2. config `harness` list → ALL of them (the multi-harness fan-out).
 *   3. no config → the repository's own files, through the same selection;
 *      `needs-choice` is passed on and the caller writes nothing.
 *
 * Returns ≥1 adapter, de-duplicated by name (a config that lists a harness twice,
 * or an alias + its canonical, collapses to one install).
 */
export function resolveHarnessAdapters(opts: {
  root: string;
  flag?: string;
  configHarness?: string | readonly string[];
}): HarnessAdapterSet {
  const { root, flag, configHarness } = opts;
  const list = normalizeHarnessList(configHarness);
  if ((flag === undefined || flag === "") && list.length > 1) {
    const seen = new Set<string>();
    const [first, ...rest] = list
      .map((h) => resolveAdapter(root, h))
      .filter((a) => !seen.has(a.name) && seen.add(a.name));
    return { kind: "chosen", adapters: [first, ...rest] };
  }
  const sel = resolveHarnessSelection(opts);
  return sel.kind === "needs-choice"
    ? sel
    : { kind: "chosen", adapters: [sel.adapter] };
}

// ---------------------------------------------------------------------------
// The repo's own declaration — `.testbudrc.json#harnesses` (#240)
// ---------------------------------------------------------------------------

/**
 * One declared harness, resolved: the adapter its KEY names, and the extra
 * surface roots declared under it, normalized.
 *
 * The pair is the whole point of the nested shape. Under the two flat keys the
 * roots were global and the harness list was ordered, so the layout a root was
 * read under was decided by array position; here the layout comes from the key
 * the root sits under, so there is no order to get wrong and nothing to guess.
 */
export interface DeclaredHarness {
  readonly adapter: HarnessAdapter;
  /** Normalized `.testbudrc.json#harnesses.<name>.roots`, in declaration order. */
  readonly roots: readonly string[];
}

/**
 * The declared harness NAMES, in declaration order — the `string[]` every
 * existing single-dialect picker already takes.
 *
 * Deliberately NOT resolving adapters: `resolveHarnessSelection` /
 * `resolveHarnessAdapters` resolve (and throw on) an unknown name themselves,
 * and two places deciding what an unknown name means is how the two error
 * wordings would drift.
 */
export function declaredHarnessNames(
  harnesses?: Readonly<Record<string, HarnessDeclaration>>,
): string[] {
  return normalizeHarnessList(Object.keys(harnesses ?? {}));
}

/**
 * Every declared harness with its roots, in declaration order.
 *
 * Throws on an unknown key, through the SAME `resolveAdapter` the `--harness=`
 * flag goes through — so `{"claud-code": {}}` fails with the identical
 * `Unknown harness "claud-code". Known: claude-code, codex.` a bad flag gets.
 * That was already the loud half of the old shape and it is kept verbatim.
 *
 * Aliases collapse: `{"claude": {"roots":["a"]}, "claude-code": {"roots":["b"]}}`
 * is ONE Claude Code declaration reading both roots, not two competing ones —
 * the same de-duplication `resolveHarnessAdapters` does, extended to carry the
 * union of what each spelling declared.
 */
export function resolveDeclaredHarnesses(
  root: string,
  harnesses?: Readonly<Record<string, HarnessDeclaration>>,
): DeclaredHarness[] {
  const out: Array<{ adapter: HarnessAdapter; roots: string[] }> = [];
  for (const [key, decl] of Object.entries(harnesses ?? {})) {
    const adapter = resolveAdapter(root, key);
    const roots = [...normalizeSurfaceRoots(decl?.roots)];
    const prev = out.find((d) => d.adapter.name === adapter.name);
    if (prev) {
      for (const r of roots) if (!prev.roots.includes(r)) prev.roots.push(r);
    } else {
      out.push({ adapter, roots });
    }
  }
  return out;
}
