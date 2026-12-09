/**
 * Codex dialect facts that decide a verdict and are read back by no other test.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { codexDialect } from "./dialect.js";
import { loadFrontmatter } from "../../core/frontmatter-read.js";

test("web_search counts as side-effecting on Codex: it reaches the network", () => {
  // Guards: the purity floor and the effect surface read sideEffectingTools;
  // without web_search a skill that searches the web would pass as pure.
  assert.ok((codexDialect.sideEffectingTools ?? []).includes("web_search"));
});

test("Codex loads at most 32 KiB of instructions and truncates the rest", () => {
  const budget = codexDialect.instructionBudget;
  assert.ok(budget !== undefined, "Codex declares no instruction budget");
  // Guards: Codex's project_doc_max_bytes default is 32 * 1024 bytes, and past
  // it the file is cut silently (openai/codex#7138), so over budget is rules
  // that do not exist for the model, not a cost warning.
  assert.equal(budget.unit, "bytes");
  assert.equal(budget.limit, 32 * 1024);
  assert.equal(budget.onExceed, "truncates");
});

test("Codex reads frontmatter strictly: no leniency is proven for it (#1108)", () => {
  // Guards: Claude Code reads a block whose plain value holds `: `; nothing
  // shows Codex does, so the same block reads as dropped here, never as read.
  assert.deepEqual(codexDialect.experimental_frontmatterLoad, {
    kind: "strict",
  });
  assert.equal(
    loadFrontmatter(
      "---\nname: a\ndescription: Use when: the user asks\n---\nbody\n",
      codexDialect,
    ).kind,
    "dropped",
  );
});
