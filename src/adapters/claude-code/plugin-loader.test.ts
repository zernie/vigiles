/**
 * Tests for the plugin/repo harness loader (src/plugin-loader.ts) — loads the
 * real assembled machine (hooks + CLAUDE.md + skills) so a test/eval runs
 * against what ships, not a retyped subset. Model-free.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { join, basename } from "node:path";

import { loadPlugin, resolveHarness } from "./plugin-loader.js";
import { claudeCodeLayout } from "./layout.js";
import { makeTmpDir, cleanupTmpDir } from "../../core/test-utils.js";
import { diskView } from "../../host/disk-view.io.js";
import { mapView } from "../../core/map-view.js";
import type { FileView } from "../../core/file-view.js";

function makePlugin(): string {
  const root = makeTmpDir("plugin");
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(root, ".claude-plugin", "plugin.json"),
    JSON.stringify({
      name: "demo",
      skills: "./skills/",
      hooks: {
        SessionStart: [
          {
            hooks: [
              {
                type: "command",
                command: "bash ${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh",
              },
            ],
          },
        ],
      },
    }),
  );
  writeFileSync(join(root, "CLAUDE.md"), "# demo project\n");
  mkdirSync(join(root, "skills", "foo"), { recursive: true });
  writeFileSync(join(root, "skills", "foo", "SKILL.md"), "# foo skill\n");
  return root;
}

test("loadPlugin resolves CLAUDE_PLUGIN_ROOT to the absolute plugin path", () => {
  const root = makePlugin();
  try {
    const loaded = loadPlugin(diskView(root));
    const json = JSON.stringify(loaded.settings);
    assert.ok(!json.includes("${CLAUDE_PLUGIN_ROOT}"), "token not expanded");
    assert.ok(
      json.includes(`${root}/hooks/session-start.sh`),
      "abs path present",
    );
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin warns about nothing a hook script's body names (#442)", () => {
  // The loader used to read paths out of script bodies and warn about the
  // missing ones. A script names files for many reasons the harness never
  // reads as references — a temp file it writes, a runner's expected output,
  // a command it prints — so no path in a script body is a loader warning.
  const root = makeTmpDir("plugin-script-paths");
  try {
    mkdirSync(join(root, "hooks"), { recursive: true });
    writeFileSync(
      join(root, "hooks", "session-start"),
      'cat "$ROOT/skills/missing/SKILL.md"\n',
    );
    writeFileSync(
      join(root, "hooks", "self-test.sh"),
      'out=hooks/.self-test-out.json\necho "{}" > "$out"\nrm -f "$out"\n',
    );
    writeFileSync(
      join(root, "hooks", "hooks.json"),
      JSON.stringify({
        hooks: {
          SessionStart: [
            {
              hooks: [
                {
                  type: "command",
                  command: "${CLAUDE_PLUGIN_ROOT}/hooks/session-start",
                },
              ],
            },
          ],
        },
      }),
    );
    assert.deepEqual(loadPlugin(diskView(root)).warnings, []);
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin materializes CLAUDE.md and skills into the sandbox", () => {
  const root = makePlugin();
  try {
    const { files } = loadPlugin(diskView(root));
    assert.equal(files["CLAUDE.md"], "# demo project\n");
    assert.equal(
      files[join(".claude", "skills", "foo", "SKILL.md")],
      "# foo skill\n",
    );
  } finally {
    cleanupTmpDir(root);
  }
});

test("resolveHarness layers inline settings/files over the plugin", () => {
  const root = makePlugin();
  try {
    const { settings, files } = resolveHarness(
      {
        plugin: root,
        settings: {
          hooks: {
            SessionStart: [
              { hooks: [{ type: "command", command: "echo extra" }] },
            ],
            Stop: [{ hooks: [{ type: "command", command: "exit 0" }] }],
          },
        },
        files: { "extra.txt": "x" },
      },
      diskView,
    );
    const s = settings as { hooks: Record<string, unknown[]> };
    // plugin SessionStart + inline SessionStart are concatenated
    assert.equal(s.hooks.SessionStart.length, 2);
    // inline-only event is present
    assert.equal(s.hooks.Stop.length, 1);
    // plugin files + inline files both present
    assert.equal(files["CLAUDE.md"], "# demo project\n");
    assert.equal(files["extra.txt"], "x");
  } finally {
    cleanupTmpDir(root);
  }
});

test("resolveHarness with no plugin and no settings yields undefined settings", () => {
  const r = resolveHarness({}, diskView);
  assert.equal(r.settings, undefined);
  assert.deepEqual(r.files, {});
});

test("resolveHarness passes inline settings through when no plugin", () => {
  const inline = { hooks: { Stop: [{ hooks: [] }] } };
  const r = resolveHarness({ settings: inline }, diskView);
  assert.deepEqual(r.settings, inline);
});

test("loadPlugin reads a plain repo's .claude/settings.json (no plugin manifest)", () => {
  const root = makeTmpDir("repo");
  try {
    mkdirSync(join(root, ".claude"), { recursive: true });
    writeFileSync(
      join(root, ".claude", "settings.json"),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [{ type: "command", command: "exit 0" }],
            },
          ],
        },
      }),
    );
    const loaded = loadPlugin(diskView(root));
    const s = loaded.settings as { hooks?: Record<string, unknown[]> };
    assert.equal(s.hooks?.PreToolUse?.length, 1);
  } finally {
    cleanupTmpDir(root);
  }
});

test("the plugin manifest wins when both it and .claude/settings.json exist", () => {
  const root = makeTmpDir("both");
  try {
    mkdirSync(join(root, ".claude-plugin"), { recursive: true });
    mkdirSync(join(root, ".claude"), { recursive: true });
    writeFileSync(
      join(root, ".claude-plugin", "plugin.json"),
      JSON.stringify({
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: "echo manifest" }] }],
        },
      }),
    );
    writeFileSync(
      join(root, ".claude", "settings.json"),
      JSON.stringify({
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: "echo settings" }] }],
        },
      }),
    );
    const loaded = loadPlugin(diskView(root));
    assert.ok(JSON.stringify(loaded.settings).includes("manifest"));
    assert.ok(!JSON.stringify(loaded.settings).includes("settings"));
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin reads the hooks/hooks.json convention (e.g. obra/superpowers)", () => {
  const root = makeTmpDir("conv");
  try {
    mkdirSync(join(root, ".claude-plugin"), { recursive: true });
    mkdirSync(join(root, "hooks"), { recursive: true });
    // plugin.json with NO inline hooks — hooks live in hooks/hooks.json
    writeFileSync(
      join(root, ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: "conv" }),
    );
    writeFileSync(
      join(root, "hooks", "hooks.json"),
      JSON.stringify({
        hooks: {
          SessionStart: [
            {
              hooks: [
                {
                  type: "command",
                  command: "bash ${CLAUDE_PLUGIN_ROOT}/hooks/run.sh",
                },
              ],
            },
          ],
        },
      }),
    );
    const loaded = loadPlugin(diskView(root));
    const s = loaded.settings as { hooks?: Record<string, unknown[]> };
    assert.equal(s.hooks?.SessionStart?.length, 1);
    assert.ok(JSON.stringify(s).includes(`${root}/hooks/run.sh`));
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin follows a `hooks` string path in plugin.json", () => {
  const root = makeTmpDir("hookspath");
  try {
    mkdirSync(join(root, ".claude-plugin"), { recursive: true });
    mkdirSync(join(root, "hooks"), { recursive: true });
    writeFileSync(
      join(root, ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: "p", hooks: "./hooks/custom.json" }),
    );
    writeFileSync(
      join(root, "hooks", "custom.json"),
      JSON.stringify({
        hooks: { Stop: [{ hooks: [{ type: "command", command: "exit 0" }] }] },
      }),
    );
    const loaded = loadPlugin(diskView(root));
    const s = loaded.settings as { hooks?: Record<string, unknown[]> };
    assert.equal(s.hooks?.Stop?.length, 1);
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin on a bare dir (CLAUDE.md only, no hooks) yields empty settings", () => {
  const root = makeTmpDir("bare");
  try {
    writeFileSync(join(root, "CLAUDE.md"), "# bare\n");
    const loaded = loadPlugin(diskView(root));
    assert.deepEqual(loaded.settings, {});
    assert.equal(loaded.files["CLAUDE.md"], "# bare\n");
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin materializes agents/ and commands/ and warns they need a model", () => {
  // The wshobson/agents shape: a plugin built from subagents + slash commands,
  // no hooks. Before this, the loader dropped both and could return an empty
  // machine; now they're materialized and flagged for the eval tier.
  const root = makeTmpDir("agentplugin");
  try {
    mkdirSync(join(root, "agents"), { recursive: true });
    mkdirSync(join(root, "commands"), { recursive: true });
    writeFileSync(join(root, "agents", "reviewer.md"), "# reviewer agent\n");
    writeFileSync(join(root, "commands", "tdd.md"), "# /tdd command\n");
    const loaded = loadPlugin(diskView(root));
    assert.equal(
      loaded.files[join(".claude", "agents", "reviewer.md")],
      "# reviewer agent\n",
    );
    assert.equal(
      loaded.files[join(".claude", "commands", "tdd.md")],
      "# /tdd command\n",
    );
    const w = loaded.warnings.join("\n");
    assert.ok(w.includes("subagent"), "warns about subagents");
    assert.ok(w.includes("slash-command"), "warns about commands");
    // not the empty-machine warning — files were loaded
    assert.ok(!w.includes("nothing was loaded"));
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin warns on an effectively empty plugin (no hooks, no files)", () => {
  const root = makeTmpDir("emptyplugin");
  try {
    mkdirSync(join(root, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(root, ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: "empty" }),
    );
    const loaded = loadPlugin(diskView(root));
    assert.ok(loaded.warnings.some((w) => w.includes("nothing was loaded")));
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin warns when a plugin declares MCP servers", () => {
  const root = makeTmpDir("mcpplugin");
  try {
    writeFileSync(join(root, "CLAUDE.md"), "# x\n");
    writeFileSync(
      join(root, ".mcp.json"),
      JSON.stringify({ mcpServers: { demo: { command: "x" } } }),
    );
    const loaded = loadPlugin(diskView(root));
    assert.ok(loaded.warnings.some((w) => w.includes("MCP")));
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin warns when the manifest declares mcpServers (no .mcp.json)", () => {
  const root = makeTmpDir("mcpmanifest");
  try {
    mkdirSync(join(root, ".claude-plugin"), { recursive: true });
    writeFileSync(join(root, "CLAUDE.md"), "# x\n");
    writeFileSync(
      join(root, ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: "m", mcpServers: { demo: { command: "x" } } }),
    );
    assert.ok(
      loadPlugin(diskView(root)).warnings.some((w) => w.includes("MCP")),
    );
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin tolerates a malformed plugin.json (does not crash)", () => {
  const root = makeTmpDir("badmanifest");
  try {
    mkdirSync(join(root, ".claude-plugin"), { recursive: true });
    writeFileSync(join(root, "CLAUDE.md"), "# x\n");
    writeFileSync(join(root, ".claude-plugin", "plugin.json"), "{ not json");
    const loaded = loadPlugin(diskView(root));
    // malformed manifest → no hooks, no MCP warning; CLAUDE.md still loads.
    assert.deepEqual(loaded.settings, {});
    assert.ok(!loaded.warnings.some((w) => w.includes("MCP")));
    assert.equal(loaded.files["CLAUDE.md"], "# x\n");
  } finally {
    cleanupTmpDir(root);
  }
});

/**
 * 🔴 THE STANDALONE HOOKS FILE HAD NO MALFORMED CASE, and that gap became
 * visible only as a coverage number.
 *
 * `loadPlugin tolerates a malformed plugin.json` above used to reach
 * `safeReadJson`'s catch, because `safeReadManifest` ended in `return
 * safeReadJson(path)` for a JSON layout. The codec refactor (7945515) gave the
 * manifest read and the settings read each their OWN try/catch, so that test now
 * lands in `safeReadManifest` and `safeReadJson` was left with one caller —
 * `readHooksFile` — and no test that made it fail.
 *
 * The missing ASSERTION, not the missing line, is the point: nothing said that a
 * broken `hooks/hooks.json` leaves the rest of the plugin loadable. The two
 * tests below are the two ways that caller is reached — the convention path, and
 * a manifest that names a hooks file that is not there.
 */
test("loadPlugin tolerates a malformed hooks/hooks.json — no hooks, everything else still loads", () => {
  const root = makeTmpDir("badhooksfile");
  try {
    mkdirSync(join(root, ".claude-plugin"), { recursive: true });
    mkdirSync(join(root, "hooks"), { recursive: true });
    mkdirSync(join(root, "skills", "rca"), { recursive: true });
    writeFileSync(
      join(root, ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: "p", version: "0.1.0", description: "x" }),
    );
    writeFileSync(join(root, "CLAUDE.md"), "# x\n");
    writeFileSync(
      join(root, "skills", "rca", "SKILL.md"),
      "---\nname: rca\ndescription: Investigate an incident\n---\n# rca\n",
    );
    writeFileSync(join(root, "hooks", "hooks.json"), "{ not json");

    const loaded = loadPlugin(diskView(root));
    assert.deepEqual(loaded.settings, {});
    assert.equal(loaded.files["CLAUDE.md"], "# x\n");
    assert.ok(loaded.files[".claude/skills/rca/SKILL.md"] !== undefined);
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin tolerates a manifest naming a hooks file that does not exist", () => {
  const root = makeTmpDir("missinghooksfile");
  try {
    mkdirSync(join(root, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(root, ".claude-plugin", "plugin.json"),
      JSON.stringify({
        name: "p",
        version: "0.1.0",
        description: "x",
        hooks: "./hooks/gone.json",
      }),
    );
    writeFileSync(join(root, "CLAUDE.md"), "# x\n");

    const loaded = loadPlugin(diskView(root));
    assert.deepEqual(loaded.settings, {});
    assert.equal(loaded.files["CLAUDE.md"], "# x\n");
  } finally {
    cleanupTmpDir(root);
  }
});

test("a fully-covered plugin (hooks + CLAUDE.md + skills) has no warnings", () => {
  const root = makePlugin();
  try {
    assert.deepEqual(loadPlugin(diskView(root)).warnings, []);
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin loads an end-user repo's .claude/skills (no plugin.json)", () => {
  // The MAJORITY shape: a plain Claude Code user, skills under `.claude/skills/`,
  // not a published plugin. Before this the loader saw an empty machine here.
  const root = makeTmpDir("userrepo");
  try {
    writeFileSync(join(root, "CLAUDE.md"), "# my project\n");
    mkdirSync(join(root, ".claude", "skills", "rca"), { recursive: true });
    writeFileSync(
      join(root, ".claude", "skills", "rca", "SKILL.md"),
      "---\nname: rca\ndescription: Investigate an incident\n---\n# rca\n",
    );
    const loaded = loadPlugin(diskView(root));
    // materialized under the SAME canonical key as a repo-root skill would be
    const key = join(".claude", "skills", "rca", "SKILL.md");
    assert.ok(loaded.files[key], "the .claude/skills skill is loaded");
    // real on-disk source recorded (the file lives UNDER .claude/, not repo root)
    assert.equal(
      loaded.sources[key],
      join(root, ".claude", "skills", "rca", "SKILL.md"),
    );
    // not an empty machine
    assert.ok(!loaded.warnings.some((w) => w.includes("nothing was loaded")));
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin reads BOTH a repo-root skills/ and .claude/skills when both exist", () => {
  // Claude Code loads both — the plugin copy as `/<plugin>:<name>`, the project
  // copy as `/<name>` (docs: "loads alongside"). The loader used to read one and
  // materialize it under the OTHER's canonical key, so a real file was never
  // opened and its name carried someone else's bytes.
  const root = makeTmpDir("bothshapes");
  try {
    mkdirSync(join(root, "skills", "lib-skill"), { recursive: true });
    writeFileSync(join(root, "skills", "lib-skill", "SKILL.md"), "# lib\n");
    mkdirSync(join(root, ".claude", "skills", "user-skill"), {
      recursive: true,
    });
    writeFileSync(
      join(root, ".claude", "skills", "user-skill", "SKILL.md"),
      "# user\n",
    );
    const { files, sources } = loadPlugin(diskView(root));
    assert.equal(
      files["skills/lib-skill/SKILL.md"],
      "# lib\n",
      "the plugin-scope skill is loaded, keyed where it really lives",
    );
    assert.equal(
      files[join(".claude", "skills", "user-skill", "SKILL.md")],
      "# user\n",
      "the project-scope skill is loaded too — no longer shadowed",
    );
    assert.equal(
      sources["skills/lib-skill/SKILL.md"],
      join(root, "skills", "lib-skill", "SKILL.md"),
    );
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin: a name in BOTH scopes yields two surfaces, neither overwritten", () => {
  // The measured case (nyldn/claude-octopus, 2026-08-18): 50 skill names live in
  // both `skills/` and `.claude/skills/`, and all 50 pairs DIFFER. Under the old
  // one-or-the-other rule the audit named all fifty and had opened none of them.
  const root = makeTmpDir("dupname");
  try {
    mkdirSync(join(root, "skills", "dup"), { recursive: true });
    writeFileSync(join(root, "skills", "dup", "SKILL.md"), "# plugin copy\n");
    mkdirSync(join(root, ".claude", "skills", "dup"), { recursive: true });
    writeFileSync(
      join(root, ".claude", "skills", "dup", "SKILL.md"),
      "# project copy\n",
    );
    const { files, sources, warnings } = loadPlugin(diskView(root));
    assert.equal(files["skills/dup/SKILL.md"], "# plugin copy\n");
    assert.equal(
      files[join(".claude", "skills", "dup", "SKILL.md")],
      "# project copy\n",
    );
    // Every key names the file it was actually read from — the property whose
    // absence was the whole defect.
    for (const [key, onDisk] of Object.entries(sources)) {
      assert.equal(
        readFileSync(onDisk, "utf-8"),
        files[key],
        `sources[${key}] must be the file the content came from`,
      );
    }
    assert.ok(
      warnings.some((w) => w.includes("TWO discovery levels")),
      "a two-scope repo is called out, not silently merged",
    );
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin THROWS on a layout whose scopes would collide, rather than dropping one", () => {
  // The call-site half of `assertDistinctScopeKeys`: the unit test proves the
  // function fires, this proves the loader actually calls it. A layout with an
  // empty `materializeRoot` makes the project and plugin scopes mint the same
  // prefix — the exact silent overwrite this whole change removed. No shipped
  // layout can reach it, so without this the call could be deleted unnoticed.
  const root = makeTmpDir("collide-layout");
  try {
    mkdirSync(join(root, "skills", "a"), { recursive: true });
    writeFileSync(join(root, "skills", "a", "SKILL.md"), "# a\n");
    mkdirSync(join(root, ".claude", "skills", "b"), { recursive: true });
    writeFileSync(join(root, ".claude", "skills", "b", "SKILL.md"), "# b\n");
    assert.throws(
      // Was `{ ...claudeCodeLayout, materializeRoot: "" }` — a layout whose
      // materialize root disagreed with its `userSurfaceRoot`. That state has
      // no field to live in any more; `userSurfaceRoot: ""` is the remaining
      // way to make both scopes mint the same prefix (present, so the project
      // scope exists; empty, so it does not relocate).
      () =>
        loadPlugin(diskView(root), {
          ...claudeCodeLayout,
          userSurfaceRoot: "",
        }),
      /silently shadow/,
    );
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin loads a single skill directory (SKILL.md at the target root)", () => {
  // Pointing `audit`/`test` at ONE skill dir — the natural thing to do — used to
  // yield "no loadable surface". Now it materializes as a skill named by the dir.
  const root = makeTmpDir("one-skill");
  try {
    writeFileSync(
      join(root, "SKILL.md"),
      "---\nname: solo\ndescription: A solo skill\n---\n# solo\n",
    );
    const loaded = loadPlugin(diskView(root));
    const key = join(".claude", "skills", basename(root), "SKILL.md");
    assert.ok(
      loaded.files[key],
      "the sole SKILL.md is materialized as a skill",
    );
    assert.equal(loaded.sources[key], join(root, "SKILL.md"));
    assert.ok(!loaded.warnings.some((w) => w.includes("nothing was loaded")));
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin reads the in-repo vigiles plugin (dogfood)", () => {
  // The repo's own .claude-plugin/plugin.json — proves the loader parses the
  // real shipped manifest, not just a fixture.
  const loaded = loadPlugin(diskView(process.cwd()));
  const s = loaded.settings as { hooks?: Record<string, unknown[]> };
  assert.ok(s.hooks, "vigiles plugin has hooks");
  assert.ok(
    !JSON.stringify(s).includes("${CLAUDE_PLUGIN_ROOT}"),
    "token expanded",
  );
  assert.ok(typeof loaded.files["CLAUDE.md"] === "string", "CLAUDE.md loaded");
});

test("loadPlugin materializes a single skill dir's WHOLE subtree (bundled resources)", () => {
  // Pointing at one skill dir must ship its bundled resources too, not just
  // SKILL.md — else a single-skill harness test/eval runs against a harness
  // missing the skill's own scripts/references.
  const root = makeTmpDir("solo-skill");
  try {
    writeFileSync(
      join(root, "SKILL.md"),
      "---\nname: solo\ndescription: a solo skill\n---\nRun scripts/run.sh\n",
    );
    mkdirSync(join(root, "scripts"), { recursive: true });
    writeFileSync(join(root, "scripts", "run.sh"), "#!/usr/bin/env bash\n");
    const { files, sources } = loadPlugin(diskView(root));
    const name = basename(root);
    const skillKey = join(".claude", "skills", name, "SKILL.md");
    const resKey = join(".claude", "skills", name, "scripts", "run.sh");
    assert.ok(files[skillKey], "SKILL.md materialized");
    assert.ok(files[resKey], "bundled script materialized (not just SKILL.md)");
    assert.equal(sources[resKey], join(root, "scripts", "run.sh"));
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin falls back to .claude/skills when the root skills/ is EMPTY", () => {
  // An empty (or unrelated) root `skills/` must NOT shadow real `.claude/skills`
  // — else a plain user repo is reported empty (the F/0 this change fixes).
  const root = makeTmpDir("empty-root-skills");
  try {
    mkdirSync(join(root, "skills"), { recursive: true }); // present but EMPTY
    mkdirSync(join(root, ".claude", "skills", "rca"), { recursive: true });
    writeFileSync(
      join(root, ".claude", "skills", "rca", "SKILL.md"),
      "---\nname: rca\ndescription: a real user skill\n---\nbody\n",
    );
    const { files } = loadPlugin(diskView(root));
    assert.ok(
      files[join(".claude", "skills", "rca", "SKILL.md")],
      "the real .claude/skills skill is read despite an empty root skills/",
    );
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin materializes a plugin's project-local .claude/agents too", () => {
  // A repo with a shipped root `skills/` AND a local `.claude/agents` runs BOTH
  // in a real session: the subagent under `.claude/agents` is dispatchable by
  // name. Dropping it audited a machine the author never runs.
  const root = makeTmpDir("plugin-devagents");
  try {
    mkdirSync(join(root, "skills", "foo"), { recursive: true });
    writeFileSync(
      join(root, "skills", "foo", "SKILL.md"),
      "---\nname: foo\ndescription: a shipped skill\n---\nbody\n",
    );
    mkdirSync(join(root, ".claude", "agents"), { recursive: true });
    writeFileSync(
      join(root, ".claude", "agents", "dev.md"),
      "---\nname: dev\ndescription: a local dev agent\n---\nbody\n",
    );
    const { files } = loadPlugin(diskView(root));
    assert.ok(
      files["skills/foo/SKILL.md"],
      "the shipped root skill is loaded, keyed where it lives",
    );
    assert.ok(
      files[join(".claude", "agents", "dev.md")],
      "the project-local .claude/agents subagent is materialized too",
    );
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin reads .claude/skills for a manifest-backed (hook-only) plugin", () => {
  // A hook-only plugin has a manifest + hooks but no root surface dirs. Its
  // project-local `.claude/skills` is still a real project skill that loads in a
  // session, so it is read — and since the root scope contributes no surface
  // files, nothing competes for the canonical key.
  const root = makeTmpDir("hookonly-plugin");
  try {
    mkdirSync(join(root, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(root, ".claude-plugin", "plugin.json"),
      JSON.stringify({
        name: "hookonly",
        hooks: { Stop: [{ hooks: [{ type: "command", command: "exit 0" }] }] },
      }),
    );
    mkdirSync(join(root, ".claude", "skills", "dev"), { recursive: true });
    writeFileSync(
      join(root, ".claude", "skills", "dev", "SKILL.md"),
      "---\nname: dev\ndescription: a local dev skill\n---\nbody\n",
    );
    const { files } = loadPlugin(diskView(root));
    assert.ok(
      files[join(".claude", "skills", "dev", "SKILL.md")],
      "a manifest-backed plugin's project-local .claude/skills IS materialized",
    );
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin reads .claude/skills for a hooks/hooks.json convention plugin", () => {
  // A hook-only plugin via the `hooks/hooks.json` convention (no manifest, no root
  // surfaces) is still a plugin — and its project-local `.claude/skills` is still
  // a project skill the session loads.
  const root = makeTmpDir("hooksconv-plugin");
  try {
    mkdirSync(join(root, "hooks"), { recursive: true });
    writeFileSync(
      join(root, "hooks", "hooks.json"),
      JSON.stringify({
        hooks: { Stop: [{ hooks: [{ type: "command", command: "exit 0" }] }] },
      }),
    );
    mkdirSync(join(root, ".claude", "skills", "dev"), { recursive: true });
    writeFileSync(
      join(root, ".claude", "skills", "dev", "SKILL.md"),
      "---\nname: dev\ndescription: a local dev skill\n---\nbody\n",
    );
    const { files } = loadPlugin(diskView(root));
    assert.ok(
      files[join(".claude", "skills", "dev", "SKILL.md")],
      "a hooks-convention plugin's project-local .claude/skills IS materialized",
    );
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin ignores a stray non-loadable file in root skills/ (falls back to .claude/skills)", () => {
  // A plain user repo may have a `skills/README.md` (or `.gitkeep`) but no real
  // root skill; that stray file must NOT mark the root populated and shadow the
  // real `.claude/skills` — only a `<name>/SKILL.md` counts as loadable.
  const root = makeTmpDir("stray-root-skills");
  try {
    mkdirSync(join(root, "skills"), { recursive: true });
    writeFileSync(join(root, "skills", "README.md"), "# not a skill\n");
    mkdirSync(join(root, ".claude", "skills", "rca"), { recursive: true });
    writeFileSync(
      join(root, ".claude", "skills", "rca", "SKILL.md"),
      "---\nname: rca\ndescription: a real user skill\n---\nbody\n",
    );
    const { files } = loadPlugin(diskView(root));
    assert.ok(
      files[join(".claude", "skills", "rca", "SKILL.md")],
      "a stray skills/README.md must not shadow the real .claude/skills",
    );
  } finally {
    cleanupTmpDir(root);
  }
});

/** A map view whose `read` answers `unreadable` for every path ending in `suffix`. */
function unreadableAt(suffix: string, files: Record<string, string>): FileView {
  const map = mapView(files, "/repo");
  return {
    ...map,
    read: (path) =>
      path.endsWith(suffix)
        ? { kind: "unreadable", code: "EACCES" }
        : map.read(path),
  };
}

/**
 * A file the walk already classified but that then cannot be read is NOT
 * LOADED, with the view's own reason, and the rest of the plugin still loads
 * (#737). It used to throw, which stopped the whole scan over one file.
 */
test("loadPlugin: a classified file that cannot be read is not loaded, naming it and why", () => {
  const view = unreadableAt("CLAUDE.md", {
    "CLAUDE.md": "# rules",
    ".claude/skills/foo/SKILL.md": "---\nname: foo\ndescription: d\n---\n",
  });
  const loaded = loadPlugin(view);
  // Guards: an unreadable instruction file is a not-loaded entry, never a throw
  // and never a silent "" in files.
  assert.deepEqual(loaded.notLoaded, [
    { path: "/repo/CLAUDE.md", reason: { kind: "unreadable", code: "EACCES" } },
  ]);
  assert.equal(loaded.files["CLAUDE.md"], undefined);
  // Guards: one unreadable file does not take the rest of the plugin with it.
  assert.ok(loaded.files[".claude/skills/foo/SKILL.md"]);
});

test("loadPlugin: an unreadable skill file is not loaded, and its siblings are", () => {
  const view = unreadableAt("bad/SKILL.md", {
    ".claude/skills/bad/SKILL.md": "---\nname: bad\ndescription: d\n---\n",
    ".claude/skills/good/SKILL.md": "---\nname: good\ndescription: d\n---\n",
  });
  const loaded = loadPlugin(view);
  // Guards: the failure inside the recursive walk is recorded by its path.
  assert.deepEqual(loaded.notLoaded, [
    {
      path: "/repo/.claude/skills/bad/SKILL.md",
      reason: { kind: "unreadable", code: "EACCES" },
    },
  ]);
  assert.ok(loaded.files[".claude/skills/good/SKILL.md"]);
});

test("loadPlugin: a DIRECTORY named CLAUDE.md is not loaded, as not a file", () => {
  // `exists` answers true for a directory, so the instruction-file read is
  // reached and the disk answers EISDIR: a real disk, not a stubbed view.
  const root = makeTmpDir("dir-named-claude-md");
  try {
    mkdirSync(join(root, "CLAUDE.md"));
    const loaded = loadPlugin(diskView(root));
    // Guards: the not-a-file outcome is carried, not thrown.
    assert.deepEqual(loaded.notLoaded, [
      { path: join(root, "CLAUDE.md"), reason: { kind: "not-a-file" } },
    ]);
  } finally {
    cleanupTmpDir(root);
  }
});

test("loadPlugin: a skills directory that cannot be listed is not loaded, and the rest is", () => {
  const map = mapView(
    {
      "CLAUDE.md": "# rules",
      ".claude/skills/foo/SKILL.md": "---\nname: foo\ndescription: d\n---\n",
    },
    "/repo",
  );
  const view: FileView = {
    ...map,
    list: (dir) =>
      dir === "/repo/.claude/skills"
        ? { kind: "unreadable", code: "EACCES" }
        : map.list(dir),
  };
  const loaded = loadPlugin(view);
  // Guards: a listing failure is a not-loaded DIRECTORY, not a throw.
  assert.deepEqual(loaded.notLoaded, [
    {
      path: "/repo/.claude/skills",
      reason: { kind: "unreadable", code: "EACCES" },
    },
  ]);
  assert.equal(loaded.files["CLAUDE.md"], "# rules");
});

/**
 * The test tiers stay as loud as the throw was: a run on a machine missing a
 * file it ships would pass or fail for a reason nobody can see.
 */
test("resolveHarness: refuses a plugin with a file it could not read, naming it", () => {
  const view = unreadableAt("CLAUDE.md", { "CLAUDE.md": "# rules" });
  // Guards: the refusal names the path and the reason.
  assert.throws(
    () => resolveHarness({ plugin: "/repo" }, () => view),
    /cannot run the harness: \/repo\/CLAUDE\.md: not loaded, unreadable \(EACCES\)/,
  );
});
