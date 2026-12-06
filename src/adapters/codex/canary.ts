/**
 * Codex's canary table (`HookCanaryTable`, `src/core/canary.ts`). Codex's hooks
 * see its shell tool; both spellings it is known by map to a harmless `true`.
 * Every other tool gets the weak canary (`{}`).
 */
import type { HookCanaryTable } from "../../entries/harness/kit.js";

const SHELL_INPUT = { command: "true" } as const;

export const codexCanaryTable: HookCanaryTable = {
  toolEvents: ["PreToolUse"],
  postToolEvents: ["PostToolUse"],
  promptEvents: ["UserPromptSubmit"],
  stopEvents: ["Stop"],
  toolInput: (tool) =>
    tool === "Bash" || tool === "shell" ? SHELL_INPUT : undefined,
};
