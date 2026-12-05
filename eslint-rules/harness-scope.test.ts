/**
 * `local/harness-scope`: every way a test picks one harness is one finding per
 * site, and iterating the whole registry stays silent.
 */
import { RuleTester } from "eslint";
import tsparser from "@typescript-eslint/parser";
import { describe, it } from "vitest";

import rule from "./harness-scope.mjs";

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

const OPTIONS = [
  {
    defaults: ["defaultAdapter", "defaultHarnessTestAdapter"],
    registry: "ADAPTERS",
    adapters: ["alphaAdapter", "betaAdapter"],
  },
];

tester.run("harness-scope", rule as never, {
  valid: [
    ["mapping the registry", "ADAPTERS.map((a) => a.name);"],
    ["filtering it", "ADAPTERS.filter((a) => a.shellHooks);"],
    ["flatMapping it", "ADAPTERS.flatMap((a) => [a]);"],
    ["a for…of over it", "for (const a of ADAPTERS) use(a);"],
    ["some / every", "ADAPTERS.some((a) => a.x) && ADAPTERS.every(f);"],
    ["its length", "const n = ADAPTERS.length;"],
    ["the suite import", 'import { suite } from "./testing/h.js";'],
    [
      "an adapter that is this directory's own (not in `adapters`)",
      'import { gammaAdapter } from "./adapter.js";',
    ],
    ["indexing another array", "const [x] = OTHER; OTHER[0]; OTHER.find(f);"],
    ["a property named like a pick", "obj.find(f); obj[0];"],
  ].map(([name, code]) => ({ name, code, options: OPTIONS })),
  invalid: [
    [
      "the default adapter",
      'import { defaultAdapter } from "./adapter-registry.js";',
      1,
    ],
    [
      "the default test adapter",
      'import { defaultHarnessTestAdapter as d } from "./adapter-registry.js";',
      1,
    ],
    [
      "both defaults: one finding each",
      'import { defaultAdapter, defaultHarnessTestAdapter } from "./r.js";',
      2,
    ],
    ["index 0", "const a = ADAPTERS[0];", 1],
    ["any index", "const a = ADAPTERS[i];", 1],
    ["each index is its own site", "use(ADAPTERS[0], ADAPTERS[1]);", 2],
    ["destructuring", "const [first] = ADAPTERS;", 1],
    ["destructuring with a rest", "const [, second, ...rest] = ADAPTERS;", 1],
    ["find", "const a = ADAPTERS.find((x) => x.shellHooks);", 1],
    ["findLast", "const a = ADAPTERS.findLast(f);", 1],
    ["at", "const a = ADAPTERS.at(-1);", 1],
    // Guards: the allowlist, not a list of picks — methods nobody listed are caught.
    ["reduce", "const a = ADAPTERS.reduce((first) => first);", 1],
    ["slice", "const a = ADAPTERS.slice(0, 1);", 1],
    ["findIndex", "const i = ADAPTERS.findIndex(f);", 1],
    ["a method read without a call", "const pick = ADAPTERS.find;", 1],
    [
      "a concrete adapter outside its directory",
      'import { alphaAdapter } from "./adapters/alpha/adapter.js";',
      1,
    ],
    [
      "two concrete adapters",
      'import { alphaAdapter } from "./a.js"; import { betaAdapter } from "./b.js";',
      2,
    ],
  ].map(([name, code, errors]) => ({
    name: String(name),
    code: String(code),
    options: OPTIONS,
    errors: Number(errors),
  })),
});
