/**
 * Adoptability preview — "what would testbud catch in YOUR repo?"
 *
 * The audit's adoption front door for a NON-adopter: instead of grading the hygiene
 * of an already-adopted spec, it shows the concrete bugs a spec WOULD catch today.
 *
 * Architecture (research/adoption-gateway-preview.md): **LLM proposes, deterministic
 * disposes.** A model DRAFTS the verifiable references in an instruction file (high
 * recall, incl. prose intent a regex can't see — `draftRefs`); the deterministic
 * cross-reference engine VERIFIES each one (`verifyDraftedRefs`, reusing
 * `checkLinterRule` + the compile validators). The model never gets to assert a
 * pass — only the verifier does — so the "M broken right now" number is trustworthy
 * even though the extraction was probabilistic.
 *
 * The verifier + parser + formatter are pure and model-free (fully unit-tested); the
 * single model call runs only in the sandbox (`placeDrafter`), and a fake
 * confiner tests it without a model.
 */
import { checkLinterRule } from "./core/linters.js";
import { enforceGate } from "./core/enforce-gate.js";
import {
  validateFileRef,
  validateCommandRef,
  validateDirRef,
} from "./core/compile.js";
import { assertNever } from "./core/hash.js";
import type {
  AgentRunArgs,
  ConfinedAgentRunner,
  EvalDriver,
  RunOut,
} from "./eval.js";
import type { EvalHost } from "./core/eval-host.js";
import { confinedOrRefused } from "./scan-behavioral.js";
import { makeTmpDir, removeTrees } from "./core/tmp-root.js";

/**
 * The harness CLI did not run, as distinct from running and finding nothing.
 * A named class so the caller can tell the two apart without matching prose.
 */
export class DraftRunFailed extends Error {
  constructor(reason: string) {
    super(`could not run the drafting model — ${reason}`);
    this.name = "DraftRunFailed";
  }
}

/** A reference the model proposes as machine-verifiable. */
export interface DraftedRef {
  readonly kind: "enforce" | "file" | "cmd" | "dir";
  readonly ref: string;
}

/** A drafted ref that failed verification — the value proof. */
export interface BrokenRef {
  readonly kind: DraftedRef["kind"];
  readonly ref: string;
  readonly issue: string;
}

export interface AdoptabilityResult {
  /** Distinct verifiable references the model found (the surface a spec would protect). */
  readonly total: number;
  /** How many of those are broken in this repo right now. */
  readonly broken: number;
  readonly brokenRefs: readonly BrokenRef[];
}

/** Verify ONE drafted ref against the real repo; null = resolves, else the breakage. */
function verifyOne(r: DraftedRef, basePath: string): BrokenRef | null {
  switch (r.kind) {
    case "enforce": {
      // The same verdict lint and compile give (`enforceGate`): what could not
      // be checked is not counted as broken.
      const gate = enforceGate(
        r.ref,
        checkLinterRule(r.ref, basePath),
        basePath,
      );
      return gate.kind === "fail" ? { ...r, issue: gate.message } : null;
    }
    case "file": {
      const e = validateFileRef(r.ref, basePath);
      return e ? { kind: r.kind, ref: r.ref, issue: e.message } : null;
    }
    case "cmd": {
      const e = validateCommandRef(r.ref, basePath);
      return e ? { kind: r.kind, ref: r.ref, issue: e.message } : null;
    }
    case "dir": {
      const e = validateDirRef(r.ref, basePath);
      return e ? { kind: r.kind, ref: r.ref, issue: e.message } : null;
    }
    default:
      return assertNever(r.kind);
  }
}

/**
 * Deterministic verdict over drafted refs — the "disposes" half. Dedupes
 * (kind+ref), routes each to the real cross-ref/filesystem check, and counts the
 * broken. Pure: a hallucinated rule resolves to broken, never trusted as a pass.
 */
export function verifyDraftedRefs(
  refs: readonly DraftedRef[],
  basePath: string,
): AdoptabilityResult {
  const seen = new Set<string>();
  const unique: DraftedRef[] = [];
  for (const r of refs) {
    const key = `${r.kind}:${r.ref}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(r);
  }
  const brokenRefs = unique
    .map((r) => verifyOne(r, basePath))
    .filter((b): b is BrokenRef => b !== null);
  return { total: unique.length, broken: brokenRefs.length, brokenRefs };
}

const VALID_KINDS: ReadonlySet<string> = new Set([
  "enforce",
  "file",
  "cmd",
  "dir",
]);

/**
 * Tolerant parse of the model's draft output into `DraftedRef[]`. The model is
 * asked for a bare JSON array, but tolerate prose-wrapped / fenced output by
 * extracting the outermost `[...]`. Drops any entry with an unknown kind or a
 * non-string ref (the verifier is the guard, but a malformed shape is just noise).
 */
export function parseDraftJson(text: string): DraftedRef[] {
  const raw = extractJsonArray(text);
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: DraftedRef[] = [];
  for (const item of parsed) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    const kind = rec.kind;
    const ref = rec.ref;
    if (
      typeof kind === "string" &&
      VALID_KINDS.has(kind) &&
      typeof ref === "string" &&
      ref.trim()
    ) {
      out.push({ kind: kind as DraftedRef["kind"], ref: ref.trim() });
    }
  }
  return out;
}

/** Pull the outermost `[...]` from a possibly prose/fence-wrapped string. */
function extractJsonArray(text: string): string | null {
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start === -1 || end === -1 || end < start) return null;
  return text.slice(start, end + 1);
}

/** The drafting prompt — reuse the strengthen/adopt-spec mapping intent. */
function draftPrompt(content: string): string {
  return [
    "You are evaluating whether a coding-agent instruction file's references can be",
    "machine-verified. Read the instruction file and identify every reference to a",
    "CONCRETE, VERIFIABLE artifact:",
    '- a linter rule (kind "enforce", ref like "eslint/no-console" or',
    '  "@typescript-eslint/no-floating-promises") — INCLUDING prose intent you can',
    '  confidently map to a real rule (e.g. "always await promises" ->',
    '  "@typescript-eslint/no-floating-promises", "no console.log" -> "eslint/no-console").',
    '- a file path (kind "file", ref like "src/index.ts").',
    '- an npm script (kind "cmd", ref like "npm run build" or "npm test").',
    '- a directory (kind "dir", ref like "src/components").',
    "",
    'Output ONLY a JSON array of {"kind","ref"} objects — no markdown, no prose. If',
    "none, output []. Do not invent references that aren't grounded in the text.",
    "",
    "Instruction file:",
    "---",
    content,
    "---",
  ].join("\n");
}

/** The parts of a harness's eval driver the draft reads besides its runner. */
export type DraftReader = Pick<EvalDriver, "parse" | "runError">;

/** A draft's model run's per-run timeout. */
const DRAFT_TIMEOUT_MS = 120000;

/**
 * Start the drafting run. A runner that refuses to start (and may throw
 * synchronously) is a run that did not happen, not a crash of the audit.
 */
async function startDraft(
  runner: ConfinedAgentRunner,
  args: AgentRunArgs,
): Promise<RunOut> {
  try {
    return await runner(args);
  } catch (e) {
    throw new DraftRunFailed(e instanceof Error ? e.message : String(e));
  }
}

/**
 * The "proposes" half: one model call drafting the verifiable refs from prose.
 *
 * 🔴 THE RUNNER IS A {@link ConfinedAgentRunner}, AND NOTHING ELSE TYPE-CHECKS.
 * The prompt carries an instruction file that may be a stranger's, so the
 * model it starts is one whose actions nobody chose. It used to be the raw
 * runner with the user's real folder and env: the repo's hooks ran, any file
 * was readable and edits passed (testbud#1158). Now the only runner accepted
 * is one built from a sandboxed place, and the run's folder is a throwaway
 * one made here, so no option can point it at the user's tree.
 */
async function draftIn(
  runner: ConfinedAgentRunner,
  reader: DraftReader,
  at: { readonly content: string; readonly model: string },
): Promise<readonly DraftedRef[]> {
  const cwd = makeTmpDir("draft");
  try {
    const out = await startDraft(runner, {
      task: draftPrompt(at.content),
      cwd,
      model: at.model,
      tools: [], // the content is inline — no file tools needed (deterministic-ish)
      timeoutMs: DRAFT_TIMEOUT_MS,
    });
    return readDraft(out, reader);
  } finally {
    removeTrees([cwd]); // never throws (#626)
  }
}

/**
 * The drafted refs of a finished run.
 *
 * 🔴 THE EXIT CODE IS READ, AND IT WAS NOT. A runner that could not start the
 * harness binary returns a non-zero code with empty stdout; the parser then
 * yields no output, `parseDraftJson` yields `[]`, and the report printed "no
 * machine-verifiable references found" — a valid-looking answer to a question
 * nothing ever asked (found on review of #265). Thrown rather than returned
 * empty, because "the run failed" and "the model found nothing" are different
 * answers and the caller has to be able to say which. `runError` is the
 * driver's own reader for a failure the exit code does not carry — a refusal
 * or a turn error inside a zero-exit run.
 */
function readDraft(
  out: Readonly<RunOut>,
  reader: DraftReader,
): readonly DraftedRef[] {
  if (out.code !== 0) {
    throw new DraftRunFailed(
      `the harness CLI exited ${String(out.code)}${out.stderr ? `: ${out.stderr.trim().slice(0, 200)}` : " with no output"}`,
    );
  }
  const driverError = reader.runError?.(out) ?? null;
  if (driverError !== null) throw new DraftRunFailed(driverError);
  return parseDraftJson(reader.parse(out).output);
}

/** Injectable drafter — the real one calls a model; tests pass a fake. */
export type Drafter = (content: string) => Promise<readonly DraftedRef[]>;

/**
 * The drafter on a sandboxed runner, read by a harness's eval driver.
 *
 * 🔴 NO HARNESS IS NAMED HERE. Nothing in the drafter is harness-specific
 * besides the runner and the reader: the prompt is over an instruction file's
 * prose, and prose is prose. The VERIFIER is deterministic
 * and harness-free ("LLM proposes, deterministic disposes", this file's
 * header), so "M broken right now" is exactly as trustworthy driven by one
 * harness as by another. A harness whose agent the sandbox cannot start gets
 * no {@link ConfinedAgentRunner}, so {@link placeDrafter} refuses it.
 */
export function confinedDrafter(
  runner: ConfinedAgentRunner,
  reader: DraftReader,
  model = "sonnet",
): Drafter {
  return (content: string) => draftIn(runner, reader, { content, model });
}

/** The drafter, or why the draft step does not run here. */
export type DraftPlace =
  | { readonly kind: "confined"; readonly draft: Drafter }
  | { readonly kind: "refused"; readonly why: string };

/**
 * Place the draft step: the driver's runner in the sandbox, with a throwaway
 * HOME and a scrubbed env, as the audit's skill-firing check; refused where
 * there is no sandbox or the sandbox cannot start the harness's agent. No
 * option runs it on the host.
 */
export async function placeDrafter(
  driver: EvalDriver,
  at: { readonly host: EvalHost | undefined; readonly model?: string },
): Promise<DraftPlace> {
  const placed = await confinedOrRefused(driver.runner, {
    host: at.host,
    budgetMs: DRAFT_TIMEOUT_MS,
  });
  return placed.kind === "refused"
    ? placed
    : {
        kind: "confined",
        draft: confinedDrafter(placed.runner, driver, at.model),
      };
}

export interface AdoptabilityTierOptions {
  readonly instructionContent: string;
  readonly basePath: string;
  /** The drafter: {@link placeDrafter}'s in the audit, a fake in tests. */
  readonly draft: Drafter;
}

/**
 * Run the preview: draft refs from the instruction file (model), then verify them
 * (deterministic). The composition root of "LLM proposes, deterministic disposes".
 */
export async function runAdoptabilityTier(
  opts: AdoptabilityTierOptions,
): Promise<AdoptabilityResult> {
  const refs = await opts.draft(opts.instructionContent);
  return verifyDraftedRefs(refs, opts.basePath);
}

/** Terminal section — the adoption invitation, not a graded ring. */
export function formatAdoptability(
  r: AdoptabilityResult,
  instructionFile: string,
): string {
  const lines = ["Adoptability — what testbud would lock in"];
  if (r.total === 0) {
    lines.push(
      `  no machine-verifiable references found in ${instructionFile}.`,
    );
    return lines.join("\n");
  }
  lines.push(
    `  testbud drafted a spec from ${instructionFile}: ${String(r.total)} verifiable reference(s) found`,
  );
  if (r.broken === 0) {
    lines.push("  ✓ all resolve right now — adopt a spec to keep it that way.");
    return lines.join("\n");
  }
  lines.push(`  ${String(r.broken)} broken right now:`);
  for (const b of r.brokenRefs) {
    lines.push(`    ✗ ${b.issue}`);
  }
  lines.push(
    "  → run `testbud init` to adopt the spec and catch these at edit time.",
  );
  return lines.join("\n");
}
