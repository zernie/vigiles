/**
 * The `/report/?repo=` page serves a cached grade for up to a day. A cached grade
 * shows its age and a re-grade that goes past the cache; a baked example shows
 * neither, since it is not a grade of the live repo.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { SAMPLE } from "@testbud/report-view";
import { FEATURED } from "@/demo/featured";

const THREE_HOURS = 3 * 60 * 60 * 1000;

vi.mock("@/demo/gradeCache", () => ({
  readGrade: vi.fn(async (slug: string) => ({
    view: { k: "report", slug, audit: SAMPLE },
    gradedAt: Date.now() - THREE_HOURS,
  })),
  writeGrade: vi.fn(async () => undefined),
}));
vi.mock("@/demo/fetchRepo", () => ({
  fetchRepo: vi.fn(async () => ({ kind: "not-found" })),
}));

const { ReportPage } = await import("./ReportPage");
const { fetchRepo } = await import("@/demo/fetchRepo");

afterEach(() => {
  cleanup();
  vi.mocked(fetchRepo).mockClear();
});

function open(query: string): void {
  window.history.replaceState(null, "", `/report/${query}`);
  render(<ReportPage />);
}

describe("a cached grade on /report", () => {
  it("shows its age, and re-grade fetches the repo again", async () => {
    open("?repo=acme/tools");
    // Guards: a day-old cached grade passing as freshly computed.
    expect(await screen.findByText(/graded 3 h ago/)).toBeTruthy();
    expect(fetchRepo).not.toHaveBeenCalled();
    screen.getByRole("button", { name: /re-grade/ }).click();
    // Guards: re-grade reading the same cache entry instead of GitHub.
    expect(await screen.findByText(/not found, or private/i)).toBeTruthy();
    expect(fetchRepo).toHaveBeenCalledTimes(1);
  });

  it("a baked example shows no age and no re-grade", async () => {
    const f = FEATURED[0];
    if (!f) throw new Error("no featured example");
    open(`?example=${f.slug}`);
    expect(await screen.findByText("Copy link")).toBeTruthy();
    // Guards: the badge leaking onto a report that is not a cached grade.
    expect(screen.queryByRole("button", { name: /re-grade/ })).toBeNull();
  });
});
