// A plain-JS ESLint rule: eslint.config.mjs imports it directly, without a
// TypeScript build, like every other rule in this directory.
/**
 * An ESLint check on testbud' OWN source code: generic code (everything in
 * `src/` outside `src/adapters/**`) may not spell the skill file's name
 * (`SKILL.md`). Registered as `local/no-skill-format`.
 *
 * Where a harness keeps skills, and what a skill file is, is the adapter's
 * knowledge (testbud#999). Generic code that names the file cannot serve a
 * harness that keeps skills in another format. Old sites are grandfathered in
 * `eslint-suppressions.json`, which only shrinks; a new spelling is an error.
 *
 * Same engine as `no-harness-names` (`./no-foreign-names.mjs`): an AST rule over
 * literals and template parts, so a comment that says SKILL.md is not a finding.
 */
import { foreignNamesRule } from "./no-foreign-names.mjs";

export default foreignNamesRule({
  description:
    "Forbid generic code from spelling the skill file's name; the adapter knows the format.",
  messages: {
    hardcoded:
      'Generic code must not spell the skill file "{{name}}" ({{where}}). ' +
      "What a skill file is belongs to the harness adapter (src/adapters/<harness>/); " +
      "read it from the adapter instead (testbud#999).",
    literal:
      '"{{text}}" spells the skill file "{{name}}" ({{where}}). Read it from the adapter instead.',
  },
});
