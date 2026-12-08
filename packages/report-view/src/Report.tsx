import { Fragment, useEffect, useState, type ReactNode } from "react";
import { CheckCircle2, ChevronRight, Copy, Check, Info } from "lucide-react";
import type {
  AuditReport,
  CategoryScore,
  Recommendation,
  RuleResult,
  UngradedGroup,
} from "./schema";
import { Badge } from "./components/ui/badge";
import { Band } from "./components/Band";
import { Hero } from "./components/Hero";
import { CategoryRings, FlaggedList } from "./components/Categories";
import { Adoptability } from "./components/Adoptability";
import { Adopt } from "./components/Adopt";
import { RuleInventory } from "./components/RuleInventory";
import { Observations } from "./components/Observations";
import { AlwaysLoaded } from "./components/AlwaysLoaded";
import { band, ringBand, type Band as Tone, TEXT } from "./lib/band";
import { cn } from "./lib/utils";

/** The audit checks that have a dedicated explainer page at vigiles.sh/checks/<slug>/.
 *  Mirrors the slugs in site/src/checks/checks.ts — a finding whose detector is here
 *  links to its plain-language page. ABSOLUTE url so the link also works from the CLI's
 *  local HTML report (opened as a file://), not just the hosted site. */
const CHECK_PAGE_SLUGS: ReadonlySet<string> = new Set([
  "lethal-trifecta",
  "subagent-tool-contract",
  "mcp-tool-resolves",
  "hook-events",
  "hook-script-exists",
  "description-overlap",
  "skill-frontmatter",
  "subagent-frontmatter",
]);

function checkUrl(slug: string): string {
  return `https://vigiles.sh/checks/${slug}/`;
}

/** Render a check slug as a link to its explainer page when one exists, else plain. */
function CheckLink({
  slug,
  children,
  className,
}: {
  slug: string;
  children: ReactNode;
  className?: string;
}) {
  if (!CHECK_PAGE_SLUGS.has(slug))
    return <span className={className}>{children}</span>;
  return (
    <a
      href={checkUrl(slug)}
      target="_blank"
      rel="noreferrer"
      className={cn(
        "underline decoration-dotted underline-offset-2",
        className,
      )}
    >
      {children}
    </a>
  );
}

/** The last path segment — the audited dir reads as a plugin name, not a path. */
function basename(dir: string): string {
  const parts = dir.replace(/[/\\]+$/, "").split(/[/\\]/);
  return parts[parts.length - 1] || dir;
}

/**
 * The Safety findings to surface as red "Review — no auto-fix" cards — the HARD
 * lethal-trifecta findings only. Two kinds are deliberately excluded so a report
 * that isn't actually failing on safety never shows a red defect card:
 *   - a `null` score → the "no tool-bearing surface to assess" n/a note (an
 *     instructions-only repo), NOT a trifecta finding;
 *   - an `(advisory)`-suffixed finding → the inherits-all note, which the scorer
 *     appends WITHOUT reducing the score (a broad-by-default A/100 repo), so it must
 *     not read as a hard defect.
 * The scorer flattens hard + advisory findings into one string array (no per-finding
 * severity in the wire shape), so the stable `(advisory)` suffix is the only signal.
 * One home so the summary + full paths can't diverge.
 */
function safetyReviewFindings(
  categories: readonly CategoryScore[],
): readonly string[] {
  const safety = categories.find((c) => c.key === "Safety");
  if (!safety || safety.advisory || safety.score === null) return [];
  const shown = new Set(safety.advisoryFindings ?? []);
  return safety.findings.filter(
    (f) => !f.endsWith("(advisory)") && !shown.has(f),
  );
}

/**
 * The fixes-section empty state (shown when there are no auto-fix recommendations).
 * A GREEN "structure is clean" all-clear is ONLY honest when the report is TRULY
 * clean — `overall === 100`, i.e. zero graded deductions. Many graded detectors are
 * intentionally NOT turned into recommendations (invalid model/color, disallowedTools
 * typo, MCP-config failure, skill-resource ref, a hard lethal-trifecta), so
 * "no recommendations" does NOT mean "clean": those findings lower the score and show
 * in the rings/verdict (and, for safety, the review cards below). In that case show
 * NEUTRAL "no auto-fix" wording instead of a green all-clear.
 */
function FixesEmptyState({ clean }: { clean: boolean }) {
  return clean ? (
    <p className={cn("flex items-center gap-2 text-base", TEXT.good)}>
      <CheckCircle2 size={18} aria-hidden /> No deterministic fixes — the
      structure is clean.
    </p>
  ) : (
    <p className="text-base text-muted-foreground">
      No deterministic auto-fixes — review the flagged findings above.
    </p>
  );
}

/** Impact band for a fix: bigger score gain ⇒ hotter. Never green (green =
 * passing only), so a fix card never masquerades as a clean signal. */
function impactBand(points: number): Tone {
  if (points >= 8) return "bad";
  if (points >= 3) return "warn";
  return "na";
}

/** Copy a paste-ready agent prompt that applies this fix in the real repo. */
function CopyFix({ r }: { r: Recommendation }) {
  const [copied, setCopied] = useState(false);
  const prompt = `In this repo, ${r.fix}. Context: ${r.rationale} (detector: ${r.detector}).`;
  const copy = (): void => {
    void navigator.clipboard?.writeText(prompt).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => undefined,
    );
  };
  return (
    <button
      type="button"
      onClick={copy}
      title={prompt}
      className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-3 py-1.5 text-sm font-medium hover:border-foreground"
    >
      {copied ? (
        <Check size={14} className={TEXT.good} aria-hidden />
      ) : (
        <Copy size={14} className="text-muted-foreground" aria-hidden />
      )}
      <span className={cn(copied && TEXT.good)}>
        {copied ? "copied!" : "copy agent prompt"}
      </span>
    </button>
  );
}

/** The fix line + its copy button + the detector's explainer link. */
function FixActions({ r }: { r: Recommendation }) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
      <CopyFix r={r} />
      <CheckLink
        slug={r.detector}
        className="font-mono text-sm text-muted-foreground hover:text-foreground"
      >
        {r.detector}
      </CheckLink>
    </div>
  );
}

/** One numbered item of the standalone report's "Do these first" list. The
 * numeral and the key line take the item's band; the body is ink. */
function TodoItem({
  n,
  tone,
  keyLine,
  children,
}: {
  n: number;
  tone: Tone;
  keyLine: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="grid grid-cols-[2.75rem_1fr] gap-x-3.5 border-t border-border py-7 first:border-t-0 first:pt-1 @min-[40rem]:grid-cols-[5rem_1fr]">
      <span
        aria-hidden
        className={cn(
          "font-display text-[56px] font-semibold leading-[0.85] tabular-nums @min-[40rem]:text-7xl",
          TEXT[tone],
        )}
      >
        {n}
      </span>
      <div className="min-w-0">
        <p
          className={cn(
            "mb-1.5 flex flex-wrap gap-x-3 font-display text-[15px] font-semibold",
            TEXT[tone],
          )}
        >
          {keyLine}
        </p>
        {children}
      </div>
    </li>
  );
}

/**
 * "Do these first": the ranked fixes (biggest score gain first), then the Safety
 * findings that have no auto-fix — a lethal-trifecta exfil path is a design
 * call, not a typo, so it is never ranked as a +N-pts fix. Safety items take the
 * Safety category's own band, so the list and the ring agree.
 */
function TodoList({
  fixes,
  reviews,
  safetyTone,
}: {
  fixes: readonly { r: Recommendation; points: number }[];
  reviews: readonly string[];
  safetyTone: Tone;
}) {
  return (
    <ol>
      {fixes.map(({ r, points }, i) => (
        <TodoItem
          key={`fix-${i}`}
          n={i + 1}
          tone={impactBand(points)}
          keyLine={
            <>
              <span>
                {r.action} · {r.surface}
              </span>
              {points > 0 && <span>+{points} pts</span>}
            </>
          }
        >
          <p className="max-w-[64ch] text-[17px] leading-relaxed [text-wrap:pretty]">
            {r.rationale}
          </p>
          <p className="mt-2 max-w-[64ch] text-base leading-relaxed text-foreground-soft">
            → {r.fix}
          </p>
          <FixActions r={r} />
        </TodoItem>
      ))}
      {reviews.map((f, i) => (
        <TodoItem
          key={`review-${i}`}
          n={fixes.length + i + 1}
          tone={safetyTone}
          keyLine={<span>Safety</span>}
        >
          <p className="max-w-[64ch] text-[17px] leading-relaxed [text-wrap:pretty]">
            {f}
          </p>
          <p className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-[15px] text-muted-foreground">
            <span>Your call — no deterministic fix</span>
            <CheckLink
              slug="lethal-trifecta"
              className="text-foreground decoration-solid"
            >
              What&apos;s this?
            </CheckLink>
          </p>
        </TodoItem>
      ))}
    </ol>
  );
}

/** The graded rules' located findings: each where it is written
 * (`path:line`), so a reader can open the file at the line. These are the
 * findings the rings above count — not extra ones. */
function FindingsBlock({ results }: { results: RuleResult[] }) {
  return (
    <section className="mt-8" aria-label="Located findings">
      <p className="font-display text-[15px] font-semibold">Where</p>
      <ul className="mt-2 space-y-1.5">
        {results.map((res) => (
          <li key={res.rule} className="text-sm leading-snug">
            <span className="break-all font-mono">{res.rule}</span>
            <ul className="mt-1 space-y-1 pl-3">
              {res.findings.map((f) => (
                <li key={`${f.path}:${f.line ?? 0}:${f.subject}`}>
                  <span aria-hidden className="mr-1">
                    ✗
                  </span>
                  <span className="break-all font-mono">
                    {f.path}
                    {f.line === undefined ? "" : `:${f.line}`}
                  </span>{" "}
                  <span className="break-all font-mono">{f.subject}</span>{" "}
                  <span className="text-muted-foreground">— {f.message}</span>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** An ungraded rule group: every rule of it the run turned on and what it
 * found, in a block of its own — muted, and headed by the group's own label
 * ("not graded"), so a reader does not hunt the rings for points these findings
 * cost: they cost none. */
function UngradedBlock({ group }: { group: UngradedGroup }) {
  return (
    <section className="mt-8" aria-label={group.label}>
      <p className="font-display text-[15px] font-semibold text-muted-foreground">
        {group.label}
      </p>
      {group.blurb && (
        <p className="mt-1 text-sm leading-snug text-muted-foreground">
          {group.blurb}
        </p>
      )}
      <ul className="mt-2 space-y-1.5">
        {group.rules.map((res) => (
          <li key={res.rule} className="text-sm leading-snug text-na-ink">
            <span className="break-all font-mono">{res.rule}</span>
            {res.findings.length === 0 ? (
              <span className="text-muted-foreground"> — nothing found</span>
            ) : (
              <ul className="mt-1 space-y-1 pl-3">
                {res.findings.map((f) => (
                  <li key={`${f.path}:${f.line ?? 0}:${f.message}`}>
                    {f.kind === "note" ? (
                      <Info
                        size={13}
                        className="mr-1 inline align-[-2px]"
                        aria-hidden
                      />
                    ) : (
                      <span aria-hidden className="mr-1">
                        ✗
                      </span>
                    )}
                    <span className="break-all font-mono">{f.subject}</span>{" "}
                    <span className="text-muted-foreground">
                      ({f.path}
                      {f.line === undefined ? "" : `:${f.line}`}) — {f.message}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Styles to list; `"not-supported"` and an absent field both list none. */
function styleCount(n: AuditReport["inventory"]["outputStyles"]): number {
  return typeof n === "number" ? n : 0;
}

export function Report({
  data,
  showFooter = true,
}: {
  data: AuditReport;
  /** The "Generated by vigiles" footer. On by default (the standalone HTML report's
   *  only attribution); the site's report page turns it off — the page already brands. */
  showFooter?: boolean;
}) {
  const { score, verdict, recommendations, meta } = data;
  const overall = score.empty ? null : score.overall;

  useEffect(() => {
    // The report is the page it sits on (the CLI's HTML file, the site's /report
    // page), so the grade in the tab title is the point.
    document.title =
      overall === null
        ? `vigiles — ${basename(meta.dir)}`
        : `vigiles — ${score.grade} (${overall}) · ${basename(meta.dir)}`;
  }, [overall, score.grade, meta.dir]);

  // Points map, index-aligned to recommendations; rank fixes by real impact.
  const pointsFor = (i: number): number =>
    verdict.perRecommendation.find((p) => p.index === i)?.pointsIfFixed ?? 0;
  const rankedFixes = recommendations
    .map((r, i) => ({ r, points: pointsFor(i) }))
    .sort((a, b) => b.points - a.points);

  return (
    <FullReport data={data} rankedFixes={rankedFixes} showFooter={showFooter} />
  );
}

type RankedFix = { r: Recommendation; points: number };

/** One section of the standalone report, rendered with its ground. */
type Section = { key: string; render: (alt: boolean) => ReactNode };

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function categoriesSection(data: AuditReport, reviewed: ReadonlySet<string>) {
  const { score, ungraded, findings } = data;
  return (alt: boolean) => (
    <Band id="report-categories" title="Categories" alt={alt}>
      <CategoryRings categories={score.categories} />
      <FlaggedList categories={score.categories} exclude={reviewed} />
      {findings && <FindingsBlock results={findings} />}
      {/* Apart from the rings: these findings are not in any category,
          because no category is graded on them. */}
      {ungraded?.map((g) => (
        <UngradedBlock key={g.group} group={g} />
      ))}
    </Band>
  );
}

function todoSection(
  data: AuditReport,
  fixes: readonly RankedFix[],
  reviews: readonly string[],
) {
  const safety = data.score.categories.find((c) => c.key === "Safety");
  const safetyTone = safety ? ringBand(safety) : band(null);
  const empty = fixes.length === 0 && reviews.length === 0;
  const eyebrow = [
    fixes.length > 0 &&
      `${fixes.length} fix${fixes.length === 1 ? "" : "es"}, biggest gain first`,
    reviews.length > 0 && `${reviews.length} with no auto-fix`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (alt: boolean) => (
    <Band
      id="report-todo"
      title={empty ? "Fixes" : "Do these first"}
      eyebrow={eyebrow || undefined}
      alt={alt}
    >
      {empty ? (
        <FixesEmptyState clean={data.score.overall === 100} />
      ) : (
        <TodoList fixes={fixes} reviews={reviews} safetyTone={safetyTone} />
      )}
    </Band>
  );
}

function rulesSection(data: AuditReport): Section | null {
  const { rulesInventory, ruleRouting } = data;
  const routed =
    ruleRouting &&
    (ruleRouting.segmented > 0 ||
      (ruleRouting.possible?.length ?? 0) > 0 ||
      (ruleRouting.skipped?.length ?? 0) > 0);
  if ((rulesInventory?.length ?? 0) === 0 && !routed) return null;
  // EXPERIMENTAL + demoted below the deterministic sections. Detection is a
  // heuristic, precision-first filter (it misses some rules), so it sits low
  // and is badged experimental so a reader doesn't read it as a settled
  // finding like the reference/hook checks above.
  const none = (rulesInventory?.length ?? 0) === 0;
  return {
    key: "rules",
    render: (alt) => (
      <Band
        id="report-rules"
        alt={alt}
        title={
          <>
            Your rules → enforced
            <Badge className="border-warn text-warn-ink">experimental</Badge>
          </>
        }
      >
        <p className="mb-6 max-w-[64ch] text-base leading-relaxed text-foreground-soft">
          {none
            ? // No documented rule resolved to an off-the-shelf linter rule —
              // so don't imply enforcement (the honest non-JS / no-linter case).
              "No supported linter resolved here. Rule cross-referencing covers ESLint, Ruff, Pylint, Clippy & RuboCop — on other stacks your references, structure & safety are still verified; enforcing a documented rule just needs one of those linters."
            : "Prose rules in your instruction file that map to an off-the-shelf lint rule — and whether it's actually enforced. Detection is a heuristic, precision-first preview: it won't catch every rule."}
        </p>
        <RuleInventory data={rulesInventory ?? []} routing={ruleRouting} />
      </Band>
    ),
  };
}

/** The optional sections, in reading order; an absent one is skipped. */
function detailSections(data: AuditReport): Section[] {
  const { adoptability, contextCost, observations } = data;
  const out: (Section | null)[] = [
    adoptability
      ? {
          key: "refs",
          render: (alt) => (
            <Band id="report-refs" title="Broken references" alt={alt}>
              <p className="mb-6 max-w-[64ch] text-base leading-relaxed text-foreground-soft">
                Machine-verifiable references in your instruction file — files,
                scripts, symbols — checked against your actual repo and config.
                These don&apos;t resolve.
              </p>
              <Adoptability data={adoptability} />
            </Band>
          ),
        }
      : null,
    contextCost
      ? {
          key: "loaded",
          render: (alt) => (
            <Band id="report-loaded" title="Always-loaded context" alt={alt}>
              <AlwaysLoaded data={contextCost.alwaysLoaded} />
            </Band>
          ),
        }
      : null,
    observations && observations.total > 0
      ? {
          key: "ledger",
          render: (alt) => (
            <Band id="report-ledger" title="Flight recorder" alt={alt}>
              <p className="mb-6 max-w-[64ch] text-base leading-relaxed text-foreground-soft">
                What your harness actually did in real sessions — read off the
                local{" "}
                <code className="rounded-md bg-code px-1.5 py-0.5 font-mono text-[0.9em]">
                  .vigiles/runs.jsonl
                </code>{" "}
                ledger.
              </p>
              <Observations data={observations} />
            </Band>
          ),
        }
      : null,
    rulesSection(data),
  ];
  return out.filter((x): x is Section => x !== null);
}

/** "What it ships" — context, not a finding, so it closes the report as one
 * line; the optional spec-adoption fold sits under it, collapsed. */
function ShipsSection({ data, alt }: { data: AuditReport; alt: boolean }) {
  const { inventory, adoptable } = data;
  const styles = styleCount(inventory.outputStyles);
  return (
    <section
      aria-label="What it ships"
      className={cn("px-5 py-10 @min-[40rem]:px-10", alt && "bg-band")}
    >
      <div className="mx-auto max-w-[66rem]">
        <p className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[15px] text-foreground-soft">
          <span className="font-display font-semibold text-foreground">
            Ships
          </span>
          <span>{inventory.skills} skills</span>
          <span>{inventory.agents} agents</span>
          <span>{inventory.hooks} hooks</span>
          <span>{inventory.commands} commands</span>
          {styles > 0 && <span>{styles} output styles</span>}
          <span>MCP {inventory.mcp ? "yes" : "no"}</span>
          {inventory.untested > 0 && (
            <span className={TEXT.warn}>{inventory.untested} untested</span>
          )}
        </p>
        {/* Optional, folded, last on purpose: spec-adoption is a hardening
            upsell, not a failure — surfacing "N surfaces not yet managed" high
            up reads as a nag to a first-time reader. Collapsed by default. */}
        {adoptable && adoptable.surfaces.length > 0 && (
          <details className="group mt-6">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 font-display text-[15px] font-semibold text-foreground-soft hover:text-foreground">
              <ChevronRight
                size={16}
                aria-hidden
                className="transition-transform group-open:rotate-90"
              />
              Optional — turn {plural(adoptable.surfaces.length, "surface")}{" "}
              into typed specs
            </summary>
            <p className="mb-4 mt-3 max-w-[64ch] text-base text-foreground-soft">
              Hardening, not a fix: make vigiles verify these surfaces&apos;
              references — fully, or one at a time. Skip it until you want CI to
              gate them.
            </p>
            <Adopt data={adoptable} />
          </details>
        )}
      </div>
    </section>
  );
}

/**
 * The standalone report (the CLI's HTML file): a gauge hero, then full-width
 * bands that alternate ground — categories, what to do first, and the detail
 * sections the data carries. No cards: a band is the only container.
 */
function FullReport({
  data,
  rankedFixes,
  showFooter,
}: {
  data: AuditReport;
  rankedFixes: readonly RankedFix[];
  showFooter: boolean;
}) {
  const { score, verdict, meta } = data;
  const reviews = safetyReviewFindings(score.categories);
  const reviewed: ReadonlySet<string> = new Set(reviews);
  const sections: Section[] = [
    { key: "categories", render: categoriesSection(data, reviewed) },
    { key: "todo", render: todoSection(data, rankedFixes, reviews) },
    ...detailSections(data),
  ];
  return (
    <>
      {/* A container, so every breakpoint below measures the report's own width:
          embedded in a page (the site's demo frame), a viewport breakpoint fired
          the two-column layouts inside a column too narrow for them. */}
      <main className="@container">
        <Hero
          verdict={verdict}
          overall={score.empty ? null : score.overall}
          name={basename(meta.dir)}
          harness={meta.harness}
        />
        {sections.map((sec, i) => (
          <Fragment key={sec.key}>{sec.render(i % 2 === 1)}</Fragment>
        ))}
        <ShipsSection data={data} alt={sections.length % 2 === 1} />
      </main>
      {showFooter && (
        <footer className="px-5 pb-10 pt-6 text-center text-sm text-muted-foreground">
          Generated by vigiles — we run your harness, not just read it.
        </footer>
      )}
    </>
  );
}
