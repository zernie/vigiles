/**
 * Score → band → Tailwind utility classes. Class names are LITERAL (not built by
 * string concat) so Tailwind's JIT detects and emits them. The band colors are
 * registered as theme colors in theme.css (`--color-good/warn/bad/na` for fills,
 * `--color-*-ink` for text), so these are first-class Tailwind utilities — no
 * inline styles, no arbitrary `[var()]`.
 */
export type Band = "good" | "warn" | "bad" | "na";

export function band(score: number | null): Band {
  if (score === null) return "na";
  if (score >= 90) return "good";
  if (score >= 70) return "warn";
  return "bad";
}

/** One point below the healthy band — the CLI's `CONFIDENT_BREAKAGE_CAP`. */
const DEAD_SURFACE_CEILING = 89;

/**
 * A category ring's band. Mirror of the CLI's `ringBandScore`
 * (src/audit-score.ts): a ring with a dead surface keeps its number but never
 * reads healthy; an advisory ring is neutral.
 */
export function ringBand(c: {
  score: number | null;
  advisory?: boolean;
  deadSurface?: true;
}): Band {
  if (c.advisory) return "na";
  if (c.score === null) return "na";
  return band(
    c.deadSurface ? Math.min(c.score, DEAD_SURFACE_CEILING) : c.score,
  );
}

/** Text in a band colour — the INK token, which passes 4.5:1 where the fill
 *  colour (rings, bars) does not. Never use a fill class for text. */
export const TEXT: Record<Band, string> = {
  good: "text-good-ink",
  warn: "text-warn-ink",
  bad: "text-bad-ink",
  na: "text-na-ink",
};
export const BG: Record<Band, string> = {
  good: "bg-good",
  warn: "bg-warn",
  bad: "bg-bad",
  na: "bg-na",
};
export const STROKE: Record<Band, string> = {
  good: "stroke-good",
  warn: "stroke-warn",
  bad: "stroke-bad",
  na: "stroke-na",
};
/** Full (all-sides) band border — literal class names so the JIT emits them. */
export const BORDER: Record<Band, string> = {
  good: "border-good",
  warn: "border-warn",
  bad: "border-bad",
  na: "border-na",
};
