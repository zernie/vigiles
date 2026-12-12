import { useEffect, useState } from "react";
import { ArrowLeft, Link2 } from "lucide-react";
import { Report, type AuditReport } from "@testbud/report-view";
import { normalizeSlug } from "@/lib/deeplink";
import { FEATURED } from "@/demo/featured";
import { fetchRepo, type FetchOutcome } from "@/demo/fetchRepo";
import { runAudit } from "@/demo/runAudit";
import { readGrade, writeGrade } from "@/demo/gradeCache";
import { CachedBadge } from "@/components/CachedBadge";

/**
 * The `/report/?repo=owner/repo` page — the full audit report for one repo, the
 * same `<Report>` the CLI's standalone HTML file renders. The landing demo prints
 * the terminal summary and links here for everything else.
 *
 * Where the report comes from: `?example=<slug>` opens a featured repo's baked
 * report, the one the demo's example showed. `?repo=<slug>` reads the grade cache
 * the demo wrote, else fetches and runs the in-browser engine, the demo's own
 * path; it never swaps in a baked report, which can be older than a live grade. Static Vite
 * MPA entry, no router; links are `../`-relative to hold under `base: "./"`.
 */

/** Why there is no report to show — each a different sentence and fix. */
type Missing =
  | "no-repo"
  | "no-harness"
  | "marketplace"
  | "not-found"
  | "rate-limit"
  | "too-large"
  | "error";

/** Where a shown report came from: a cached grade carries its age and a re-grade. */
type Source =
  | { k: "example" }
  | { k: "fresh" }
  | { k: "cached"; gradedAt: number };

type State =
  | { k: "loading"; slug: string }
  | { k: "report"; report: AuditReport; source: Source }
  | { k: "missing"; why: Missing; slug: string };

const MISSING_TEXT: Record<Missing, string> = {
  "no-repo": "No report for this link. Grade a repo on the home page.",
  "no-harness": "No Claude Code harness in this repo: nothing to grade.",
  marketplace:
    "This repo is a plugin marketplace. The browser grades one plugin at a time; the CLI ranks every member.",
  "not-found":
    "Not found, or private. The browser can only read public repos; the CLI reads your working copy.",
  "rate-limit":
    "GitHub's anonymous API limit was hit (60 requests an hour). Try again later, or run the CLI.",
  "too-large":
    "Too large for the browser to read fully. The CLI reads your working copy with no such limit.",
  error: "Couldn't reach GitHub. Check your connection and reload.",
};

/** A fetch outcome with no report, as the reason the page shows. */
function missingOf(outcome: Exclude<FetchOutcome, { kind: "ok" }>): Missing {
  switch (outcome.kind) {
    case "no-harness":
      return "no-harness";
    case "marketplace":
      return "marketplace";
    case "not-found":
      return "not-found";
    case "rate-limit":
      return "rate-limit";
    case "too-large":
      return "too-large";
    case "error":
      return "error";
  }
}

/** Grade `slug` the way the demo does: fetch, run the engine, cache the result. */
async function gradeLive(slug: string, signal: AbortSignal): Promise<State> {
  const outcome = await fetchRepo(slug, () => undefined, signal);
  if (outcome.kind !== "ok") {
    if (outcome.kind === "no-harness") void writeGrade({ k: "empty", slug });
    return { k: "missing", why: missingOf(outcome), slug };
  }
  const report = runAudit(outcome.files, slug);
  void writeGrade({ k: "report", slug, audit: report });
  return { k: "report", report, source: { k: "fresh" } };
}

/** Which report the link asks for. */
type Ask = { k: "example"; slug: string } | { k: "repo"; slug: string } | null;

function readAsk(): Ask {
  const q = new URLSearchParams(window.location.search);
  const example = q.get("example");
  if (example !== null) return { k: "example", slug: example };
  const repo = q.get("repo");
  const slug = repo ? normalizeSlug(repo) : null;
  return slug ? { k: "repo", slug } : null;
}

/** The report the link asks for. */
async function load(
  ask: NonNullable<Ask>,
  signal: AbortSignal,
): Promise<State> {
  if (ask.k === "example") {
    const featured = FEATURED.find((f) => f.slug === ask.slug);
    return featured
      ? { k: "report", report: featured.report, source: { k: "example" } }
      : { k: "missing", why: "no-repo", slug: ask.slug };
  }
  const slug = ask.slug;
  const hit = await readGrade(slug);
  if (hit?.view.k === "report")
    return {
      k: "report",
      report: hit.view.audit,
      source: { k: "cached", gradedAt: hit.gradedAt },
    };
  if (hit?.view.k === "empty") return { k: "missing", why: "no-harness", slug };
  return gradeLive(slug, signal);
}

/** Copies this page's URL: the link is the share unit, and it reopens the same report. */
function CopyLink() {
  const [copied, setCopied] = useState(false);
  const copy = (): void => {
    void navigator.clipboard?.writeText(window.location.href).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <button
      type="button"
      onClick={copy}
      className="inline-flex shrink-0 items-center gap-1.5 text-muted-foreground hover:text-accent"
    >
      <Link2 className="h-4 w-4" aria-hidden />
      {copied ? "Copied" : "Copy link"}
    </button>
  );
}

export function ReportPage() {
  const [ask] = useState(readAsk);
  const slug = ask?.slug ?? null;
  const [state, setState] = useState<State>(
    ask === null
      ? { k: "missing", why: "no-repo", slug: "" }
      : { k: "loading", slug: ask.slug },
  );

  useEffect(() => {
    if (ask === null) return;
    const ac = new AbortController();
    void load(ask, ac.signal).then((s) => {
      if (!ac.signal.aborted) setState(s);
    });
    return () => ac.abort();
  }, [ask]);

  /** Grades again past the cache, so a fixed repo shows its new grade now. */
  const regrade = (): void => {
    if (slug === null) return;
    setState({ k: "loading", slug });
    void gradeLive(slug, new AbortController().signal).then(setState);
  };

  return (
    <div className="min-h-screen bg-background">
      <nav className="mx-auto flex w-full max-w-[66rem] items-center justify-between gap-4 px-5 py-5 text-sm">
        <a
          href="../#try"
          className="inline-flex items-center gap-1.5 text-muted-foreground no-underline hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden /> testbud.dev
        </a>
        {slug && (
          <span className="flex min-w-0 items-center gap-3">
            <span className="truncate font-mono text-foreground">{slug}</span>
            {state.k === "report" && state.source.k === "cached" && (
              <CachedBadge
                gradedAt={state.source.gradedAt}
                onRegrade={regrade}
              />
            )}
            {state.k === "report" && <CopyLink />}
          </span>
        )}
      </nav>
      {state.k === "report" ? (
        <Report data={state.report} showFooter={false} />
      ) : (
        <main className="mx-auto max-w-[66rem] px-5 py-16">
          <p className="text-muted-foreground">
            {state.k === "loading"
              ? `Grading ${state.slug} in your browser…`
              : MISSING_TEXT[state.why]}
          </p>
          {state.k === "missing" && (
            <a
              href="../#try"
              className="mt-4 inline-block font-medium text-accent no-underline hover:underline"
            >
              Grade a repo ›
            </a>
          )}
        </main>
      )}
    </div>
  );
}
