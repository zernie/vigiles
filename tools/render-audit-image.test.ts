/**
 * The README's terminal picture is rendered from a real audit run; this keeps
 * it honest. It reruns the audit on the same fixture and compares the text with
 * the text the picture was drawn from, so changing what the audit prints fails
 * here until the picture is regenerated.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DRAWN_TEXT,
  REGENERATE,
  drawnText,
  gradedPart,
  runAudit,
} from "./render-audit-image.ts";

describe("README terminal picture", () => {
  it("shows what the audit prints today", () => {
    // Guards: a change to the audit's terminal output leaves the README picture stale.
    const now = drawnText(runAudit());
    const drawn = readFileSync(DRAWN_TEXT, "utf8");
    expect(now, `the README picture is stale; run: ${REGENERATE}`).toBe(drawn);
  });

  it("refuses output without the parts it draws", () => {
    // Guards: a reshaped audit output fails loudly instead of drawing an empty picture.
    expect(() => gradedPart("no title here\n")).toThrow(/update gradedPart/);
  });
});
