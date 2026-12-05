/**
 * `local/no-skill-format`: generic code that spells the skill file's name is
 * reported; a comment, another file name and an identifier stay silent.
 */
import { RuleTester } from "eslint";
import tsparser from "@typescript-eslint/parser";
import { describe, it } from "vitest";

import rule from "./no-skill-format.mjs";

RuleTester.describe = describe as never;
RuleTester.it = it as never;
RuleTester.itOnly = it.only as never;

const tester = new RuleTester({
  languageOptions: {
    parser: tsparser as never,
    ecmaVersion: 2022,
    sourceType: "module",
  },
});

const OPTIONS = [{ names: ["SKILL.md"] }];

tester.run("no-skill-format", rule as never, {
  valid: [
    ["a comment naming the file", "// reads SKILL.md\nconst x = 1;"],
    ["another markdown file", 'const f = "README.md";'],
    ["an identifier", "const skillMd = 1;"],
    ["a longer name that only starts alike", 'const f = "SKILL.mdx";'],
  ].map(([name, code]) => ({ name, code, options: OPTIONS })),
  invalid: [
    // Guards: each way generic code spells the format is one finding.
    ["a string literal", 'const f = "SKILL.md";', 1],
    ["a path holding it", 'const p = "skills/x/SKILL.md";', 1],
    ["a template part", "const p = `${dir}/SKILL.md`;", 1],
    ["a literal type", 'type F = "SKILL.md";', 1],
  ].map(([name, code, errors]) => ({
    name: String(name),
    code: String(code),
    options: OPTIONS,
    errors: Number(errors),
  })),
});
