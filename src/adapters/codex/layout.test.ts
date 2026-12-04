/**
 * Facts of the Codex plugin layout that no other test reads back.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { executableSourceDirs } from "../../core/layout.js";
import { codexLayout } from "./layout.js";

test("Codex keeps hook scripts in hooks/, so a script misplaced inside .codex/ is found", () => {
  // Guards: the misplacement check walks executableSourceDirs; without the
  // hooks dir a hook script under the manifest dir goes unreported on Codex.
  assert.ok(executableSourceDirs(codexLayout).includes("hooks"));
});
