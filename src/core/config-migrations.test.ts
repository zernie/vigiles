/**
 * `withoutRetiredRules`: a config naming a rule that no longer exists loads
 * without it and yields one warning per retired rule, never a schema error.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { RETIRED_RULES, withoutRetiredRules } from "./config-migrations.js";

const RETIRED = RETIRED_RULES[0]?.rule ?? "";

test("a retired rule is dropped from rules and every override, with one warning", () => {
  const { raw, warnings } = withoutRetiredRules({
    rules: { [RETIRED]: "error", coverage: "warn" },
    overrides: [
      { files: ["a/**"], rules: { [RETIRED]: false } },
      { files: ["b/**"] },
    ],
  });
  // Guards: the key is gone everywhere, and every other key is kept.
  assert.deepEqual(raw, {
    rules: { coverage: "warn" },
    overrides: [{ files: ["a/**"], rules: {} }, { files: ["b/**"] }],
  });
  // Guards: named twice, warned once.
  assert.equal(warnings.length, 1);
});

test("a config without a retired rule passes through unchanged and silent", () => {
  const config = { rules: { coverage: "warn" } };
  const { raw, warnings } = withoutRetiredRules(config);
  // Guards: nothing to migrate means the same object and no warning.
  assert.equal(raw, config);
  assert.deepEqual(warnings, []);
});

test("a non-object config is left for the schema to reject", () => {
  // Guards: the migration never hides a malformed config.
  assert.deepEqual(withoutRetiredRules(null), { raw: null, warnings: [] });
});
