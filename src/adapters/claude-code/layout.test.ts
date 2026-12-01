/**
 * Layout-port test suite (vitest): claudeCodeLayout is the loadPlugin default; an alternate Codex-shaped PluginLayout (AGENTS.md, prompts/ surface, .codex/ settings, ${CODEX_PLUGIN_ROOT}) loads through the SAME loadPlugin — and the default CC layout sees none of it (the swap seam a second harness plugs into)
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { loadPlugin } from "./plugin-loader.js";
import { claudeCodeLayout } from "./layout.js";
import type { PluginLayout } from "../../core/layout.js";
import { tomlSettingsCodec } from "../../core/settings-codec.js";
import { EMPTY_CHAIN } from "../../core/instruction-chain.js";
import { makeTmpDir, cleanupTmpDir } from "../../core/test-utils.js";
import { diskView } from "../../host/disk-view.io.js";

// A hypothetical second harness's layout — different manifest, instruction file,
// surface dir, materialize root and plugin-root token. The point: the SAME
// loadPlugin reads it, so a Codex adapter is a PluginLayout value, not a fork.
const codexLayout: PluginLayout = {
  name: "codex-ish",
  manifestPath: ".codex/config.json",
  hooksConventionPath: "hooks/codex-hooks.json",
  settingsPath: ".codex/config.toml",
  settings: tomlSettingsCodec,
  instructionFile: "AGENTS.md",
  // 🔴 THIS FIXTURE USED TO NAME FOUR SURFACE DIRS IN THREE FIELDS AND
  // DISAGREE WITH ITSELF: `surfaceDirs: ["prompts"]` beside `skillDir:
  // "skills"`, i.e. a skill dir no reader ranged over — the same shape that
  // shipped live in `opencodeLayout`. One record, one place.
  surfaces: { skill: "skills", command: "prompts" },
  // No `agent` key: this shape has no subagent surface (it was `agentDir: ""`).
  userSurfaceRoot: ".codex",
  pluginRootToken: "${CODEX_PLUGIN_ROOT}",
  mcpConfigFile: ".codex-mcp.json",
  mcpManifestKey: "mcp",
  hookScriptsDir: "hooks",
  // This fixture exists to exercise the LOADER, which never asks for the
  // instruction chain, so the empty answer is the honest one rather than a
  // stub: it says "this shape loads nothing unasked", and the loader tests
  // below neither read it nor depend on it.
  instructionChain: () => EMPTY_CHAIN,
};

test("claudeCodeLayout is the default loadPlugin uses", () => {
  assert.equal(claudeCodeLayout.instructionFile, "CLAUDE.md");
  assert.equal(claudeCodeLayout.pluginRootToken, "${CLAUDE_PLUGIN_ROOT}");
});

test("loadPlugin reads an alternate (Codex-shaped) layout through the same loader", () => {
  const dir = makeTmpDir("layout");
  try {
    // A Codex-shaped plugin: AGENTS.md, a prompts/ surface, and hooks in a
    // **TOML** config (the settings-format axis) referencing the Codex token.
    writeFileSync(join(dir, "AGENTS.md"), "# Agent rules\n");
    mkdirSync(join(dir, "prompts"));
    writeFileSync(join(dir, "prompts", "review.md"), "Review carefully.\n");
    mkdirSync(join(dir, ".codex"));
    writeFileSync(
      join(dir, ".codex", "config.toml"),
      '[[hooks.PreToolUse]]\ncommand = "${CODEX_PLUGIN_ROOT}/hooks/gate.sh"\n',
    );

    const loaded = loadPlugin(diskView(dir), codexLayout);

    // instruction file picked up under its own name
    assert.ok(loaded.files["AGENTS.md"]);
    // surface materialized under the Codex materialize root
    assert.ok(loaded.files[join(".codex", "prompts", "review.md")]);
    // plugin-root token expanded to the absolute root
    const hooks = JSON.stringify(loaded.settings.hooks);
    assert.ok(hooks.includes(dir), "expected ${CODEX_PLUGIN_ROOT} expanded");
    assert.ok(!hooks.includes("CODEX_PLUGIN_ROOT"), "token should be gone");

    // The DEFAULT (Claude Code) layout sees none of it — AGENTS.md is not CC's
    // instruction file, .codex/config.toml is not CC's settings path.
    const asCc = loadPlugin(diskView(dir));
    assert.equal(asCc.files["CLAUDE.md"], undefined);
    assert.equal(asCc.settings.hooks, undefined);
  } finally {
    cleanupTmpDir(dir);
  }
});

test("malformed TOML settings yields no hooks (no crash)", () => {
  const dir = makeTmpDir("layout-toml-bad");
  try {
    mkdirSync(join(dir, ".codex"));
    writeFileSync(
      join(dir, ".codex", "config.toml"),
      "this is = not valid = toml",
    );
    const loaded = loadPlugin(diskView(dir), codexLayout);
    assert.equal(loaded.settings.hooks, undefined);
  } finally {
    cleanupTmpDir(dir);
  }
});
