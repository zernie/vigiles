/**
 * Renders the README's terminal sample, `vigiles-audit-terminal.png`, from a
 * real `vigiles audit` run, and writes the plain text it drew beside it
 * (`vigiles-audit-terminal.txt`). Human-run; never in CI. Its test reruns the
 * audit and fails when that text no longer matches, so a change to the
 * audit's output cannot leave the picture stale.
 *
 *   npm run build && node tools/render-audit-image.ts
 *
 * Steps: run the built CLI on `test/fixtures/lint-mixed-findings` with colour
 * forced on, keep the graded part (from the "Harness audit" title to the first
 * advisory ring) plus the grade line, turn the ANSI colours into HTML with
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
const OUT = resolve(ROOT, "vigiles-audit-terminal.png");
/** The text the picture shows, committed so a test can compare it. */
export const DRAWN_TEXT = resolve(ROOT, "vigiles-audit-terminal.txt");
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
 * copy, because `audit` writes its report and state under `.vigiles/`.
 */
export function runAudit(): string {
  const env: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: "1" };
  delete env.NO_COLOR;
  const dir = mkdtempSync(join(tmpdir(), "vigiles-readme-picture-"));
  try {
    cpSync(FIXTURE, dir, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (src) => basename(src) !== ".vigiles",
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

/** The graded rings with their findings, then the grade line. */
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
  return [...lines.slice(start, end), lines[grade] ?? ""];
}

/** What the picture shows, without colour: the form the test compares. */
export function drawnText(output: string): string {
  return (
    gradedPart(output)
      .map((l) => stripVTControlCharacters(l).trimEnd())
      .join("\n") + "\n"
  );
}

/**
 * Columns the picture wraps at. GitHub shows a README image at most ~360 CSS px
 * wide on a phone; at 52 columns of 14px monospace the text lands near 11px
 * there, readable without opening the image. A wider picture shrinks to ~6px.
 */
const WRAP_COLUMNS = 52;

/**
 * One output line as HTML that wraps with a hanging indent: a continuation
 * starts two columns past the line's own indent, under the text after `└` or `→`.
 */
function lineHtml(convert: Convert, ansiLine: string): string {
  const hang = stripVTControlCharacters(ansiLine).search(/\S|$/) + 2;
  const body = convert.toHtml(ansiLine);
  return `<div style="padding-left:${String(hang)}ch;text-indent:-${String(hang)}ch">${body === "" ? "&nbsp;" : body}</div>`;
}

function page(lines: readonly string[]): string {
  const p = PALETTE;
  const dot = (c: string) => `<span style="color:${c}">●</span>`;
  return `<html><body style="margin:0;background:transparent">
<div id="t" style="display:inline-block;background:${p.bg};border-radius:10px;padding:0 0 14px;font:14px/1.45 'DejaVu Sans Mono',Menlo,monospace;color:${p.fg}">
<div style="padding:10px 14px">${dot("#ff5f56")} ${dot("#ffbd2e")} ${dot("#27c93f")}</div>
<div style="padding:0 14px;width:${String(WRAP_COLUMNS)}ch;white-space:pre-wrap"><div><span style="color:${p.gray}">$</span> npx vigiles audit</div><div>&nbsp;</div>${lines.join("")}</div>
</div></body></html>`;
}

async function main(): Promise<void> {
  const output = runAudit();
  const convert = new Convert({
    fg: PALETTE.fg,
    bg: PALETTE.bg,
    escapeXML: true,
    colors: {
      1: PALETTE.red,
      2: PALETTE.green,
      3: PALETTE.yellow,
      8: PALETTE.gray,
    },
  });
  const lines = gradedPart(output).map((l) => lineHtml(convert, l));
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
    await tab.setContent(page(lines));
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
