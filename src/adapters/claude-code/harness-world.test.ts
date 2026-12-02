/**
 * The Claude Code half of a harness-test world: where user-layer settings
 * land, which enabled plugins would silently not load, and what the stream's
 * init event lets a test tell about hooks and loads.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { join } from "node:path";

import {
  declaredExtensions,
  hookGate,
  loadFacts,
  prepareWorld,
} from "./harness-world.js";

const reader =
  (files: Record<string, string>) =>
  (p: string): string | undefined =>
    files[p];

const init = (extra: Record<string, unknown>): string =>
  JSON.stringify({ type: "system", subtype: "init", ...extra });

test("user-layer settings land in the throwaway HOME, never in the copy", () => {
  // Guards: the project's own settings keep overriding the test's.
  const world = {
    runDir: "/r",
    projectDir: "/r/project",
    homeDir: "/r/home",
    extensions: [],
    settings: { hooks: { cmd: "{cwd}/x" } },
  };
  const p = prepareWorld(world);
  assert.equal(p.kind, "ready");
  if (p.kind !== "ready") return;
  assert.deepEqual(
    p.writes.map((w) => w.path),
    [join("/r/home", ".claude", "settings.json")],
  );
  assert.ok(p.writes[0]?.text.includes("/r/project/x"));
  assert.deepEqual(
    prepareWorld({ ...world, settings: undefined }).kind,
    "ready",
  );
});

test("an enabled plugin no delivered snapshot provides is reported", () => {
  // Guards: a plugin the clean HOME lacks is named, not silently skipped.
  const project = reader({
    ".claude/settings.json": JSON.stringify({
      enabledPlugins: { "a@m": true, "b@m": true, "off@m": false },
    }),
    ".claude/settings.local.json": JSON.stringify({
      enabledPlugins: { "c@m": true },
    }),
  });
  const delivered = [
    reader({ ".claude-plugin/plugin.json": JSON.stringify({ name: "a" }) }),
  ];
  assert.deepEqual(declaredExtensions(project, delivered), ["b@m", "c@m"]);
  assert.deepEqual(declaredExtensions(reader({}), []), []);
});

test("hook events are observable only from an init of a version that streams them", () => {
  // Guards: a run whose hooks never streamed never reads as "none fired".
  assert.equal(hookGate("").observable, false);
  assert.equal(hookGate(init({})).observable, false);
  assert.equal(
    hookGate(init({ claude_code_version: "2.1.88" })).observable,
    false,
  );
  assert.equal(
    hookGate(init({ claude_code_version: "2.1.89" })).observable,
    true,
  );
});

test("each load fact is observable only when init carried its key", () => {
  // Guards: an older init missing one key makes THAT field unknown, not [].
  const facts = loadFacts(
    init({
      plugins: [{ name: "p", path: "/x" }],
      skills: ["s1", "p:s2"],
    }),
  );
  assert.deepEqual(facts.plugins, {
    observable: true,
    items: [{ name: "p", path: "/x" }],
  });
  assert.deepEqual(facts.skills, { observable: true, items: ["s1", "p:s2"] });
  assert.equal(facts.agents.observable, false);
  assert.equal(loadFacts("").plugins.observable, false);
});
