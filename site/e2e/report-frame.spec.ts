import { test, expect, type Locator, type Page } from "@playwright/test";

/**
 * The demo frame embeds the full report in a column about 600px wide on a wide
 * screen. Checked on the built page with its real stylesheet, at the widths the
 * site is read at on a desktop: nothing in the report may lay itself out by the
 * viewport (a two-column hero or figure row inside a column too narrow for it),
 * and nothing may sit half-transparent while it is read.
 */

const frameOf = (page: Page): Locator => page.locator("[data-report-frame]");

async function openEverything(page: Page): Promise<Locator> {
  await page.goto("/");
  const frame = frameOf(page);
  await frame
    .locator("details > summary", { hasText: "Show everything" })
    .click();
  return frame;
}

for (const width of [1000, 1280]) {
  test.describe(`the expanded demo report at ${String(width)}px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("stays opaque at every scroll position", async ({ page }) => {
      const frame = await openEverything(page);
      const opacities = await frame.evaluate(async (el) => {
        // From where the frame enters the viewport to its bottom: a scroll-driven
        // fade runs over exactly that range.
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

    test("stacks the gauge over the headline", async ({ page }) => {
      const frame = await openEverything(page);
      const gauge = await frame
        .getByRole("img", { name: /^Grade [A-F]/ })
        .boundingBox();
      const headline = await frame.locator("#report-verdict").boundingBox();
      if (!gauge || !headline) throw new Error("no hero in the frame");
      // Guards: the two-column hero putting a hero-size sentence beside the gauge.
      expect(headline.y).toBeGreaterThanOrEqual(gauge.y + gauge.height);
    });

    test("keeps each always-loaded figure clear of its neighbours", async ({
      page,
    }) => {
      const frame = await openEverything(page);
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
