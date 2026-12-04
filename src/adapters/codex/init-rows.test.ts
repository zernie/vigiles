/**
 * The hook row `vigiles init` writes for Codex must fire on Codex's own edit tool.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { codexInitRows } from "./init-rows.js";

test("init's Codex post-edit row fires on apply_patch, Codex's edit tool, and not on a Claude Code tool name", () => {
  const row = (codexInitRows.initHooks ?? []).find(
    (r) => r.kind === "post-edit",
  );
  assert.ok(row?.matcher !== undefined, "no post-edit row with a matcher");
  // Guards: Codex matches the matcher as a regex on the tool name; a row keyed
  // to `Edit` installs a hook that never fires, since Codex edits only
  // through apply_patch.
  const matches = new RegExp(row.matcher);
  assert.ok(matches.test("apply_patch"));
  assert.ok(!matches.test("Edit"));
});
