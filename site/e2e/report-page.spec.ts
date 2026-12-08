import { test, expect, type Locator, type Page } from "@playwright/test";

import { DEMO_SOURCES } from "../src/demo/reports/sources";

/**
 * The full report has its own page, `/report/`, opened from the landing demo.
 * Checked on the built page with its real stylesheet: the link the demo hands
 * out opens a report, and at the widths a desktop reads it nothing in the report
 * lays itself out by the viewport (a two-column hero or figure row in a column
 * too narrow for it) or sits half-transparent while it is read.
 */

const example = DEMO_SOURCES[0]?.slug ?? "";
const reportUrl = `/report/?example=${encodeURIComponent(example)}`;

async function openReport(page: Page): Promise<Locator> {
  await page.goto(reportUrl);
  const hero = page.locator('section[aria-labelledby="report-verdict"]');
  await expect(hero).toBeVisible();
  return page.locator("#root > div");
}

test("the demo's link opens the example's full report", async ({ page }) => {
  await page.goto("/");
  const frame = page.locator("[data-report-frame]");
  await frame.getByRole("link", { name: /full report/i }).click();
  // Guards: the relative link resolving outside the site (base "./"), or the
  // page rendering blank.
  await expect(page).toHaveURL(new RegExp(`/report/\\?example=`));
  await expect(page.getByRole("img", { name: /^Grade [A-F]/ })).toBeVisible();
  await expect(page.getByText(example).first()).toBeVisible();
});

test("a link to an unknown example says so", async ({ page }) => {
  await page.goto("/report/?example=nobody%2Fnothing");
  // Guards: a blank page for a link the page cannot serve.
  await expect(page.getByText(/No report for this link/)).toBeVisible();
});

for (const width of [1000, 1280]) {
  test.describe(`the report page at ${String(width)}px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("stays opaque at every scroll position", async ({ page }) => {
      const frame = await openReport(page);
      const opacities = await frame.evaluate(async (el) => {
        // From the top of the report to its bottom: a scroll-driven fade runs
        // over exactly that range.
        const top = el.getBoundingClientRect().top + window.scrollY;
        const seen: number[] = [];
        for (let dy = -window.innerHeight; dy < el.offsetHeight; dy += 300) {
          window.scrollTo(0, Math.max(0, top + dy));
          await new Promise((r) => setTimeout(r, 120));
          seen.push(Number(getComputedStyle(el).opacity));
        }
        return seen;
      });
      // Guards: the loop measuring nothing and passing.
      expect(opacities.length).toBeGreaterThan(3);
      // Guards: a scroll-driven fade holding the report half-transparent (ghost text).
      expect(opacities.every((o) => o === 1)).toBe(true);
    });

    test("keeps each always-loaded figure clear of its neighbours", async ({
      page,
    }) => {
      const frame = await openReport(page);
      // The band's id is on its heading; the section is labelled by it.
      const band = frame.locator('section[aria-labelledby="report-loaded"]');
      const clashes = await band.evaluate((root) => {
        // The rendered TEXT, not the element's box: a figure too wide for its
        // column overflows the box, so the box alone never collides.
        const box = (el: Element | null | undefined) => {
          if (!el) return undefined;
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getBoundingClientRect();
        };
        const out: string[] = [];
        const total = box(root.querySelector("p"));
        const list = box(root.querySelector("ul"));
        if (!total || !list) return ["no total or no list"];
        const apart = total.bottom <= list.top || total.right <= list.left;
        if (!apart) out.push("the total overlaps the parts list");
        for (const li of root.querySelectorAll("ul > li")) {
          const figure = box(li.children[0]);
          const label = box(li.children[1]);
          if (figure && label && figure.right > label.left) {
            out.push(`a share runs into "${li.textContent ?? ""}"`);
          }
        }
        return out;
      });
      // Guards: "72,620" colliding with "100%", and a share into its label.
      expect(clashes).toEqual([]);
    });
  });
}
