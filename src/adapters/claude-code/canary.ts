/**
 * Claude Code's canary table (`HookCanaryTable`, `src/core/canary.ts`): which
 * hook events carry a tool call, a prompt or a stop, and a harmless
 * `tool_input` for each built-in tool. A canary event is fed to a hook and
 * never executed, so a write canary only has to look like a write.
 */
import type {
  CanaryContext,
  HookCanaryTable,
} from "../../entries/harness/kit.js";

type Input = Readonly<Record<string, unknown>>;

const TOOL_INPUT: Readonly<Record<string, (ctx: CanaryContext) => Input>> = {
  Bash: () => ({ command: "true", description: "testbud canary" }),
  Read: (c) => ({ file_path: c.startDir }),
  Glob: (c) => ({ pattern: "*", path: c.startDir }),
  Grep: (c) => ({ pattern: "testbud-canary", path: c.startDir }),
  LS: (c) => ({ path: c.startDir }),
  Write: (c) => ({ file_path: c.scratchFile, content: "canary" }),
  Edit: (c) => ({
    file_path: c.scratchFile,
    old_string: "canary",
    new_string: "canary",
  }),
  MultiEdit: (c) => ({
    file_path: c.scratchFile,
    edits: [{ old_string: "canary", new_string: "canary" }],
  }),
  NotebookEdit: (c) => ({ notebook_path: c.scratchFile, new_source: "canary" }),
  WebFetch: () => ({ url: "https://example.com/", prompt: "testbud canary" }),
  WebSearch: () => ({ query: "testbud canary" }),
};

export const claudeCodeCanaryTable: HookCanaryTable = {
  toolEvents: ["PreToolUse", "PermissionRequest"],
  postToolEvents: ["PostToolUse"],
  promptEvents: ["UserPromptSubmit"],
  stopEvents: ["Stop", "SubagentStop"],
  toolInput: (tool, ctx) => TOOL_INPUT[tool]?.(ctx),
};
