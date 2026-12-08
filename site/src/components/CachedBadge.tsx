import { RotateCw } from "lucide-react";

/** Coarse relative age — "just now" / "12 min ago" / "3 h ago" / "2 d ago". */
export function relativeAge(from: number, now: number): string {
  const s = Math.max(0, Math.round((now - from) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

/** The header provenance strip on a cached hit — honest age + a one-click re-grade
 *  so a cached grade is never silently stale. */
export function CachedBadge({
  gradedAt,
  onRegrade,
}: {
  gradedAt: number;
  onRegrade: () => void;
}) {
  return (
    <span className="flex items-center gap-2 text-muted-foreground">
      <span className="hidden sm:inline">
        graded {relativeAge(gradedAt, Date.now())}
      </span>
      <span className="hidden sm:inline">·</span>
      <button
        type="button"
        onClick={onRegrade}
        className="inline-flex items-center gap-1 transition-colors hover:text-accent"
      >
        <RotateCw className="h-3 w-3" aria-hidden /> re-grade
      </button>
    </span>
  );
}
