/**
 * The name testbud was published under before (`vigiles`), and the pure
 * spellings `testbud migrate` and its one-line nudge need — the ONE owner of
 * the old name.
 *
 * 🔴 NOTHING ELSE READS THE OLD NAME. The rename was breaking on purpose: the
 * CLI does not accept `.vigilesrc.json`, `.vigiles/`, a `vigiles:sha256` stamp
 * or a hook line that starts `node_modules/vigiles`. A reader that quietly
 * accepted both spellings would let a half-migrated repository look healthy.
 * Only `migrate` (which rewrites) and the nudge (which says to run it) ask.
 *
 * Node-free and pure: `integrity-header.ts`, which the browser scan bundles,
 * imports {@link LEGACY_NAME}.
 */

/** The old package, binary, marker and directory name. */
export const LEGACY_NAME = "vigiles";

/** The old GitHub repository: a workflow's `uses:` and an old plugin declaration may still name it. */
export const LEGACY_REPO = `zernie/${LEGACY_NAME}`;

/** The old config file. */
export const LEGACY_CONFIG_FILE = ".vigilesrc.json";

/** The old state directory (hooks, stamps, generated types, eval locks). */
export const LEGACY_STATE_DIR = ".vigiles";

/** The old plugin id and marketplace name a settings file may declare. */
export const LEGACY_PLUGIN_ID = "vigiles@vigiles";
export const LEGACY_MARKETPLACE_NAME = "vigiles";

/**
 * A string testbud writes, spelled the way the vigiles release that shipped
 * the same code wrote it: every `testbud` → `vigiles`, case kept.
 *
 * This is how a vigiles-era line is recognised WITHOUT parsing it: the rename
 * changed nothing but the name (the PR that made it diffed both builds' outputs
 * to prove that), so the line an old release wrote for a hook is exactly this
 * function applied to the line testbud plans for the same hook. A user's line
 * is then compared with it by string equality, never read.
 */
export function legacySpelling(text: string): string {
  return text
    .replaceAll("testbud", "vigiles")
    .replaceAll("Testbud", "Vigiles")
    .replaceAll("TESTBUD", "VIGILES");
}

/**
 * The opening of an HTML-comment marker testbud reads in markdown, under the
 * old name: `<!-- vigiles:` (stamps, purity, effect, ignore, enforce …),
 * `<!-- /vigiles:` (a closing region) and `<!-- vigiles-disable`. Whitespace
 * after `<!--` varies in hand-written markers, so it is kept as written.
 */
const LEGACY_MARKER_OPENER = /<!--(\s*)(\/?)vigiles(?=[:-])/g;

/**
 * Markdown with every testbud marker renamed from its vigiles-era spelling.
 * Only marker openers change: prose that mentions vigiles is the author's.
 */
export function withCurrentMarkers(markdown: string): string {
  return markdown.replace(LEGACY_MARKER_OPENER, "<!--$1$2testbud");
}

/** Whether markdown carries a vigiles-era marker. */
export function hasLegacyMarkers(markdown: string): boolean {
  return withCurrentMarkers(markdown) !== markdown;
}
