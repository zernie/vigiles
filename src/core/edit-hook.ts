/**
 * The decisions behind the edit-time hooks (`hook-entry.ts` pre-edit and
 * post-edit), as pure functions: which edited files each step answers, what the
 * pre-edit gate says about a compiled file, and how a step's answer is written
 * as the harness's JSON decision.
 *
 * 🔴 A DENY IS DATA, NOT AN EXIT CODE. The entry runs behind `|| true` in a
 * repo's own hooks config, so an exit-2 block would be erased by the very
 * fail-open that keeps a broken install from locking a session. Every block
 * therefore leaves as JSON on stdout at exit 0, and {@link decisionJson} is the
 * one place that writes it — checked against the adapter's `HookProtocol`, so a
 * harness whose protocol does not accept the value is a failure, not a JSON
 * line that silently blocks nothing.
 *
 * Kept free of heavy imports: pre-edit loads this module on every edit.
 */
import { basename } from "node:path";
import { findIntegrityHeader } from "./integrity-header.js";
import type { HookProtocol } from "./hook-protocol.js";

/** What one post-edit step has to say about the edit. */
export type EditNudge =
  | { readonly kind: "none" }
  /** Non-blocking: text injected into the agent's context. */
  | { readonly kind: "context"; readonly text: string }
  /** The edit is refused (pre-edit) or fed back as a block (post-edit). */
  | { readonly kind: "block"; readonly reason: string };

export const NO_NUDGE: EditNudge = { kind: "none" };

/** The two tool events the edit hooks answer. */
export type EditHookEvent = "PreToolUse" | "PostToolUse";

/** The hook payload, as far as the edit hooks read it. */
export type EditEvent =
  | {
      readonly kind: "event";
      /** `tool_input.file_path`, when the tool named one. */
      readonly filePath: string | undefined;
      /** The payload's `cwd`, a root source for `runtimeRoot`. */
      readonly cwd: unknown;
    }
  | { readonly kind: "malformed"; readonly why: string };

/** Parse stdin once into the fields the edit hooks read. */
export function parseEditEvent(raw: string): EditEvent {
  const parsed = parseJson(raw);
  if (parsed instanceof Error) {
    return { kind: "malformed", why: `stdin is not JSON (${parsed.message})` };
  }
  if (!isRecord(parsed)) {
    return { kind: "malformed", why: "stdin is not a JSON object" };
  }
  const input = parsed.tool_input;
  const filePath = isRecord(input) ? input.file_path : undefined;
  return {
    kind: "event",
    filePath:
      typeof filePath === "string" && filePath !== "" ? filePath : undefined,
    cwd: parsed.cwd,
  };
}

/** The parsed value, or the parse error (no JSON value is an `Error`). */
function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (e) {
    return e instanceof Error ? e : new Error(String(e));
  }
}

function isRecord(v: unknown): v is Readonly<Record<string, unknown>> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

/**
 * The session-start summary's guard: `package.json` (its text, or `undefined`
 * when there is none) names testbud itself or depends on it. A file that does
 * not parse is not a testbud project.
 */
export function usesTestbud(text: string | undefined): boolean {
  const pkg = text === undefined ? undefined : parseJson(text);
  if (pkg instanceof Error || !isRecord(pkg)) return false;
  return (
    pkg.name === "testbud" ||
    DEPENDENCY_FIELDS.some((field) => {
      const deps = pkg[field];
      return isRecord(deps) && "testbud" in deps;
    })
  );
}

const INSTRUCTION_FILES: ReadonlySet<string> = new Set([
  "SKILL.md",
  "CLAUDE.md",
  "AGENTS.md",
]);

/** An instruction file the refs check reads (`SKILL.md`, `CLAUDE.md`, `AGENTS.md`). */
export function isInstructionFile(file: string): boolean {
  return INSTRUCTION_FILES.has(basename(file));
}

/**
 * A typed instruction spec (`CLAUDE.md.spec.ts`): an edit recompiles. The same
 * suffix `compile` discovers, so a Playwright or Jest `*.spec.ts` is not one.
 */
export function isSpecFile(file: string): boolean {
  return file.endsWith(".md.spec.ts");
}

const LINTER_CONFIG_FILES: ReadonlySet<string> = new Set([
  ".rubocop.yml",
  "pyproject.toml",
  "Cargo.toml",
  "package.json",
]);
const LINTER_CONFIG_PREFIXES = ["eslint.config.", ".eslintrc", ".stylelintrc"];

/** A linter config or `package.json`: an edit regenerates the rule types. */
export function isLinterConfigFile(file: string): boolean {
  const name = basename(file);
  return (
    LINTER_CONFIG_FILES.has(name) ||
    LINTER_CONFIG_PREFIXES.some((prefix) => name.startsWith(prefix))
  );
}

/** One step of the post-edit dispatcher; a harness declares which it runs. */
export type PostEditStep =
  | "compile"
  | "generate-types"
  | "refs"
  | "eval-lock-nudge";

/**
 * Which of the `declared` post-edit steps answer an edit of `file`. compile and
 * generate-types run the CLI, so only in a Node project. The test reminders
 * answer only surfaces (skills, subagents, output styles: all markdown) and
 * eval inputs, so any other edit is decided without loading their scan.
 */
export function postEditSteps(
  declared: readonly PostEditStep[],
  file: string,
  facts: { readonly nodeProject: boolean; readonly evalInput: boolean },
): ReadonlySet<PostEditStep> {
  const answers: Readonly<Record<PostEditStep, boolean>> = {
    compile: facts.nodeProject && isSpecFile(file),
    "generate-types": facts.nodeProject && isLinterConfigFile(file),
    refs: isInstructionFile(file),
    "eval-lock-nudge": file.endsWith(".md") || facts.evalInput,
  };
  return new Set(declared.filter((step) => answers[step]));
}

/**
 * The pre-edit gate: a markdown file carrying a testbud integrity header is a
 * build artifact, so the edit is refused with the way to make it instead.
 * `read` returns the file as it is on disk, or `undefined` when there is no
 * such file; it is called only for markdown. `undefined` means allow.
 */
export function compiledArtifactDenial(
  file: string,
  read: () => string | undefined,
): string | undefined {
  if (!file.endsWith(".md")) return undefined;
  const content = read();
  const header = content === undefined ? null : findIntegrityHeader(content);
  if (header === null) return undefined;
  const spec = header.specFile;
  return [
    `BLOCKED: ${file} is a compiled build artifact — do not edit it directly.`,
    "",
    "Instead:",
    `1. Read ${spec} to understand the spec structure`,
    `2. Edit ${spec} to make your changes (add/modify rules, sections, commands)`,
    "3. Run: npx testbud compile",
    `4. The compiled ${file} will be regenerated automatically`,
    "",
    "Use the edit-spec skill if you need guidance on the spec format.",
  ].join("\n");
}

/** Two steps' answers as one: a block wins and keeps the other's text. */
export function mergeNudges(a: EditNudge, b: EditNudge): EditNudge {
  if (a.kind === "none") return b;
  if (b.kind === "none") return a;
  const text = (n: Exclude<EditNudge, { kind: "none" }>): string =>
    n.kind === "block" ? n.reason : n.text;
  const joined = `${text(a)}\n\n${text(b)}`;
  return a.kind === "block" || b.kind === "block"
    ? { kind: "block", reason: joined }
    : { kind: "context", text: joined };
}

/** A decision value the protocol must accept, or the JSON would block nothing. */
function accepted(protocol: HookProtocol, value: string): string {
  if (!protocol.denyDecisionValues.includes(value)) {
    throw new Error(
      `the ${protocol.name} hook protocol does not accept the decision "${value}"`,
    );
  }
  return value;
}

/**
 * The ONE JSON line (newline-terminated) a hook prints for `nudge` on `event`,
 * or `""` for nothing. Claude Code and Codex share these shapes: a PreToolUse
 * deny is `hookSpecificOutput.permissionDecision`, a PostToolUse block is the
 * top-level `decision`, and context is `hookSpecificOutput.additionalContext`.
 */
export function decisionJson(
  event: EditHookEvent,
  nudge: EditNudge,
  protocol: HookProtocol,
): string {
  switch (nudge.kind) {
    case "none":
      return "";
    case "context":
      return contextJson(event, nudge.text);
    case "block":
      return event === "PreToolUse"
        ? line({
            hookSpecificOutput: {
              hookEventName: event,
              permissionDecision: accepted(protocol, "deny"),
              permissionDecisionReason: nudge.reason,
            },
          })
        : line({ decision: accepted(protocol, "block"), reason: nudge.reason });
  }
}

/** Context injected into the agent: the same shape on every harness that honours it. */
export function contextJson(event: string, text: string): string {
  return line({
    hookSpecificOutput: { hookEventName: event, additionalContext: text },
  });
}

function line(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}
