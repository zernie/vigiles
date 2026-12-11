/**
 * `loadYaml` against the YAML parser a harness reads frontmatter with (#1182).
 * Each row is a block and what Bun.YAML.parse made of it — the parsed value, or
 * a throw — recorded with bun 1.4.4 on 2026-12-11 (`bun -e
 * 'console.log(JSON.stringify(Bun.YAML.parse(block)))'`). CI does not run Bun:
 * the outcomes are frozen here, so a new Bun is re-recorded by hand.
 *
 * TODO(#1186): these answers stand in for the harness's own parser and go stale
 * when it moves. Claude Code 2.1.345 bundles Bun 1.4.6, which is not on npm, so
 * they were recorded one Bun release behind it.
 *
 * js-yaml 4.3 loads the value-position shape `key: &x a: b` as a mapping where
 * js-yaml 4.1 and Bun throw; `loadYaml` refuses it. The same property at the
 * top level, on a sequence item or after an explicit `:` is one 4.3 now loads
 * and Bun loads too, so those rows must keep loading.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { loadYaml, parseYamlBlock, yaml } from "./frontmatter-read.js";

type BunOutcome = { readonly loads: unknown } | "throws";

const N = "name: a\n";

const BUN_1_4_4: readonly (readonly [string, BunOutcome])[] = [
  // Shapes js-yaml 4.1 refused and 4.3 loads, as Bun does.
  ["&x a: 1", { loads: { a: 1 } }],
  ["- &x a: b", { loads: [{ a: "b" }] }],
  ["a:\n  - &x b: c", { loads: { a: [{ b: "c" }] } }],
  ["&x a: b", { loads: { a: "b" } }],
  // The value-position shape: 4.3 loads it, 4.1 and Bun throw.
  [`${N}description: &x a: b`, "throws"],
  [`${N}description: !!str a: b`, "throws"],
  [`${N}d: &x 'a': b`, "throws"],
  [`${N}d: &x a: b # c`, "throws"],
  [`${N}d:   &x a: b`, "throws"],
  [`${N}d: &x\t a: b`, "throws"],
  [`${N}d: !!str &x a: b`, "throws"],
  ["a:\n  b: &x c: d", "throws"],
  ["- a: &x b: c", "throws"],
  [`${N}d: &x b: c\ne: f`, "throws"],
  [`\uFEFF${N}d: &x b: c`, "throws"],
  // Tags js-yaml 4.3 already refuses there.
  [`${N}description: !t a: b`, "throws"],
  [`${N}description: !!map a: b`, "throws"],
  // An escaped quote before the end, and a flow list followed by `: `.
  [`${N}description: 'Reviewer''`, "throws"],
  [`${N}description: [WIP]: does the thing`, "throws"],
  // Controls: a flow mapping on the line, a block mapping on the next one.
  [`${N}d: &x {a: b}`, { loads: { name: "a", d: { a: "b" } } }],
  [`${N}d: &x\n  a: b`, { loads: { name: "a", d: { a: "b" } } }],
  [`${N}d: !!map\n  a: b`, { loads: { name: "a", d: { a: "b" } } }],
  [`${N}d: !!map {a: b}`, { loads: { name: "a", d: { a: "b" } } }],
  [`${N}d: {&y a: b}`, { loads: { name: "a", d: { a: "b" } } }],
  [`${N}d: [&x b: c]`, { loads: { name: "a", d: [{ b: "c" }] } }],
  ["? a\n: &x b: c", { loads: { a: { b: "c" } } }],
  ["a: &x\n  &y b: c", { loads: { a: { b: "c" } } }],
  [`${N}d: &x a:b`, { loads: { name: "a", d: "a:b" } }],
  [`${N}d: &x |\n  a: b`, { loads: { name: "a", d: "a: b\n" } }],
  [`${N}d: &x\n  - a: b`, { loads: { name: "a", d: [{ a: "b" }] } }],
  // js-yaml 4.3 reads `1_000` as text, as Bun does (4.1 read the number 1000).
  [`${N}v: 1_000`, { loads: { name: "a", v: "1_000" } }],
];

test("loadYaml loads what Bun.YAML loads, with the same value, and throws where it throws", () => {
  for (const [block, bun] of BUN_1_4_4) {
    if (bun === "throws") {
      // Guards: a block the harness's parser refuses is never read as loaded.
      assert.throws(() => loadYaml(block, {}), yaml().YAMLException, block);
    } else {
      // Guards: a block the harness's parser loads loads here, to the same value.
      assert.deepEqual(loadYaml(block, {}), bun.loads, block);
    }
  }
});

test("parseYamlBlock refuses the value-position shape with js-yaml 4.1's reason and line", () => {
  // Guards: the refusal reads like js-yaml's own, so a strictError text does not move.
  assert.deepEqual(parseYamlBlock(`${N}description: &x a: b`), {
    kind: "rejected",
    reason: "bad indentation of a mapping entry (line 2 of the frontmatter)",
  });
});
