/**
 * codexDialect — EXPERIMENTAL, internal-only. A prototype `HarnessDialect` for
 * OpenAI Codex, built from the mid-2026 research (research/harness-landscape.md)
 * to validate that the format axis actually generalizes beyond Claude Code. NOT
 * exported from `vigiles/*` and NOT registered in the adapter registry — it
 * exists to be run through the conformance kit + real Codex-shaped fixtures.
 */
import type { HarnessDialect } from "../../core/dialect.js";
import { codexSkillListing } from "./skill-listing.js";

export const codexDialect: HarnessDialect = {
  name: "codex",
  // Codex model-facing tools (shell/exec, file edits, plan, web), + MCP tools.
  builtinAgentTools: ["shell", "apply_patch", "update_plan", "web_search"],
  // All four act: `shell` runs any command, `apply_patch` writes files,
  // `web_search` reaches the network, `update_plan` writes session state (as
  // Claude Code's `TodoWrite` does). Without this list every one of them read
  // as read-only, so a `pure` Codex unit could hold a shell.
  sideEffectingTools: ["shell", "apply_patch", "update_plan", "web_search"],
  // `shell` is the one whose effect its name cannot bound.
  unboundedTools: ["shell"],
  // No documented "never available to a subagent" set yet — left empty.
  neverAvailableTools: [],
  mcpToolPattern: /^mcp__[a-z0-9_-]+__[a-z0-9_-]+$/i,
  // Codex hooks (near-1:1 with Claude Code) + its extras.
  hookEvents: [
    "SessionStart",
    "SubagentStart",
    "SubagentStop",
    "PreToolUse",
    "PostToolUse",
    "PermissionRequest",
    "PreCompact",
    "PostCompact",
    "UserPromptSubmit",
    "Stop",
  ],
  // 🔴 TRUNCATES, SILENTLY — the asymmetry that makes `onExceed` worth carrying.
  // Codex's own source: "Maximum number of bytes of the documentation that will
  // be embedded. Larger files are *silently truncated*" (openai/codex#7138,
  // CLOSED AS NOT PLANNED — standing behaviour, not a bug in flight). Default
  // `project_doc_max_bytes` is 32 * 1024. Over budget on Claude Code costs
  // money; over budget here means some of your rules DO NOT EXIST for the model
  // and nothing in the session says which.
  //
  // BYTES, not chars: the two diverge on any non-ASCII instruction file, and
  // this is the unit Codex actually counts.
  instructionBudget: {
    unit: "bytes",
    limit: 32768,
    onExceed: "truncates",
    capturedFrom:
      "codex config project_doc_max_bytes default 32 * 1024; truncation quoted in openai/codex#7138",
  },
  // 🔴 `alwaysLoaded: ["AGENTS.md", "**/AGENTS.md"]` USED TO STAND HERE, and it
  // was wrong twice over: the core expanded that second glob by walking the
  // whole repository (an adapter choosing what the domain reads), and the set it
  // produced is not what a root session loads — Codex takes AT MOST ONE FILE PER
  // DIRECTORY along root→cwd, so at the root it is one file. A monorepo with
  // twelve package-level AGENTS.md files was told it was 12x over a budget no
  // session approaches. Which files load is now `codexLayout.instructionChain`.
  // The session-start skill listing — part of the always-loaded context, counted in
  // the same bytes as the instructions; see ./skill-listing.ts.
  skillListing: codexSkillListing,
  instructionTargets: ["AGENTS.md"],
  pluginRootToken: "${PLUGIN_ROOT}",
  // Codex SKILL.md frontmatter is name + description ONLY — the richer keys
  // (disable-model-invocation, argument-hint, disallowed-tools, …) are not part
  // of its format, so the compiler omits them instead of writing inert noise.
  skillFrontmatterKeys: ["name", "description"],
  // No leniency is proven for Codex, so a SKILL.md block a strict YAML parser
  // rejects is read as dropped: the answer that never claims a field is read
  // when it may not be.
  experimental_frontmatterLoad: { kind: "strict" },
  // What each event's matcher selects (#1124). Codex compiles every matcher as
  // a regex. `SessionStart` matches the start source, the compaction events
  // the trigger. Codex has no `Setup` event. Left out, so not judged: the
  // subagent events (an agent type) and the events that ignore the matcher.
  // `SessionEnd` (only `other`) is left out too: it is not in `hookEvents`.
  // developers.openai.com/codex/hooks § Matcher patterns, read 2026-12-09.
  experimental_hookMatcherSubjects: {
    events: {
      PreToolUse: { kind: "tool-name" },
      PermissionRequest: { kind: "tool-name" },
      PostToolUse: { kind: "tool-name" },
      SessionStart: {
        kind: "source",
        values: ["startup", "resume", "clear", "compact", "fork"],
      },
      PreCompact: { kind: "source", values: ["manual", "auto"] },
      PostCompact: { kind: "source", values: ["manual", "auto"] },
    },
    capturedFrom:
      "developers.openai.com/codex/hooks § Matcher patterns, read 2026-12-09",
  },
};
