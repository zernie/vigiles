// Reusable screenshot script — drives the pre-installed Chromium via playwright-core.
//
//   node .claude/skills/screenshot/scripts/shot.mjs <url> <outDir> [name]
//
// Env knobs: SHOT_WIDTHS="1440x900,390x844" (comma list of WxH; default desktop+mobile).
// Captures a FULL-PAGE screenshot per width, scrolling top→bottom first so scroll-reveal
// (IntersectionObserver opacity-0→in) content is actually visible — the #1 gotcha a naive
// fullPage shot hits (blank cards below the fold). Requires a server already serving <url>.
import { createRequire } from "module";
import { existsSync, statSync } from "fs";

const [, , url = "http://localhost:8899/", outDir = ".", name = "shot"] =
  process.argv;

// Resolve playwright-core from the repo root (this script may run from a scratchpad path).
const require = createRequire(process.cwd() + "/package.json");
let chromium;
try {
  ({ chromium } = require("playwright-core"));
} catch {
  console.error(
    "playwright-core not found — run: npm install --no-save playwright-core (browser NOT re-downloaded; uses PLAYWRIGHT_BROWSERS_PATH)",
  );
  process.exit(1);
}

// The pre-installed Chromium (env note: PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers).
const base = process.env.PLAYWRIGHT_BROWSERS_PATH || "/opt/pw-browsers";
const candidates = [
  `${base}/chromium/chrome-linux/chrome`,
  `${base}/chromium-1194/chrome-linux/chrome`,
  `${base}/chromium`, // the version-independent symlink the container ships
];
// A file, symlinks followed: `${base}/chromium` is a directory in some layouts.
const isFile = (p) => existsSync(p) && statSync(p).isFile();
const exe = candidates.find(isFile);
if (!exe) {
  console.error(`no chromium under ${base} — checked ${candidates.join(", ")}`);
  process.exit(1);
}

const widths = (process.env.SHOT_WIDTHS || "1440x900,390x844")
  .split(",")
  .map((s) => s.trim().split("x").map(Number))
  .map(([width, height]) => ({ width, height }));

const browser = await chromium.launch({
  executablePath: exe,
  args: ["--no-sandbox"],
});
const kinds = widths.map((vp) => (vp.width <= 600 ? "mobile" : "desktop"));
for (const [i, vp] of widths.entries()) {
  // Two widths of the same kind would overwrite one file, so add the width then.
  const kind = kinds[i];
  const label =
    kinds.filter((k) => k === kind).length > 1 ? `${kind}-${vp.width}` : kind;
  const page = await browser.newPage({
    viewport: vp,
    deviceScaleFactor: 2,
    reducedMotion: "reduce",
  });
  await page.goto(url, { waitUntil: "networkidle" });
  // Trigger scroll-reveal animations, then return to top before the full-page shot.
  await page.evaluate(async () => {
    const h = document.body.scrollHeight;
    for (let y = 0; y <= h; y += 400) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 60));
    }
    window.scrollTo(0, 0);
    await new Promise((r) => setTimeout(r, 300));
  });
  await page.waitForTimeout(500);
  const path = `${outDir}/${name}-${label}.png`;
  await page.screenshot({ path, fullPage: true });
  console.log("wrote", path);
  await page.close();
}
await browser.close();
