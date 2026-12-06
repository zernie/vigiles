/**
 * The PR comment's ring badges: their colour is the ring's band, read the way
 * the terminal reads it, so a dead surface never shows as a healthy badge.
 */
import { it, expect } from "vitest";
import { ringBadges } from "./audit-pr-badges.js";
import type { CategoryScore } from "./audit-score.js";

const structure = (extra: Partial<CategoryScore>): CategoryScore => ({
  key: "Structure",
  score: 92,
  weight: 1,
  findings: [],
  ...extra,
});

const colourOf = (c: CategoryScore): string | undefined =>
  /-(\w+)\)$/.exec(ringBadges([c], undefined)[0])?.[1];

it("colours a ring with a dead surface below the healthy band", () => {
  // Guards: a dead surface reading as a healthy badge in the PR comment.
  expect(colourOf(structure({ deadSurface: true }))).toBe("green");
  expect(colourOf(structure({}))).toBe("brightgreen");
});
