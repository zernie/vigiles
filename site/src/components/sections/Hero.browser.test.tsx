/**
 * The hero at phone width. Contract: the headline wraps inside its own box.
 * No stylesheet loads here, so the terminal's own sideways scroll is not
 * visible to this test; e2e/mobile.spec.ts checks page width on the built site.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { page } from "@vitest/browser/context";
import { Hero } from "./Hero";

afterEach(cleanup);

describe("Hero at 390px", () => {
  it("keeps the headline inside its box", async () => {
    await page.viewport(390, 844);
    render(<Hero />);
    const h1 = screen.getByRole("heading", { level: 1 });
    // Guards: the headline never overflows its own box.
    expect(h1.scrollWidth).toBeLessThanOrEqual(h1.clientWidth);
  });
});
