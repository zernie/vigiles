/**
 * The hook rows `testbud init` writes into `.claude/settings.json` (#751), as
 * pure data: the protocol spreads them in, and the layout carries them, so the
 * scan recognises a row where the protocol (which merges settings files)
 * cannot be loaded.
 */
import type { InitRowFacts } from "../../core/hook-protocol.js";

export const claudeCodeInitRows: InitRowFacts = {
  // One process per event: the pre-edit gate, the post-edit dispatcher
  // (compile, generate-types, refs, test reminders), and the session-start
  // lint summary.
  initHooks: [
    { event: "PreToolUse", matcher: "Edit|Write", kind: "pre-edit" },
    { event: "PostToolUse", matcher: "Edit|Write", kind: "post-edit" },
    {
      event: "SessionStart",
      matcher: "startup|compact",
      kind: "session-start",
    },
  ],
  // Claude Code sets it for every hook and resolves the project from it; quoted,
  // so a path with a space stays one word.
  projectDirExpr: '"$CLAUDE_PROJECT_DIR"',
};
