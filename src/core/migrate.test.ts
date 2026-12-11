/**
 * The pure rewrites behind `testbud migrate`: module specifiers through the TypeScript parser,
 * compiled markdown by its stamp, presets, and the package swap command. The disk side and
 * the CLI are covered in `src/migrate.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { addHash } from "./compile.js";
import {
  findIntegrityHeader,
  findLegacyIntegrityHeader,
} from "./integrity-header.js";
import { sha256short } from "./hash.js";
import { LEGACY_NAME, legacySpelling } from "./legacy-names.js";
import {
  currentExtends,
  currentModuleSpecifier,
  hasLegacyFrontmatterKey,
  migrateMarkdown,
  removeLegacyPackageCommand,
  withCurrentModuleSpecifiers,
} from "./migrate.js";

const OLD = LEGACY_NAME;

describe("currentModuleSpecifier", () => {
  it("renames the package and its subpaths, nothing else", () => {
    expect(currentModuleSpecifier(OLD)).toBe("testbud");
    expect(currentModuleSpecifier(`${OLD}/hook`)).toBe("testbud/hook");
    // Guards: a different package whose name only starts with the old one.
    expect(currentModuleSpecifier(`${OLD}-plugin`)).toBeUndefined();
    expect(currentModuleSpecifier(`@scope/${OLD}`)).toBeUndefined();
  });
});

describe("withCurrentModuleSpecifiers", () => {
  it("renames imports, exports, require, import() and enforce refs", () => {
    const text = [
      `import { a } from "${OLD}/spec";`,
      `export * from '${OLD}';`,
      `const b = require("${OLD}/hook");`,
      `const c = await import("${OLD}/eval");`,
      `type D = import("${OLD}").Spec;`,
      `enforce("${OLD}/a-rule");`,
    ].join("\n");
    const next = withCurrentModuleSpecifiers("x.ts", text);
    expect(next).not.toContain(OLD);
    // Guards: a rewrite that touches more than the characters between the quotes.
    expect(next).toBe(legacySpellingInverse(text));
  });

  it("leaves a string that only says the old name", () => {
    const text = `const label = "${OLD}/hook";\nconsole.log("${OLD}");\nimport x from "${OLD}-plugin";\n`;
    // Guards: a pattern rewrite of the user's own strings.
    expect(withCurrentModuleSpecifiers("x.mjs", text)).toBe(text);
  });

  it("parses each extension as its language", () => {
    const tsx = `import { a } from "${OLD}";\nconst el = <div>{a}</div>;\n`;
    expect(withCurrentModuleSpecifiers("x.tsx", tsx)).not.toContain(OLD);
  });
});

/** The text with every old name replaced: what a full rename of `text` reads as. */
function legacySpellingInverse(text: string): string {
  return text.replaceAll(OLD, "testbud");
}

describe("migrateMarkdown", () => {
  const body = `# Project\n\n<!-- ${OLD}:file package.json -->\n`;
  /** What the last vigiles release compiled from `spec`: its body hashed under its own header. */
  const compiledByOldRelease = (spec: string) =>
    legacySpelling(addHash(body, spec));

  it("re-stamps a compiled file whose old stamp verifies", () => {
    const old = compiledByOldRelease("CLAUDE.md.spec.ts");
    expect(findLegacyIntegrityHeader(old)).not.toBeNull();
    const result = migrateMarkdown(old);
    expect(result.kind).toBe("restamped");
    if (result.kind !== "restamped") return;
    const header = findIntegrityHeader(result.text);
    // Guards: a re-stamped file that testbud's own check would call edited.
    expect(header).not.toBeNull();
    expect(header && sha256short(header.withoutHeader)).toBe(header?.hash);
    expect(header?.specFile).toBe("CLAUDE.md.spec.ts");
    // Guards: a migration that is not idempotent.
    expect(migrateMarkdown(result.text).kind).toBe("unchanged");
  });

  it("keeps the old hash of a compiled file edited by hand", () => {
    const old = `${compiledByOldRelease("CLAUDE.md.spec.ts")}\nAdded by hand.\n`;
    const result = migrateMarkdown(old);
    expect(result.kind).toBe("edited-since-compile");
    if (result.kind !== "edited-since-compile") return;
    const header = findIntegrityHeader(result.text);
    // Guards: a hand edit blessed with a fresh stamp, hiding it from lint.
    expect(header).not.toBeNull();
    expect(header && sha256short(header.withoutHeader)).not.toBe(header?.hash);
  });

  it("renames the markers of a hand-written file and leaves its prose", () => {
    const text = `# Notes\n\n<!--  ${OLD}:file a.md -->\n<!-- /${OLD}:effect -->\nWe used ${OLD} before.\n`;
    const result = migrateMarkdown(text);
    expect(result.kind).toBe("markers");
    if (result.kind !== "markers") return;
    expect(result.text).toContain("<!--  testbud:file a.md -->");
    expect(result.text).toContain("<!-- /testbud:effect -->");
    // Guards: the author's prose rewritten as if it were a marker.
    expect(result.text).toContain(`We used ${OLD} before.`);
  });

  it("leaves markdown with no old marker unchanged", () => {
    expect(migrateMarkdown(`# ${OLD}\n`).kind).toBe("unchanged");
  });
});

describe("removeLegacyPackageCommand", () => {
  it("spells the removal in each manager's own words", () => {
    expect(removeLegacyPackageCommand("npm")).toBe(`npm uninstall ${OLD}`);
    expect(removeLegacyPackageCommand("pnpm")).toBe(`pnpm remove ${OLD}`);
    expect(removeLegacyPackageCommand("yarn")).toBe(`yarn remove ${OLD}`);
    expect(removeLegacyPackageCommand("deno")).toBe(`deno remove npm:${OLD}`);
    // Guards: an unknown manager given no command at all.
    expect(removeLegacyPackageCommand("other")).toBe(`npm uninstall ${OLD}`);
  });
});

describe("currentExtends", () => {
  it("renames old presets, in a string or an array, and keeps the rest", () => {
    expect(currentExtends(`${OLD}:recommended`)).toBe("testbud:recommended");
    expect(currentExtends([`${OLD}:experimental`, "./base.json"])).toEqual([
      "testbud:experimental",
      "./base.json",
    ]);
    expect(currentExtends(undefined)).toBeUndefined();
  });
});

describe("hasLegacyFrontmatterKey", () => {
  it("finds a top-level old key in frontmatter only", () => {
    expect(hasLegacyFrontmatterKey(`---\n${OLD}:\n  - a\n---\n# x\n`)).toBe(
      true,
    );
    expect(hasLegacyFrontmatterKey(`# x\n\n${OLD}: not frontmatter\n`)).toBe(
      false,
    );
  });
});
