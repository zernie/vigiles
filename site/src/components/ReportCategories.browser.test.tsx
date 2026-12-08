/**
 * The caption under each category ring. A category with no score carries the
 * reason it has none, not findings: the terminal prints `n/a` beside that
 * reason, so the report must not count it as a finding.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { Report, SAMPLE, type AuditReport } from "@vigiles/report-view";

afterEach(cleanup);

function withTriggering(
  patch: Partial<AuditReport["score"]["categories"][number]>,
): AuditReport {
  return {
    ...SAMPLE,
    score: {
      ...SAMPLE.score,
      categories: SAMPLE.score.categories.map((c) =>
        c.key === "Triggering" ? { ...c, ...patch } : c,
      ),
    },
  };
}

/** The ring item labelled `key` (its name sits under the ring). */
function ring(key: string): HTMLElement {
  const name = screen
    .getAllByText(key, { exact: true })
    .find((el) => el.closest("li"));
  const li = name?.closest("li");
  if (!(li instanceof HTMLElement)) throw new Error(`no ring for ${key}`);
  return li;
}

describe("category ring captions", () => {
  it("a category with no score is not scored, whatever its reason says", () => {
    render(
      <Report
        data={withTriggering({
          score: null,
          findings: [
            "no skill read — nothing whose triggering could be scored",
          ],
        })}
      />,
    );
    // Guards: the reason for n/a counted as "1 finding" while the terminal
    // printed it as a note beside n/a.
    expect(within(ring("Triggering")).getByText("not scored")).toBeTruthy();
    expect(within(ring("Triggering")).queryByText(/finding/)).toBeNull();
  });

  it("a scored category still counts its findings", () => {
    render(
      <Report data={withTriggering({ score: 92, findings: ["a", "b"] })} />,
    );
    expect(within(ring("Triggering")).getByText("2 findings")).toBeTruthy();
  });
});
