/**
 * Renders the README's terminal sample, `testbud-audit-terminal.png`, from a
 * real `testbud audit` run, and writes the plain text it drew beside it
 * (`testbud-audit-terminal.txt`). Human-run; never in CI. Its test reruns the
 * audit and fails when that text no longer matches, so a change to the
 * audit's output cannot leave the picture stale.
 *
 *   npm run build && node tools/render-audit-image.ts
 *
 * Steps: run the built CLI on `test/fixtures/lint-mixed-findings` with colour
 * forced on, keep the title, the graded rings' score rows, the grade line and its
 * arithmetic (each under 50 columns, so the text stays readable on a phone with nothing
 * wrapped; the findings under each ring are left out), turn the ANSI colours into HTML with
 * `ansi-to-html`, and screenshot that in Chromium through Playwright.
 *
 * Playwright comes with the `site/` workspace; its Chromium once per machine:
 * `npx playwright install chromium`. A Chromium installed elsewhere is used
 * when `CHROMIUM_PATH` names it.
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import Convert from "ansi-to-html";

const ROOT = resolve(import.meta.dirname, "..");
const FIXTURE = resolve(ROOT, "test/fixtures/lint-mixed-findings");
const OUT = resolve(ROOT, "testbud-audit-terminal.png");
/** The text the picture shows, committed so a test can compare it. */
export const DRAWN_TEXT = resolve(ROOT, "testbud-audit-terminal.txt");
/** The command that brings the picture back in line, named in every error. */
export const REGENERATE = "npm run build && node tools/render-audit-image.ts";

/** GitHub dark palette, so the picture matches the page around it. */
const PALETTE = {
  fg: "#c9d1d9",
  bg: "#0d1117",
  red: "#f85149",
  green: "#3fb950",
  yellow: "#d29922",
  gray: "#8b949e",
};

/**
 * The audit's coloured terminal output on the fixture. It runs on a throwaway
 * copy, because `audit` writes its report and state under `.testbud/`.
 */
export function runAudit(): string {
  const env: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: "1" };
  delete env.NO_COLOR;
  const dir = mkdtempSync(join(tmpdir(), "testbud-readme-picture-"));
  try {
    cpSync(FIXTURE, dir, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (src) => basename(src) !== ".testbud",
    });
    return execFileSync(
      process.execPath,
      [resolve(ROOT, "dist/cli.js"), "audit", "--no-html", "--no-json"],
      { cwd: dir, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The title, the graded rings' score rows, then the grade line and the
 * arithmetic line under it (when the audit prints one). A finding or
 * detail line is indented deeper than a ring row and is left out: at 90 columns
 * it would shrink the whole picture to ~6px text on a phone.
 */
export function gradedPart(output: string): string[] {
  const lines = output.split("\n");
  const text = lines.map((l) => stripVTControlCharacters(l));
  const start = text.findIndex((l) => l.trim() === "Harness audit");
  const end = text.findIndex((l) => l.includes("advisory (not graded)"));
  const grade = text.findIndex((l) => l.startsWith("Harness health:"));
  if (start < 0 || end <= start || grade < 0) {
    throw new Error(
      "render-audit-image: the audit output no longer has the 'Harness audit' title, an advisory ring and a 'Harness health:' line; update gradedPart()",
    );
  }
  const indent = (i: number): number => (text[i] ?? "").search(/\S|$/);
  const rows = lines
    .slice(start + 1, end)
    .filter(
      (_, k) =>
        (text[start + 1 + k] ?? "").trim() !== "" && indent(start + 1 + k) < 4,
    );
  const derivation = (text[grade + 1] ?? "").startsWith("  = ")
    ? [lines[grade + 1] ?? ""]
    : [];
  return [
    lines[start] ?? "",
    "",
    ...rows,
    "",
    lines[grade] ?? "",
    ...derivation,
  ];
}

/** What the picture shows, without colour: the form the test compares. */
export function drawnText(output: string): string {
  return (
    gradedPart(output)
      .map((l) => stripVTControlCharacters(l).trimEnd())
      .join("\n") + "\n"
  );
}

function page(body: string): string {
  const p = PALETTE;
  const dot = (c: string) => `<span style="color:${c}">●</span>`;
  return `<html><body style="margin:0;background:transparent">
<div id="t" style="display:inline-block;background:${p.bg};border-radius:10px;padding:0 0 18px;font:14px/1.5 'DejaVu Sans Mono',Menlo,monospace;color:${p.fg}">
<div style="padding:10px 14px">${dot("#ff5f56")} ${dot("#ffbd2e")} ${dot("#27c93f")}</div>
<pre style="margin:0;padding:0 22px;font:inherit"><span style="color:${p.gray}">$</span> npx testbud audit\n\n${body}</pre>
</div></body></html>`;
}

async function main(): Promise<void> {
  const output = runAudit();
  const ansi = gradedPart(output).join("\n");
  const html = new Convert({
    fg: PALETTE.fg,
    bg: PALETTE.bg,
    escapeXML: true,
    colors: {
      1: PALETTE.red,
      2: PALETTE.green,
      3: PALETTE.yellow,
      8: PALETTE.gray,
    },
  }).toHtml(ansi);
  const { chromium } = await import("playwright").catch(() => {
    throw new Error(
      "render-audit-image: Playwright is missing. Run `npm install` at the repo root (the site/ workspace brings it), then retry.",
    );
  });
  const executablePath = process.env.CHROMIUM_PATH;
  const browser = await chromium.launch(
    executablePath === undefined ? {} : { executablePath },
  );
  try {
    const tab = await browser.newPage({ deviceScaleFactor: 2 });
    await tab.setContent(page(html));
    await tab.locator("#t").screenshot({ path: OUT, omitBackground: true });
  } finally {
    await browser.close();
  }
  writeFileSync(DRAWN_TEXT, drawnText(output));
  process.stdout.write(
    `wrote ${OUT} (${String(readFileSync(OUT).length)} bytes) and ${DRAWN_TEXT}\n`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
