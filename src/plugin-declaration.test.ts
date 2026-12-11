/**
 * Tests for removing the plugin DECLARATION older `init` runs wrote into
 * `.claude/settings.json` (`src/plugin-declaration.ts`). The property under
 * test is "exactly ours, and nothing else": the file is the user's hooks,
 * permissions and other plugins, and a fork-pointed marketplace entry is theirs.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import {
  removeTestbudDeclaration,
  TESTBUD_MARKETPLACE_ENTRY,
  TESTBUD_PLUGIN_ID,
} from "./plugin-declaration.js";

/** What `init` wrote, merged into `settings`. */
function declared(
  settings: Record<string, unknown>,
  enabled = true,
): Record<string, unknown> {
  const mk = (settings.extraKnownMarketplaces ?? {}) as Record<string, unknown>;
  const en = (settings.enabledPlugins ?? {}) as Record<string, unknown>;
  return {
    ...settings,
    extraKnownMarketplaces: { ...mk, testbud: TESTBUD_MARKETPLACE_ENTRY },
    enabledPlugins: { ...en, [TESTBUD_PLUGIN_ID]: enabled },
  };
}

/** A settings.json shaped like a real one: hooks, permissions, another plugin. */
function realisticSettings(): Record<string, unknown> {
  return {
    $schema: "https://json.schemastore.org/claude-code-settings.json",
    permissions: { allow: ["Bash(npm run test:*)"], deny: ["Read(./.env)"] },
    extraKnownMarketplaces: {
      mattpocock: { source: { source: "github", repo: "mattpocock/skills" } },
    },
    enabledPlugins: { "mattpocock-skills@mattpocock": true },
    hooks: {
      PreToolUse: [
        {
          matcher: "Edit|Write",
          hooks: [{ type: "command", command: "bash .claude/hooks/guard.sh" }],
        },
      ],
    },
  };
}

test("removal takes out exactly the two keys and leaves the siblings", () => {
  const withOurs = declared(realisticSettings());
  const r = removeTestbudDeclaration(withOurs);
  assert.equal(r.changed, true);

  const mk = r.settings.extraKnownMarketplaces as Record<string, unknown>;
  assert.equal(mk.testbud, undefined, "ours is gone");
  assert.deepEqual(
    mk.mattpocock,
    { source: { source: "github", repo: "mattpocock/skills" } },
    "theirs is not",
  );
  const en = r.settings.enabledPlugins as Record<string, unknown>;
  assert.equal(en[TESTBUD_PLUGIN_ID], undefined);
  assert.equal(en["mattpocock-skills@mattpocock"], true);

  // And nothing else was touched.
  assert.deepEqual(r.settings.hooks, realisticSettings().hooks);
  assert.deepEqual(r.settings.permissions, realisticSettings().permissions);
});

test("declared → removed round-trips a file that started with neither key", () => {
  const original = { permissions: { allow: ["Bash(ls)"] } };
  const there = declared(original);
  const back = removeTestbudDeclaration(there);
  assert.deepEqual(back.settings, original, "no litter left behind");
});

test("removing drops an emptied parent, but keeps one that still has entries", () => {
  const onlyOurs = declared({});
  const cleaned = removeTestbudDeclaration(onlyOurs).settings;
  assert.equal(cleaned.extraKnownMarketplaces, undefined);
  assert.equal(cleaned.enabledPlugins, undefined);

  const shared = declared(realisticSettings());
  const stillShared = removeTestbudDeclaration(shared).settings;
  assert.ok(
    stillShared.extraKnownMarketplaces,
    "theirs keeps the parent alive",
  );
  assert.ok(stillShared.enabledPlugins);
});

test("removing from a file that never had it is a no-op", () => {
  const r = removeTestbudDeclaration(realisticSettings());
  assert.equal(r.changed, false);
  assert.deepEqual(r.settings, realisticSettings());
});

test("a marketplace entry pointed elsewhere is the user's: nothing is removed", () => {
  const forked = {
    extraKnownMarketplaces: {
      testbud: { source: { source: "github", repo: "myorg/testbud-fork" } },
    },
    enabledPlugins: { [TESTBUD_PLUGIN_ID]: true },
  };
  const r = removeTestbudDeclaration(forked);
  // Guards: removal is by exact value — a fork or a pinned ref stays declared.
  assert.equal(r.changed, false);
  assert.deepEqual(r.settings, forked);
});

test("a disabled flag beside our entry goes with it", () => {
  const r = removeTestbudDeclaration(declared({}, false));
  // Guards: `false` was written against our entry, so it is ours to remove too.
  assert.deepEqual(r.settings, {});
});
