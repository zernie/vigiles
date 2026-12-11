/**
 * The `AuditReport` — the versioned JSON contract that IS the audit's product
 * boundary. Everything renders FROM it: the local self-contained HTML report,
 * `audit --json` for CI, and (later) an upload to a hosted dashboard. Because it's
 * the wire format between the CLI and anything downstream, it is VERSIONED
 * (`meta.schemaVersion`) and stable — additive changes only within a version.
 *
 * Pure: `buildAuditReport` assembles the report from the same deterministic pieces
 * the terminal output uses (`auditScore` + `optimize` + the scan inventory) — no
 * re-detection (one-detector-no-drift), no model, no clock (a `generatedAt`
 * timestamp is attached by the CLI at write time, never by this pure builder, so
 * the embedded-in-HTML form stays deterministic).
 */
import {
  auditScore,
  type AuditScore,
  type AuditScoreOptions,
} from "./audit-score.js";
import { optimize, type Recommendation } from "./optimize.js";
import { computeVerdict, type Verdict } from "./audit-verdict.js";
import type { LedgerSummary } from "./observe.js";
import type { AdoptabilityResult } from "./adoptability.js";
import type { ScanReport } from "./scan.js";
import type { MarketplaceInfo } from "./marketplace.js";
import type { PluginScore } from "./score-core.js";
import type { RuleInventoryItem } from "./rule-inventory.js";
import type { RuleRouting } from "./rule-routing.js";
import type { EvidenceCounts } from "./coverage-evidence.js";
import type { DeprecatedKeyFilesFinding } from "./deprecated-key-files.js";
import type { LoadedPart, LoadedPartName } from "./core/always-loaded.js";
import {
  gradedView,
  type FilteredScan,
  type RuleResult,
  type UngradedGroup,
} from "./core/apply-rules.js";

/**
 * The current schema version. Bump only on a BREAKING change to the shape.
 * v2 (2026-07-15): the rule-map `mechanism` enum value for an unrouted rule
 * changed `"compile"` → `"synthesize"` (a non-additive enum change), so a v1
 * consumer that gated on `meta.schemaVersion` would mis-handle it — hence the bump.
 * v3 (2026-11-22): `inventory.hooks` counts hook LINES from the hook inventory,
 * where v2 added the files compiled lines need to hand-written lines. Same name
 * and type, different meaning: a v2 consumer comparing counts would mis-read it.
 * v4 (2026-11-22): `brokenReferences` is removed (the script-body detector that
 * filled it is deleted); no new field yet. A v3 consumer reading it gets
 * `undefined`.
 * v5 (2026-12-06): `score.categories[].score` is no longer capped at 89 when
 * the ring holds a dead surface — it is what the ring charges, so the graded
 * rings add up to the headline. Same name and type, different meaning: a v4
 * consumer would read a dead Structure ring at 92 as healthy. The dead surface
 * is now `categories[].deadSurface: true`, and `score.cap` says when the
 * headline was capped.
 * v6 (2026-12-08): `score.overall` and `score.grade` are `null` when there was
 * nothing testbud checks, where v5 said `0` and `"F"` (#1098); `score.notScored`
 * says why. `empty` is now `true` only when nothing loads at all: a plugin of
 * only LSP servers is not empty and not scored. The leaderboard's `score` and
 * `grade` are `null` in the same case. A v5 consumer would read the null as a
 * number.
 * v7 (2026-12-11): the tool is renamed to testbud, so `meta.vigilesVersion` is
 * now `meta.testbudVersion`. A v6 consumer reading the old field gets
 * `undefined`.
 */
export const AUDIT_SCHEMA_VERSION = 7;

export interface AuditReportMeta {
  /** Wire-format version — consumers gate on this. */
  readonly schemaVersion: typeof AUDIT_SCHEMA_VERSION;
  readonly tool: "testbud";
  /**
   * Discriminates the three `audit --json` shapes a consumer may receive:
   * `audit` (one plugin → {@link AuditReport}), `leaderboard` (a marketplace /
   * multiple dirs → {@link LeaderboardReport}), `marketplace` (a curated,
   * all-external marketplace → {@link MarketplaceReport}). Always present so the
   * JSON is self-describing.
   */
  readonly kind: "audit";
  /** The testbud version that produced the report. */
  readonly testbudVersion: string;
  /** The detected/selected harness (`claude-code`, `codex`, …). */
  readonly harness: string;
  /**
   * Why that harness: `--harness=`, `.testbudrc.json`, or the repo-relative
   * file that is its own evidence (#1025). Additive/optional — schema version
   * unchanged.
   */
  readonly harnessBasis?: string;
  /** The audited directory. */
  readonly dir: string;
  /** ISO-8601 produced-at stamp — set by the CLI at write time (NOT the pure builder). */
  readonly generatedAt?: string;
  /**
   * The machine that ran the audit, as far as it decides how the repo's tests
   * would run. Present only when the repo has something that runs confined
   * (hooks, skills, subagents). Host state, not repo state: it is never scored
   * into a ring. Additive/optional — schema version unchanged.
   */
  readonly host?: Readonly<AuditHost>;
}

/** The audit machine's facts that are not about the repo. */
export interface AuditHost {
  readonly sandbox: AuditHostSandbox;
}

/**
 * Whether hook tests and evals can run in the sandbox on this machine.
 * `not-probed`: the reads found nothing missing, and only a probe that starts
 * the sandbox can tell, which runs only on the audit's one consent.
 */
export type AuditHostSandbox =
  | { readonly kind: "usable" }
  | {
      readonly kind: "unusable";
      /** Each missing piece: its kind and a few plain words. */
      readonly missing: readonly {
        readonly kind: string;
        readonly text: string;
      }[];
      /** The commands or steps that fix it on this machine. */
      readonly cure: readonly string[];
    }
  | { readonly kind: "not-probed" };

/** What the harness ships — the "inventory" surface counts. */
export interface AuditInventory {
  readonly skills: number;
  readonly agents: number;
  /**
   * Hook LINES the repo registers — compiled, stale and hand-written alike.
   * Until this was one unit it summed compiled lines' FILES with hand-written
   * lines, so one compiled hook counted three times. Same type and field, but
   * a different meaning, so it bumped `schemaVersion` to 3.
   */
  readonly hooks: number;
  readonly commands: number;
  /**
   * Output styles found, or `"not-supported"` when the harness has none.
   * Omitted when there are zero, so a report without styles is unchanged.
   */
  readonly outputStyles?: number | "not-supported";
  readonly mcp: boolean;
  /** Surfaces covered by NEITHER tier — the union count (unchanged). */
  readonly untested: number;
  /**
   * The two tiers, carried SEPARATELY so a consumer can tell "has deterministic
   * coverage, no evals" from "has neither" — a distinction the single `untested`
   * count erased. `untestedHarness` is free-and-every-push work; `unevaluated` is
   * paid real-model work. Additive/optional — schema version unchanged.
   */
  readonly untestedHarness?: number;
  readonly unevaluated?: number;
  /**
   * HOW the covered surfaces were decided to be covered — `declared` (an explicit
   * `testbud:covers` marker), `colocated` (a test placed at the surface), or
   * `mention` (the surface's path/namespace appears in a test's code). Carried in
   * the product boundary because a coverage count without its derivation is not
   * auditable: a repo whose coverage is entirely `mention` looks, in a bare
   * number, exactly like one with real tests. Additive/optional — schema version
   * unchanged.
   */
  readonly coverageEvidence?: EvidenceCounts;
}

/**
 * A surface (skill / subagent / instruction file) that EXISTS but doesn't yet
 * have a `.spec.ts` — so it can be adopted into a typed spec. The report can't
 * write files (it's a browser app), so it EMITS the exact CLI command instead.
 */
export interface AdoptableSurface {
  /** The repo-relative path of the surface (e.g. `skills/foo/SKILL.md`). */
  readonly path: string;
  /** The exact command that adopts this one surface. */
  readonly command: string;
}

/**
 * The adoptable-surfaces list + the "create all" command — the data the report's
 * "Create spec" / "Create all specs" affordances copy to the clipboard. Present
 * only when there's at least one un-spec'd surface; the CLI computes the surface
 * paths (the layout-aware `discoverAdoptableSurfaces`) and passes them in, so the
 * pure builder stays adapter-agnostic.
 */
export interface Adoptable {
  readonly surfaces: readonly AdoptableSurface[];
  /** The one command that adopts every surface at once. */
  readonly createAllCommand: string;
}

/** One file's share of an always-loaded part, in the report's unit. */
export interface AlwaysLoadedFile {
  readonly path: string;
  readonly size: number;
}

/**
 * One part of the always-loaded context. Only a `counted` part has a size: every other
 * state is a reason there is none, kept apart because each reads differently
 * (nothing selected · the harness has no such thing · testbud does not model
 * it · a style selected by a name no repository file declares).
 */
export type AlwaysLoadedPart =
  | {
      readonly part: "instructions" | LoadedPartName;
      readonly kind: "counted";
      readonly total: number;
      readonly files: readonly AlwaysLoadedFile[];
    }
  | {
      readonly part: LoadedPartName;
      readonly kind: "none" | "not-supported" | "not-modelled";
    }
  | {
      readonly part: "output-style";
      readonly kind: "unresolved";
      /** The name the committed settings select. */
      readonly name: string;
    };

/**
 * What the harness loads at session start before any decision: the
 * instructions, the output style the committed settings select and the skill
 * listing, in the harness's own unit (characters or bytes, never tokens). The
 * part of every request the REPOSITORY decides — the harness's own prompt,
 * user and plugin skills and the conversation come on top.
 */
export interface AlwaysLoadedReport {
  readonly unit: "chars" | "bytes";
  /** The instructions plus every counted part. */
  readonly total: number;
  /** Always `instructions`, `output-style`, `skill-listing`, in that order. */
  readonly parts: readonly AlwaysLoadedPart[];
}

/** How much context the harness carries before the conversation starts. */
export interface ContextCostReport {
  readonly alwaysLoaded: AlwaysLoadedReport;
}

/**
 * The full audit, as the dashboard / CI / HTML all consume it. Self-describing
 * and versioned; additive-only within a `schemaVersion`.
 */
export interface AuditReport {
  readonly meta: AuditReportMeta;
  /** The six category rings + the weighted overall + grade. */
  readonly score: AuditScore;
  /**
   * The one-line verdict + per-recommendation `pointsIfFixed`, both derived by
   * RE-SCORING (never a hardcoded number). Drives the report's verdict-led header
   * ("Two fixes away from a B.") and the `+N pts` badges on fix cards.
   * Pure/deterministic — always present.
   */
  readonly verdict: Verdict;
  /** The deterministic, ranked fixes (the inline recommendations). */
  readonly recommendations: readonly Recommendation[];
  readonly inventory: AuditInventory;
  /**
   * Instruction specs still using the deprecated `keyFiles` (the
   * `deprecated-key-files` rule's findings: path, entry count, compiled
   * characters). Advisory — never scored. Present only when at least one spec
   * uses the field. Additive/optional — schema version unchanged.
   */
  readonly deprecatedKeyFiles?: readonly DeprecatedKeyFilesFinding[];
  /**
   * The UNGRADED rule groups — checks testbud ships but has not measured as
   * reliable enough to grade you on. One block per group with a rule this run
   * turned on (a preset, `--preset=`, or the rule in `rules`), headed by the
   * group's own label, each rule listed even when it found nothing; absent
   * when none is on. NEVER scored: `score`, `verdict` and `recommendations`
   * are computed from the graded view, without these. Additive/optional —
   * schema version unchanged.
   */
  readonly ungraded?: readonly UngradedGroup[];
  /**
   * The located findings of the GRADED rules that report one finding per
   * place: each rule with what it found, each finding with its `path`, 1-based
   * `line` and `subject` (`instruction-import-resolves` today). These are the
   * same findings the rings count (`score`), so a consumer can open the file at
   * the line. Only rules that found something; absent when none did.
   * Additive/optional — schema version unchanged.
   */
  readonly findings?: readonly RuleResult[];
  /**
   * The adoption preview — "what would testbud catch in your repo?" Present only
   * when the model-gated tier ran (behind consent); a deterministic read omits it.
   * Additive/optional, so the schema version is unchanged.
   */
  readonly adoptability?: AdoptabilityResult;
  /**
   * The surfaces that exist but aren't spec-managed yet, each with the command
   * that adopts it, plus a "create all" command. Drives the report's "Create
   * spec" / "Create all specs" command-emit buttons. Present only when there's
   * at least one adoptable surface. Additive/optional — schema version unchanged.
   */
  readonly adoptable?: Adoptable;
  /**
   * The flight-recorder summary — what the harness actually DID in real sessions
   * (hook/agent decisions, counts, recent denials), read off `.testbud/runs.jsonl`.
   * Present only when the local ledger has records. Additive/optional — schema
   * version unchanged. The CLI reads + summarizes the ledger and passes it in, so
   * the pure builder stays fs-free.
   */
  readonly observations?: LedgerSummary;
  /**
   * The deterministic rule-inventory teaser — prose rules in the harness that
   * map to an off-the-shelf lint rule + whether that rule is already in the
   * config (the one-line-config-fix nudge). No model, no config execution. The
   * CLI computes it (reads the instruction + config text, calls
   * `buildRuleInventory`) and passes it in, so the pure builder stays fs-free.
   * Present only when at least one intent resolves. Additive/optional — schema
   * version unchanged. See `research/audit-rule-compile-tier.md`.
   */
  readonly rulesInventory?: readonly RuleInventoryItem[];
  /**
   * The deterministic State-B routing PREVIEW — the instruction file segmented
   * into atomic rules, each routed (reuse / hook / meta / semantic / unrouted) to how
   * it would be enforced, with per-category counts. No model, fs-only. Grounds
   * the report's "rule map" (strengthen / hook / prose / synthesize) in real
   * numbers instead of generic copy.
   * Present only when at least one atomic rule was segmented AND an ungraded
   * (experimental) rule is on — it is an unscored preview, so a default audit
   * omits it on every surface. Additive/optional.
   */
  readonly ruleRouting?: RuleRouting;
  /**
   * The context the harness carries before any decision, per part
   * ({@link ContextCostReport}). Present whenever the harness publishes an
   * instruction budget — the same condition as the terminal's weight block.
   * Additive/optional — schema version unchanged.
   */
  readonly contextCost?: ContextCostReport;
}

export interface BuildAuditReportOptions extends AuditScoreOptions {
  readonly harness: string;
  /** See {@link AuditReportMeta.harnessBasis}. */
  readonly harnessBasis?: string;
  readonly testbudVersion: string;
  /** The flight-recorder summary from the local ledger (omit when empty). */
  readonly observations?: LedgerSummary;
  /**
   * The repo-relative paths of surfaces that exist but have no `.spec.ts` yet,
   * computed by the CLI's layout-aware `discoverAdoptableSurfaces` (so the pure
   * builder stays adapter-agnostic — it only formats the commands). Omit/empty
   * when there's nothing to adopt.
   */
  readonly adoptableSurfaces?: readonly string[];
  /**
   * The rule-inventory items the CLI computed via `buildRuleInventory` (reading
   * the instruction + config text). Omit/empty when nothing resolved.
   */
  readonly rulesInventory?: readonly RuleInventoryItem[];
  /**
   * The State-B routing preview the CLI computed via `routeRules`. Omit when
   * nothing segmented.
   */
  readonly ruleRouting?: RuleRouting;
}

/** The one command that adopts every un-spec'd surface (bare `init`). */
const CREATE_ALL_COMMAND = "npx testbud init";

/** The command that adopts ONE surface at a given repo-relative path. */
function adoptCommand(path: string): string {
  return `npx testbud init --target=${path}`;
}

/**
 * Build the {@link Adoptable} payload from the layout-aware surface paths — pure,
 * just formats the per-surface + create-all commands. Returns `undefined` when
 * there's nothing to adopt (so the field stays absent).
 */
function buildAdoptable(
  surfaces: readonly string[] | undefined,
): Adoptable | undefined {
  if (!surfaces || surfaces.length === 0) return undefined;
  return {
    surfaces: surfaces.map((path) => ({ path, command: adoptCommand(path) })),
    createAllCommand: CREATE_ALL_COMMAND,
  };
}

/** What the scanned harness ships, as the report's `inventory`. */
function inventoryOf(report: ScanReport): AuditInventory {
  return {
    skills: report.skills.length,
    agents: report.agents.length,
    // Hook LINES, from the inventory — one unit, matching formatScanReport and
    // the emptiness test, so a hand-written-only harness never reports 0 hooks.
    hooks: report.hookInventory.length,
    commands: report.commands,
    ...outputStylesField(report.outputStyles),
    mcp: report.mcp,
    untested: report.untested,
    ...(report.untestedHarness !== undefined
      ? { untestedHarness: report.untestedHarness }
      : {}),
    ...(report.unevaluated !== undefined
      ? { unevaluated: report.unevaluated }
      : {}),
    ...(report.coverageEvidence
      ? { coverageEvidence: report.coverageEvidence }
      : {}),
  };
}

/** The inventory's `outputStyles` entry: present unless there are none to report. */
function outputStylesField(n: number | "not-supported" | undefined): {
  readonly outputStyles?: number | "not-supported";
} {
  return n === undefined || n === 0 ? {} : { outputStyles: n };
}

/** One scan-side part as the report carries it. */
function loadedPartReport(
  part: LoadedPartName,
  value: LoadedPart,
): AlwaysLoadedPart {
  switch (value.kind) {
    case "counted":
      return { part, kind: "counted", total: value.total, files: value.files };
    case "unresolved":
      return { part: "output-style", kind: "unresolved", name: value.name };
    case "none":
    case "not-supported":
    case "not-modelled":
      return { part, kind: value.kind };
  }
}

/** The report's `contextCost`, or nothing when the scan weighed no instructions. */
function contextCostField(report: ScanReport): {
  readonly contextCost?: ContextCostReport;
} {
  const weight = report.instructionWeight;
  const loaded = report.alwaysLoaded;
  if (weight === null || loaded === undefined) return {};
  const files = weight.files
    .filter((f) => f.scope === "repo")
    .map((f) => ({ path: f.path, size: f.size }));
  return {
    contextCost: {
      alwaysLoaded: {
        unit: loaded.unit,
        total: loaded.total,
        parts: [
          {
            part: "instructions",
            kind: "counted",
            total: loaded.instructions,
            files,
          },
          loadedPartReport("output-style", loaded.outputStyle),
          loadedPartReport("skill-listing", loaded.skillListing),
        ],
      },
    },
  };
}

/**
 * The scan's concrete finding lists, each present only when non-empty — and the
 * ungraded groups' blocks, present only when some rule of one is on.
 */
function scanFindingLists(
  report: FilteredScan<ScanReport>,
): Pick<AuditReport, "deprecatedKeyFiles" | "ungraded" | "findings"> {
  const found = report.findings.filter((r) => r.findings.length > 0);
  return {
    ...(report.ungraded.length > 0 ? { ungraded: report.ungraded } : {}),
    ...(found.length > 0 ? { findings: found } : {}),
    ...(report.deprecatedKeyFiles
      ? { deprecatedKeyFiles: report.deprecatedKeyFiles }
      : {}),
  };
}

/**
 * The graded half of the report — score, verdict, fixes — read off the GRADED
 * view (`gradedView`), so an ungraded group's findings can never move it.
 */
function gradedPart(
  report: FilteredScan<ScanReport>,
  opts: BuildAuditReportOptions,
): Pick<AuditReport, "score" | "verdict" | "recommendations"> {
  const graded = gradedView(report);
  const score = auditScore(graded, { firingMeasured: opts.firingMeasured });
  const recommendations = optimize(graded).recommendations;
  const verdict = computeVerdict({ report: graded, score, recommendations });
  return { score, verdict, recommendations };
}

/** The report's self-description; `generatedAt` is the CLI's, never set here. */
function auditMeta(
  dir: string,
  opts: BuildAuditReportOptions,
): AuditReportMeta {
  return {
    schemaVersion: AUDIT_SCHEMA_VERSION,
    tool: "testbud",
    kind: "audit",
    testbudVersion: opts.testbudVersion,
    harness: opts.harness,
    ...(opts.harnessBasis === undefined
      ? {}
      : { harnessBasis: opts.harnessBasis }),
    dir,
  };
}

/**
 * Assemble the versioned {@link AuditReport} from a scan report — pure, no clock.
 * The CLI attaches `meta.generatedAt` when it writes the JSON artifact; the
 * HTML-embedded form omits it so the rendered file stays deterministic.
 */
export function buildAuditReport(
  /** Minted by `applyRules`: an off rule's findings are already gone. */
  report: FilteredScan<ScanReport>,
  opts: BuildAuditReportOptions,
): AuditReport {
  const adoptable = buildAdoptable(opts.adoptableSurfaces);
  const { score, verdict, recommendations } = gradedPart(report, opts);
  return {
    meta: auditMeta(report.dir, opts),
    score,
    verdict,
    recommendations,
    inventory: inventoryOf(report),
    ...scanFindingLists(report),
    ...contextCostField(report),
    ...(adoptable ? { adoptable } : {}),
    ...(opts.observations ? { observations: opts.observations } : {}),
    ...(opts.rulesInventory && opts.rulesInventory.length
      ? { rulesInventory: opts.rulesInventory }
      : {}),
    ...(opts.ruleRouting &&
    (opts.ruleRouting.segmented > 0 ||
      opts.ruleRouting.possible.length > 0 ||
      opts.ruleRouting.skipped.length > 0)
      ? { ruleRouting: opts.ruleRouting }
      : {}),
  };
}

/**
 * The versioned envelope for a `audit --json` run over MULTIPLE plugins (a
 * marketplace expanded into its members, or several dirs) — the leaderboard.
 * Shares the same `meta.schemaVersion`/`tool`/`kind` self-description as
 * {@link AuditReport} so every `audit --json` shape is a versioned object, never
 * a bare array. `kind:"leaderboard"` is the discriminant; `plugins` carries the
 * ranked per-plugin scores.
 */
export interface LeaderboardReport {
  readonly meta: {
    readonly schemaVersion: typeof AUDIT_SCHEMA_VERSION;
    readonly tool: "testbud";
    readonly kind: "leaderboard";
    readonly testbudVersion: string;
    /** The marketplace / parent dir that was expanded and ranked. */
    readonly dir: string;
    readonly generatedAt?: string;
  };
  readonly plugins: readonly PluginScore[];
}

/** Assemble the versioned {@link LeaderboardReport} — pure, no clock. */
export function buildLeaderboardReport(
  plugins: readonly PluginScore[],
  opts: { testbudVersion: string; dir: string },
): LeaderboardReport {
  return {
    meta: {
      schemaVersion: AUDIT_SCHEMA_VERSION,
      tool: "testbud",
      kind: "leaderboard",
      testbudVersion: opts.testbudVersion,
      dir: opts.dir,
    },
    plugins,
  };
}

/**
 * The versioned envelope for a `audit --json` run on a CURATED marketplace whose
 * members are all external (git/url, nothing on disk to scan). Wraps the
 * {@link MarketplaceInfo} inventory so this path, too, emits a versioned object
 * rather than a raw, unversioned struct. `kind:"marketplace"` is the discriminant.
 */
export interface MarketplaceReport {
  readonly meta: {
    readonly schemaVersion: typeof AUDIT_SCHEMA_VERSION;
    readonly tool: "testbud";
    readonly kind: "marketplace";
    readonly testbudVersion: string;
    readonly dir: string;
    readonly generatedAt?: string;
  };
  readonly marketplace: MarketplaceInfo;
}

/** Assemble the versioned {@link MarketplaceReport} — pure, no clock. */
export function buildMarketplaceReport(
  marketplace: MarketplaceInfo,
  opts: { testbudVersion: string; dir: string },
): MarketplaceReport {
  return {
    meta: {
      schemaVersion: AUDIT_SCHEMA_VERSION,
      tool: "testbud",
      kind: "marketplace",
      testbudVersion: opts.testbudVersion,
      dir: opts.dir,
    },
    marketplace,
  };
}
