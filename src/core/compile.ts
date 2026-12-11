/**
 * Compiler: spec → markdown with SHA-256 hash, linter verification, reference validation; compileInstructionFile/compileSkill/compileAgent (subagents: frontmatter + verified tool contract + body marks + result-contract Output section) + compileRailway/validateRailway (orchestrator command over flat workers; delegate-target resolution + bounded recovery) + purity-floor enforcement (purityViolations: a pure/bounded contract rejects a tool looser than its floor; absent tools = inherits-all = checked as the '*' wildcard, never trivially pure) + emits a <!-- vigiles:purity:LEVEL --> marker on a compiled agent OR skill (dangerously-unrestricted → the neutral runtime level unrestricted) so the runtime PreToolUse gate can read+enforce the declared floor (parseAgentPurity/parseSkillPurity → decidePurityGate). renderFragment/validateRefs also handle the effect() EffectRegion fragment — rendering its body wrapped in <!-- vigiles:effect -->…<!-- /vigiles:effect --> markers (inside the integrity hash) and recursing to verify inner file()/cmd() refs.
 * Compile gates added 2026-06-20: a generous DEFAULT_MAX_SECTION_LINES=200 guard on every named prose section (claude + agent), overridable via maxSectionLines (TS types can't bound string length); agent disallowedTools verified via disallowedToolIssues (a close typo blocks nothing); a forked skill's output renders the SAME ## Output contract via renderOutputContract, and output without context:'fork' is the output-without-fork error; effect() in a skill body is the effect-in-skill error (effect() is a SUBAGENT primitive — a skill has no call→return region to scope; it declares a purity floor + context:fork instead)
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { globSync } from "glob";
import yaml from "js-yaml";
import { resolve, dirname, basename } from "node:path";

import { sha256short, assertNever } from "./hash.js";
import { findIntegrityHeader, placeIntegrityHeader } from "./integrity.js";
import { fencedLineFlags, markdownAnchors } from "./markdown.js";
import { fileDefinesSymbol, langForFile, notCheckedReason } from "./symbols.js";
import { foldLegacyPostcondition } from "./skill-normalize.js";
import { renderKeyFiles } from "./keyfiles.js";
import {
  npmScriptRef,
  packageScriptsOf,
  unrunnableMessage,
  type NpmProject,
  type NpmScriptVerdict,
} from "./package-scripts.js";
import type { ReadOutcome } from "./file-view.js";

import type {
  InstructionFileSpec,
  SkillSpec,
  AgentSpec,
  SkillInput,
  SkillStep,
  Gate,
  Rule,
  EnforceRule,
  RuleDetails,
  InstructionFragment,
  OutputContract,
  OutputFieldType,
  Railway,
  RailwayStep,
  AuthoredPurity,
} from "./spec.js";
import { linkFrom, targetBeside } from "./frame.js";

import { checkLinterRule, extractLinterName } from "./linters.js";
import { CLAIMED_MARKER, ENFORCED_MARKER } from "./enforce-marker.js";
import { enforceGate } from "./enforce-gate.js";
import {
  verifyToolContract,
  disallowedToolIssues,
  authoringIssues,
} from "./tool-contract.js";
import { purityViolations } from "./effects.js";
import { purityMarkerFor } from "./compiled-stamp.js";
import {
  purityRequiredMessage,
  purityTrifectaRefusal,
  type PurityUnit,
  type SkillRuns,
  type TrifectaDetectors,
} from "./purity-contract.js";
import {
  planSkillFence,
  type SkillFenceContext,
  type SkillFencePlan,
} from "./skill-fence.js";
import type { LinterCheckResult } from "./linters.js";
import type { HarnessDialect } from "./dialect.js";
import { MOVE_OUT_OF_ALWAYS_LOADED } from "./instruction-remedies.js";
import {
  DEFAULT_INSTRUCTION_TARGETS,
  RENDERABLE_SKILL_FRONTMATTER_KEYS,
} from "./dialect.js";

// vigiles's default compile target when a spec names none and no dialect is
// injected — a product convention (vigiles emits CLAUDE.md by default), not a
// harness dialect. When a dialect IS injected its instructionTargets win.
//
// DERIVED, not restated: this is the head of the one recognized-filenames list,
// and `instructionTargets` already contracts that `[0]` is the default target.
// Writing the literal here made "what vigiles recognizes" and "what vigiles
// emits" two facts that could disagree while both looking right.
const DEFAULT_TARGET = DEFAULT_INSTRUCTION_TARGETS[0];

// ---------------------------------------------------------------------------
// Hash utilities
// ---------------------------------------------------------------------------

// The header's position and format now live in ONE place — `./integrity.js`. The local
// `HASH_RE` that used to sit here was one of four independent copies of "the header is the first
// line", and that duplication is what let the placement invariant drift unnoticed (see the block
// comment on FRONTMATTER_RE in integrity.ts).

/** @internal Compute SHA-256 hash of content (excluding any existing hash line). */
export function computeHash(content: string): string {
  return sha256short(findIntegrityHeader(content)?.withoutHeader ?? content);
}

/** @internal Prepend a hash comment to compiled content. */
/**
 * A compiled body that carries a valid integrity stamp — mintable ONLY by
 * {@link addHash}, and by construction only handed out for a CLEAN compile.
 *
 * 🔴 WHY A BRAND AND NOT A CHECK AT THE WRITE SITE. #173 was a `CLAUDE.md`
 * written while its refs were known-dead: `compile` printed the errors, exited
 * 1, and wrote the file anyway, stamped. `lint` then verified the stamp and
 * exited 0 over an artifact that names files which do not exist. The fix that
 * shipped moved the write behind an error check in ONE compiler — and the same
 * three lines sat unchanged in four siblings (skill, subagent, railway,
 * generator), where the lint-side backstop does not even reach because
 * `spec-refs` only inspects `claude` specs. Reproduced end to end after that
 * fix: a skill spec with a stale ref still produced a stamped `SKILL.md` and a
 * green `lint`.
 *
 * Fixing five write sites leaves the class writable — the sixth compiler would
 * be written the same way. Branding the STAMP moves the guarantee to where it is
 * produced: `writeArtifact` accepts nothing else, and an erroring compile has no
 * stamp to give it.
 */
export type StampedMarkdown = string & { readonly __stamped: unique symbol };

export function addHash(content: string, specFile: string): StampedMarkdown {
  // 🔴 THE LAST GATE BEFORE A COMPILED FILE IS WRITTEN. Every compile path returns through here
  // (four call sites), which makes it the one place a whole class of defect can be stopped.
  //
  // `[object Object]` in output means a spec passed an object where the API takes a string, and
  // JS stringified it instead of complaining — types cannot stop this for a user's spec, because
  // `vigiles compile` runs `.spec.ts` through tsx: transpiled, types erased, never checked.
  // Observed 2026-08-17 from `input({ name, description })`, which shipped
  // `argument-hint: <[object Object]>` into a SKILL.md with no error anywhere.
  //
  // Hard error, not a warning: the string never appears legitimately (measured — zero
  // occurrences across every `.md` in this repository), and a file carrying it is broken in a
  // way its author cannot see by reading the spec.
  if (content.includes("[object Object]")) {
    throw new Error(
      `Compiled output for ${specFile} contains "[object Object]" — a spec value was an object ` +
        `where a string was expected, and JavaScript stringified it. Check the arguments to ` +
        `input()/file()/cmd() and friends: they take strings, not option objects. A ` +
        `\${file()}/\${dir()} inside a plain template literal does the same: tag the ` +
        `template with prose (prose\`See \${file("a.ts")}\`) and import prose from vigiles/spec.`,
    );
  }
  // The ONE mint. Every stamped artifact in the codebase originates here, which
  // is what makes the brand meaningful rather than decorative.
  return placeIntegrityHeader(
    content,
    computeHash(content),
    specFile,
  ) as StampedMarkdown;
}

/**
 * How every compiler finishes: the rendered body, plus a STAMPED artifact that
 * exists only when the compile is clean.
 *
 * `markdown` stays a plain string because callers legitimately want the draft
 * even when it is wrong — `adoptDiff` diffs "what the spec WOULD produce"
 * against the file on disk, and a stale ref must not stop that. `artifact` is
 * what a writer needs, and it is `null` the moment there is an error, so the
 * write cannot happen without narrowing.
 */
export function seal(
  body: string,
  errors: readonly CompileError[],
  specFile: string,
): { markdown: string; artifact: StampedMarkdown | null } {
  const stamped = addHash(body, specFile);
  return { markdown: stamped, artifact: errors.length === 0 ? stamped : null };
}

/** @internal Check if a file's hash matches its content. Returns null if no hash found. */
export function verifyHash(
  content: string,
): { valid: boolean; specFile: string } | null {
  const found = findIntegrityHeader(content);
  if (!found) return null;
  const actualHash = sha256short(found.withoutHeader);
  return { valid: actualHash === found.hash, specFile: found.specFile };
}

// ---------------------------------------------------------------------------
// Token estimation
// ---------------------------------------------------------------------------

/**
 * Estimate token count for a string.
 *
 * Uses the ~4 characters per token heuristic (accurate within ~10% for
 * English text and code). Swap in a real BPE tokenizer (tiktoken, gpt-tokenizer)
 * for exact counts if needed.
 */
/** @internal */ export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

// ---------------------------------------------------------------------------
// Validation errors
// ---------------------------------------------------------------------------

export interface CompileError {
  type:
    | "stale-file"
    | "stale-command"
    | "malformed-manifest"
    | "stale-ref"
    | "invalid-rule"
    | "budget-exceeded"
    | "section-too-long"
    | "section-has-header"
    | "reserved-section-key"
    | "spec-name-mismatch"
    | "unknown-tool"
    | "invalid-railway"
    | "purity-violation"
    | "purity-required"
    | "purity-trifecta"
    | "output-without-fork"
    | "agent-without-fork"
    | "skill-fence"
    | "effect-in-skill"
    | "inline-code-too-long"
    | "entry-too-long"
    | "section-too-large"
    | "rules-too-large";
  message: string;
  path?: string;
}

// ---------------------------------------------------------------------------
// Reference validation
// ---------------------------------------------------------------------------

export function validateFileRef(
  filePath: string,
  basePath: string,
): CompileError | null {
  const resolved = resolve(basePath, filePath);
  if (!existsSync(resolved)) {
    return {
      type: "stale-file",
      message: `File not found: "${filePath}"`,
      path: filePath,
    };
  }
  return null;
}

/** The text of a file, or why it could not be read (absent, or the error code). */
function readOutcomeAt(path: string): ReadOutcome {
  if (!existsSync(path)) return { kind: "missing" };
  try {
    return { kind: "text", text: readFileSync(path, "utf-8") };
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    return { kind: "unreadable", code: String(code ?? e) };
  }
}

/**
 * The one disk read behind every npm-script check (#742): what `package.json`
 * at `basePath` says about scripts, and whether npm's `server.js` default for
 * `start` applies.
 */
export function readNpmProject(basePath: string): NpmProject {
  return {
    scripts: packageScriptsOf(readOutcomeAt(resolve(basePath, "package.json"))),
    hasServerJs: existsSync(resolve(basePath, "server.js")),
  };
}

/** A compile finding for one npm-script reference, or null when it holds or cannot be checked. */
function npmVerdictError(
  verdict: NpmScriptVerdict,
  scriptName: string,
  command: string,
): CompileError | null {
  switch (verdict.kind) {
    case "declared":
    case "no-manifest":
      return null;
    case "malformed":
    case "missing":
      return {
        type:
          verdict.kind === "malformed" ? "malformed-manifest" : "stale-command",
        message: unrunnableMessage(scriptName, verdict),
        path: command,
      };
  }
}

export function validateCommandRef(
  command: string,
  basePath: string,
): CompileError | null {
  const npmRunMatch = command.match(/^npm\s+run\s+(\S+)/);
  const npmMatch = command.match(/^npm\s+(test|start|build|pretest)\b/);
  const scriptName = npmRunMatch?.[1] ?? npmMatch?.[1];
  if (scriptName) {
    const verdict = npmScriptRef(readNpmProject(basePath), scriptName);
    return npmVerdictError(verdict, scriptName, command);
  }

  // Script-runner commands (python/node/bash/ruby/…): verify the referenced
  // script file exists. Module forms (`python -m pkg`) are skipped — no path.
  const scriptFile = command.match(
    /^(?:python3?|node|bash|sh|ruby|deno run)\s+([^\s-]\S*\.[A-Za-z0-9]+)/,
  )?.[1];
  if (scriptFile && !existsSync(resolve(basePath, scriptFile))) {
    return {
      type: "stale-command",
      message: `Script "${scriptFile}" not found`,
      path: command,
    };
  }
  return null;
}

export async function validateSymbolRef(
  file: string,
  name: string,
  basePath: string,
): Promise<CompileError | null> {
  const full = resolve(basePath, file);
  if (!existsSync(full)) {
    return {
      type: "stale-file",
      message: `File not found: "${file}"`,
      path: file,
    };
  }
  const support = await langForFile(file);
  if (support.kind === "unsupported") {
    return {
      type: "stale-ref",
      message: `Unsupported language for symbol check: "${file}"`,
      path: file,
    };
  }
  if (support.kind === "grammar-load-failed") {
    // The language is parseable by this tool; its grammar failed to load in THIS process.
    // Distinct wording on purpose — see the union's docblock in core/symbols.ts.
    return {
      type: "stale-ref",
      message: notCheckedReason(support),
      path: file,
    };
  }
  if (!(await fileDefinesSymbol(full, name))) {
    return {
      type: "stale-ref",
      message: `"${name}" is not defined in ${file}`,
      path: `${file}#${name}`,
    };
  }
  return null;
}

export function validateDirRef(
  dirPath: string,
  basePath: string,
): CompileError | null {
  const resolved = resolve(basePath, dirPath);
  if (!existsSync(resolved)) {
    return {
      type: "stale-file",
      message: `Directory not found: "${dirPath}"`,
      path: dirPath,
    };
  }
  if (!statSync(resolved).isDirectory()) {
    return {
      type: "stale-ref",
      message: `Not a directory: "${dirPath}"`,
      path: dirPath,
    };
  }
  return null;
}

export function validateGlobRef(
  pattern: string,
  basePath: string,
): CompileError | null {
  // ≥1 match = the pattern resolves to something real. `dot` so a dotfile path
  // (e.g. `.claude/**`) isn't silently a no-match.
  const matches = globSync(pattern, { cwd: basePath, dot: true });
  if (matches.length === 0) {
    return {
      type: "stale-ref",
      message: `Glob matched no files: "${pattern}"`,
      path: pattern,
    };
  }
  return null;
}

async function validateRefs(
  fragments: InstructionFragment[],
  basePath: string,
): Promise<CompileError[]> {
  const errors: CompileError[] = [];
  for (const fragment of fragments) {
    if (typeof fragment !== "string") {
      errors.push(...(await validateOneRef(fragment, basePath)));
    }
  }
  return errors;
}

const wrap = (e: CompileError | null): CompileError[] => (e ? [e] : []);

/** Validate a single non-string fragment (a `Ref` or `EffectRegion`). */
async function validateOneRef(
  r: Exclude<InstructionFragment, string>,
  basePath: string,
): Promise<CompileError[]> {
  switch (r._ref) {
    case "file":
      return wrap(validateFileRef(r.path, basePath));
    case "cmd":
      return wrap(validateCommandRef(r.command, basePath));
    case "skill":
      return validateFileRef(r.path, basePath)
        ? [
            {
              type: "stale-ref",
              message: `Skill not found: "${r.path}"`,
              path: r.path,
            },
          ]
        : [];
    case "symbol":
      return wrap(await validateSymbolRef(r.file, r.symbol, basePath));
    case "dir":
      return wrap(validateDirRef(r.path, basePath));
    case "glob":
      return wrap(validateGlobRef(r.pattern, basePath));
    case "effect":
      return validateRefs(r.body, basePath);
  }
}

/** The repo-relative path a spec compiles to: the spec's own name without `.spec.ts`. */
function compiledPathOf(specFile: string): string {
  return specFile.endsWith(".spec.ts")
    ? specFile.slice(0, -".spec.ts".length)
    : specFile;
}

/**
 * Render one fragment into the compiled file at `out` (repo-relative). A link
 * resolves from the file it is written into, so every path rendered as a link
 * goes through {@link linkFrom}.
 */
function renderFragment(fragment: InstructionFragment, out: string): string {
  if (typeof fragment === "string") return fragment;
  switch (fragment._ref) {
    case "file":
      return `\`${fragment.path}\``;
    case "cmd":
      return `\`${fragment.command}\``;
    case "skill":
      return `[${basename(dirname(fragment.path))}](${linkFrom(out, fragment.path)})`;
    case "symbol":
      return `\`vigiles:symbol ${fragment.file}#${fragment.symbol}\``;
    case "dir":
      return `\`${fragment.path}\``;
    case "glob":
      return `\`${fragment.pattern}\``;
    case "effect": {
      const inner = renderBody(fragment.body, out).trim();
      return `\n<!-- vigiles:effect -->\n\n${inner}\n\n<!-- /vigiles:effect -->\n`;
    }
    default:
      return assertNever(fragment);
  }
}

// ---------------------------------------------------------------------------
// Compile CLAUDE.md spec → markdown
// ---------------------------------------------------------------------------

/**
 * Why an `enforce()` reference was NOT verified. Separate members, not one
 * "unknown", because the compile output turns each into a different instruction
 * (make-the-distinction-a-type): a switch someone turned off is fixed by turning
 * it on, an unset rule by setting it, an unreadable config by fixing the probe.
 */
export type UnverifiedReason =
  /** `enforce(…, { verify: false })` on this rule. */
  | "verify-false"
  /** `verifyLinters: false` for the whole compile. */
  | "verification-off"
  /** `linterModes[<linter>] === false`. */
  | "linter-off"
  /** catalog-only: the rule exists, the config was not read. */
  | "config-not-read"
  /** the whole config was read and no block sets the rule (a compile error as well). */
  | "not-configured"
  /** no config was found looking up from the spec's directory. */
  | "no-config"
  /** the rule exists; whether the config switches it on could not be read. */
  | "enabled-unknown"
  /** the rule does not exist (a compile error as well). */
  | "not-found"
  /** the config switches the rule off (a compile error as well). */
  | "disabled";

/** What `compile` established about one `enforce()` reference. */
export type EnforceVerdict =
  | { readonly kind: "verified" }
  | { readonly kind: "unverified"; readonly reason: UnverifiedReason };

/** One `enforce()` reference and its verdict, in spec order. */
export interface EnforceVerdictEntry {
  readonly ref: string;
  readonly verdict: EnforceVerdict;
}

/** The verdict a linter check result supports. */
function verdictFromResult(
  result: Readonly<LinterCheckResult>,
): EnforceVerdict {
  if (!result.exists) return { kind: "unverified", reason: "not-found" };
  switch (result.enabled) {
    case "enabled":
      return { kind: "verified" };
    case "disabled":
      return { kind: "unverified", reason: "disabled" };
    case "unconfigured":
      return { kind: "unverified", reason: "not-configured" };
    case "no-config":
      return { kind: "unverified", reason: "no-config" };
    case "unknown":
      return { kind: "unverified", reason: "enabled-unknown" };
    default:
      return assertNever(result.enabled);
  }
}

/**
 * The sentence the compile prints for an unverified reference: what happened
 * and the one thing that turns it into "Enforced by".
 */
export function unverifiedAdvice(
  ref: string,
  reason: UnverifiedReason,
): string {
  const linter = extractLinterName(ref);
  switch (reason) {
    case "verify-false":
      return `${ref}: not checked (\`verify: false\`). Remove the option once the rule resolves, so a typo or a deleted rule fails the compile.`;
    case "verification-off":
      return `${ref}: not checked (\`verifyLinters: false\`).`;
    case "linter-off":
      return `${ref}: not checked (verification is off for ${linter}).`;
    case "config-not-read":
      return `${ref}: the rule exists; catalog-only mode did not read whether your config turns it on.`;
    case "not-configured":
      return `${ref}: the rule exists but no block of your ${linter} config sets it, so it runs nowhere. Set it in the config, or make this a guidance() rule.`;
    case "no-config":
      return `${ref}: the rule exists; could not check whether it is enabled: no ${linter} config found from the spec's directory.`;
    case "enabled-unknown":
      return `${ref}: the rule exists; vigiles could not read whether your ${linter} config turns it on.`;
    case "not-found":
      return `${ref}: the rule was not found.`;
    case "disabled":
      return `${ref}: the rule is turned off in your ${linter} config.`;
    default:
      return assertNever(reason);
  }
}

/** `[Details](path#anchor)` for a rule's long text, linked from `out`. */
function detailsLink(details: RuleDetails, out: string): string {
  const anchor = details.anchor === undefined ? "" : `#${details.anchor}`;
  return `[Details](${linkFrom(out, details.file.path)}${anchor})`;
}

/**
 * The first sentence of `text`: up to the first `.`, `!` or `?` that closes a
 * word (no space before it) and is followed by the end of the text or by
 * whitespace and a capital, digit, quote, backtick or bracket. So a mark inside
 * the sentence — "instead of ! assertions", "e.g. into helpers" — does not end
 * it. A `why` with no sentence end is returned whole — truncating mid-sentence
 * would render a claim nobody wrote.
 */
function firstSentence(text: string): string {
  const m = /^[\s\S]*?\S[.!?](?=$|\s+[A-Z0-9"'`(*[])/.exec(text.trim());
  return m ? m[0] : text.trim();
}

/** The `**Why:**` line(s) of an enforce rule under its render policy. */
function enforceWhy(rule: EnforceRule, out: string): readonly string[] {
  const link = rule.details ? ` ${detailsLink(rule.details, out)}` : "";
  const render = rule.render ?? "full";
  switch (render) {
    case "full":
      return [`**Why:** ${rule.why}${link}`];
    case "line":
      return [`**Why:** ${firstSentence(rule.why)}${link}`];
    case "id":
      return rule.details ? [detailsLink(rule.details, out)] : [];
    default:
      return assertNever(render);
  }
}

function compileRule(
  id: string,
  rule: Rule,
  out: string,
  verdict?: EnforceVerdict,
): string {
  const title = id
    .replace(/[-_]/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());

  switch (rule._kind) {
    case "enforce": {
      // "Enforced by" only for a VERIFIED reference (#351); no verdict = not
      // verified, so the default cannot print the promise by omission.
      const marker =
        verdict?.kind === "verified" ? ENFORCED_MARKER : CLAIMED_MARKER;
      return [
        `### ${title}`,
        "",
        `${marker} \`${rule.linterRule}\``,
        ...enforceWhy(rule, out),
      ].join("\n");
    }

    case "guidance": {
      const link = rule.details ? ` ${detailsLink(rule.details, out)}` : "";
      return [
        `### ${title}`,
        "",
        `**Guidance only** — ${rule.text}${link}`,
      ].join("\n");
    }

    case "guard": {
      const patterns = Array.isArray(rule.watch)
        ? rule.watch.join("`, `")
        : rule.watch;
      return [
        `### ${title}`,
        "",
        `**Guard:** \`${patterns}\` → \`${rule.run}\``,
        `**Why:** ${rule.description}`,
      ].join("\n");
    }

    default:
      return assertNever(rule);
  }
}

export interface CompileInstructionFileResult {
  markdown: string;
  errors: CompileError[];
  /**
   * Budget findings at the rule's DEFAULT severity (`compile-budget: "warn"`).
   * An over-long `keyFiles` description or a bloated section does not break
   * the harness, it makes every request more expensive, so by default it must
   * not stop a faithful adoption from compiling. Same channel discipline as
   * `checkInlineCode`. Empty when the rule is at `"error"` (the findings are in
   * `errors` then) or off.
   */
  warnings: CompileError[];
  /**
   * Every budget finding, whatever the severity — the SAME objects that were
   * placed in `warnings` or `errors`. `lint` re-derives a spec's references
   * through this compiler and must not report a size finding as a dead
   * reference, so it tells the two apart by identity here, never by type name.
   */
  budgetFindings: CompileError[];
  linterResults: LinterCheckResult[];
  /**
   * One entry per `enforce()` rule, in spec order: rendered "**Enforced by:**"
   * exactly when `verdict.kind === "verified"`, "**Claimed (unverified):**"
   * otherwise. The CLI's "N linter-verified" count is the verified entries.
   */
  enforceVerdicts: EnforceVerdictEntry[];
  /** Estimated token count of compiled output (~4 chars/token). */
  tokens: number;
  /** All targets from the spec (for multi-target compilation). */
  targets: string[];
  /**
   * Each target's file: its repo-relative path (a secondary target is named
   * from the primary's directory) and its markdown, rendered for THAT path so
   * every link resolves from where the file sits. The first is the primary,
   * whose markdown is `markdown`.
   */
  outputs: CompiledOutput[];
}

/** One file a multi-target compile writes. */
export interface CompiledOutput {
  readonly path: string;
  readonly markdown: string;
}

export interface CompileInstructionFileOptions {
  /**
   * The `compile-budget` rule's severity. `"warn"` (the default) reports the
   * per-entry and per-section budgets as warnings and evaluates the Rules total
   * only when a threshold for it is passed; `"error"` (what
   * `vigiles:recommended` sets) evaluates every budget, with defaults, as an
   * error; `false` reports none (an explicit `maxTokens` still fails, as it
   * always has — a separate check).
   */
  budgetSeverity?: "warn" | "error" | false;
  /** Per-entry `commands` character budget (0 disables). */
  maxEntryChars?: number;
  /** Per-section character budget, beside the line budget (0 disables). */
  maxSectionChars?: number;
  /** Character budget for the whole rendered Rules section (0 disables). */
  maxRulesChars?: number;
  /** The repo root every reference resolves against. Required: no cwd fallback. */
  readonly basePath: string;
  specFile?: string;
  /** Injected harness dialect; its instructionTargets[0] is the default target. */
  dialect?: HarnessDialect;
  /** Maximum number of rules allowed. Compilation fails if exceeded. */
  maxRules?: number;
  /** Maximum estimated tokens for compiled output. */
  maxTokens?: number;
  /** Maximum lines per prose section. Forces splitting into named sections. */
  maxSectionLines?: number;
  /** Skip config-enabled checks, only verify rule exists in catalog. */
  catalogOnly?: boolean;
  /** Custom linter configs (rulesDir). */
  linters?: Record<string, { rulesDir?: string | string[] }>;
  /** Global kill switch: skip ALL linter verification. */
  verifyLinters?: boolean;
  /** Per-linter verification mode: true (full), "catalog-only", or false (skip). */
  linterModes?: Record<string, boolean | "catalog-only">;
}

// ---------------------------------------------------------------------------
// compileInstructionFile section helpers
// ---------------------------------------------------------------------------

interface SectionResult {
  lines: string[];
  errors: CompileError[];
}

// A generous default cap on a single named prose section. TypeScript types
// cannot bound a string's length (template-literal-type recursion caps out ~463
// chars; TS #52243 unresolved), so a helper's content is guarded at COMPILE time
// instead — the ESLint-max-len / Prettier-printWidth precedent. Deliberately
// generous (don't-cry-wolf): real prose sections are short, so this only trips on
// an egregious dump (a whole essay pasted into one section / prose``).
// Override per spec with `maxSectionLines`; `maxTokens` is the global backstop.
/**
 * The generous per-section line guard. Exported because `adopt` raises it to
 * exactly the longest adopted section and must name the same number rather than
 * keep a second copy that drifts.
 */
export const DEFAULT_MAX_SECTION_LINES = 200;

/**
 * Per-ENTRY budget for a `keyFiles` / `commands` description, in characters.
 *
 * WHY AN ENTRY AND NOT THE SECTION. The list is append-only in practice: every
 * session adds a row and none removes one, so the section total says "too big"
 * long after the point where a reader could act on it, and it names no
 * offender. A per-entry budget names the row. 200 is deliberately loose — an
 * entry is a POINTER ("what is this file for"), and anything that needs a
 * paragraph has a better home in that file's own header, where it is read when
 * someone opens the file rather than on every request.
 */
export const DEFAULT_MAX_ENTRY_CHARS = 200;

/**
 * Per-section budget in CHARACTERS, beside the line budget.
 *
 * The line guard alone is measured to be useless on the shape that actually
 * bites: this repo's own `Positioning` section was 24 lines and 20 416
 * characters, passing a 200-LINE gate with two orders of magnitude to spare.
 * Long lines are the normal shape of compiled prose, so lines do not measure
 * cost — characters do, because that is what the harness loads.
 */
export const DEFAULT_MAX_SECTION_CHARS = 15000;

/**
 * The Rules section, as one budget. Under `compile-budget: "error"` only.
 *
 * WHY THE SECTION AND NOT EACH RULE. A per-rule length cap was built and
 * removed within an hour: it opened on 40 of 53 rules, because a rule's length
 * is not where the cost is — the SUM is, and it is loaded on every request.
 * 20,000 characters is half of Claude Code's 40,000-character instruction
 * budget, which leaves the other half for everything else the file carries.
 */
export const DEFAULT_MAX_RULES_CHARS = 20000;

/** One budget, with its threshold resolved. `0` means "not evaluated". */
interface BudgetLimits {
  readonly entryChars: number;
  readonly sectionChars: number;
  readonly rulesChars: number;
}

/**
 * The thresholds this compile measures against.
 *
 * The Rules total has no default at `"warn"`: a repo that does not extend
 * `vigiles:recommended` and leaves the rule at its default sees exactly the
 * warnings `compile` printed before the rule had a name. At `"error"` (what the
 * preset sets) every budget applies with its default.
 *
 * 🔴 WHAT THIS RULE DOES NOT MEASURE, ON PURPOSE — each has one owner already:
 * - the whole always-loaded size, in the harness's unit (Claude Code chars,
 *   Codex bytes) — `context-creep` and its `max`, which sums the whole
 *   chain, so moving text into a rules file does not fool it;
 * - `keyFiles` — deprecated (`deprecated-key-files`); budgeting a section the
 *   reader is told to delete would be a second, contradicting instruction.
 */
function resolveBudgetLimits(
  options: Readonly<CompileInstructionFileOptions>,
  severity: "warn" | "error",
): BudgetLimits {
  const strict = severity === "error";
  return {
    entryChars: options.maxEntryChars ?? DEFAULT_MAX_ENTRY_CHARS,
    sectionChars: options.maxSectionChars ?? DEFAULT_MAX_SECTION_CHARS,
    rulesChars: options.maxRulesChars ?? (strict ? DEFAULT_MAX_RULES_CHARS : 0),
  };
}

/** What the budgets measure: the spec's own strings plus the rendered output. */
interface BudgetInput {
  readonly spec: {
    readonly commands?: Record<string, string>;
    readonly rules: Record<string, unknown>;
  };
  /**
   * Every prose section as it renders, plain or `prose`-tagged alike: a section
   * gains a ref and must not lose its size check for it.
   */
  readonly renderedSections: Readonly<Record<string, string>>;
  readonly renderedRules: string;
}

const n = (x: number): string => x.toLocaleString("en-US");

/**
 * Budget findings for `commands` entries, section size and the Rules total.
 * Severity is applied by the caller: the same finding is a warning at the
 * rule's default and an error under `vigiles:recommended`.
 */
function checkContentBudgets(
  input: BudgetInput,
  specFile: string,
  limits: BudgetLimits,
): readonly CompileError[] {
  return [
    ...entryBudget("commands", input.spec.commands, specFile, limits),
    ...sectionBudget(input.renderedSections, specFile, limits),
    ...rulesBudget(input, specFile, limits),
  ];
}

/** One finding per `commands` description over the entry budget. */
function entryBudget(
  field: "commands",
  map: Readonly<Record<string, string>> | undefined,
  specFile: string,
  limits: BudgetLimits,
): readonly CompileError[] {
  if (!map || limits.entryChars <= 0) return [];
  return Object.entries(map)
    .filter(([, description]) => description.length > limits.entryChars)
    .map(([key, description]) => ({
      type: "entry-too-long" as const,
      path: specFile,
      message:
        `${field}[${JSON.stringify(key)}] description is ${String(description.length)} ` +
        `characters (budget ${String(limits.entryChars)}). An entry is a pointer — say what the ` +
        `command does in one line and move the explanation into the script's own header or ` +
        `--help, which is read when someone runs it rather than on every request.`,
    }));
}

/** One finding per prose section, measured as it renders, over the section budget. */
function sectionBudget(
  sections: Readonly<Record<string, string>>,
  specFile: string,
  limits: BudgetLimits,
): readonly CompileError[] {
  if (limits.sectionChars <= 0) return [];
  return Object.entries(sections)
    .filter(([, body]) => body.length > limits.sectionChars)
    .map(([name, body]) => ({
      type: "section-too-large" as const,
      path: specFile,
      message:
        `section ${JSON.stringify(name)} is ${n(body.length)} characters ` +
        `(budget ${n(limits.sectionChars)}). The line guard cannot see this — long lines are ` +
        `the normal shape of compiled prose — and every character is loaded on every request.\n` +
        MOVE_OUT_OF_ALWAYS_LOADED,
    }));
}

/** The whole Rules section, as one sum. */
function rulesBudget(
  input: BudgetInput,
  specFile: string,
  limits: BudgetLimits,
): readonly CompileError[] {
  const rulesChars = input.renderedRules.length;
  if (limits.rulesChars <= 0 || rulesChars <= limits.rulesChars) return [];
  return [
    {
      type: "rules-too-large",
      path: specFile,
      message:
        `the Rules section is ${n(rulesChars)} characters for ` +
        `${String(Object.keys(input.spec.rules).length)} rules ` +
        `(budget ${n(limits.rulesChars)}). Render a rule shorter instead of deleting it: ` +
        `enforce(rule, why, { render: "id" }) when a linter already holds it, or ` +
        `guidance(statement, { details: file(...) }) with the long text in that file — ` +
        `the rule stays in the spec, where lint and audit read it.\n` +
        MOVE_OUT_OF_ALWAYS_LOADED,
    },
  ];
}

// A key-files entry is a POINTER, not an essay: the prose about why a file is
// shaped the way it is belongs in that file's own header, where it is read when
// the file is opened. Calibrated against this repo on 2026-09-08 — 285 entries,
// median 371 chars, longest 4782 — so 800 names the paragraphs without firing
// on an ordinary one-line description.
const DEFAULT_MAX_KEYFILE_CHARS = 800;

/**
 * A `#`/`##` header inside a section. A headed section compiles under its own
 * `##` heading, so a raw header there breaks the document's structure and
 * signals pasted-in content. Lines inside fenced code blocks are skipped (the
 * shared fence oracle).
 */
function sectionHeaderErrors(
  name: string,
  text: string,
): readonly CompileError[] {
  const lines = text.split("\n");
  const fenced = fencedLineFlags(text);
  const header = lines.find(
    (line, i) => !fenced[i] && /^ {0,3}#{1,2}\s/.test(line),
  );
  return header === undefined
    ? []
    : [
        {
          type: "section-has-header",
          message: `Section "${name}" contains a markdown header ("${header.trim().slice(0, 60)}"). Break into separate named sections instead.`,
        },
      ];
}

/** A section over its line budget. */
function sectionLengthErrors(
  name: string,
  text: string,
  maxSectionLines?: number,
): readonly CompileError[] {
  const count = text.split("\n").length;
  const max = maxSectionLines ?? DEFAULT_MAX_SECTION_LINES;
  return count > max
    ? [
        {
          type: "section-too-long",
          message: `Section "${name}" is ${String(count)} lines (max ${String(max)}). Split into smaller named sections, move detail into a file() reference, or raise maxSectionLines if it's intentional.`,
        },
      ]
    : [];
}

/** A headed section's errors: a header inside it, or too many lines. */
function validateSectionContent(
  name: string,
  text: string,
  maxSectionLines?: number,
): readonly CompileError[] {
  return [
    ...sectionHeaderErrors(name, text),
    ...sectionLengthErrors(name, text, maxSectionLines),
  ];
}

/**
 * A prose section's errors under the spec's layout. A verbatim section carries
 * its own heading, so only its length is checked.
 */
function layoutSectionErrors(
  layout: InstructionFileSpec["layout"],
  section: { readonly name: string; readonly text: string },
  maxSectionLines?: number,
): readonly CompileError[] {
  switch (layout ?? "headed") {
    case "headed":
      return validateSectionContent(
        section.name,
        section.text,
        maxSectionLines,
      );
    case "verbatim":
      return sectionLengthErrors(section.name, section.text, maxSectionLines);
  }
}

const RESERVED_SECTION_KEYS = new Set([
  "commands",
  "keyFiles",
  "key-files",
  "key_files",
  "rules",
]);

/**
 * The prose sections as they read in the file at `out` (repo-relative): a
 * fragment's links resolve from that file's directory, so each target of a
 * multi-target spec renders its own.
 */
function renderSections(spec: InstructionFileSpec, out: string): string[] {
  return Object.entries(spec.sections ?? {}).map(([name, content]) => {
    const text = renderBody(content, out);
    switch (spec.layout ?? "headed") {
      case "headed":
        return `## ${name.charAt(0).toUpperCase() + name.slice(1)}\n\n${text.trim()}`;
      case "verbatim":
        return text;
    }
  });
}

/**
 * The whole file body. Headed: `# heading`, then every block, one blank line
 * apart. Verbatim: the sections exactly as written, one newline apart, then any
 * generated block (commands, rules) after one blank line.
 */
function layoutBody(
  layout: InstructionFileSpec["layout"],
  heading: string,
  blocks: {
    readonly sections: readonly string[];
    readonly generated: readonly string[];
  },
): string {
  const { sections, generated } = blocks;
  switch (layout ?? "headed") {
    case "headed":
      return [`# ${heading}`, ...sections, ...generated].join("\n\n") + "\n";
    case "verbatim": {
      const text = sections.join("\n");
      if (generated.length === 0) return text;
      const lead = text.trimEnd();
      return [...(lead ? [lead] : []), ...generated].join("\n\n") + "\n";
    }
  }
}

/** The prose sections' errors, measured on their rendering at `out`. */
async function compileSectionsSection(
  spec: InstructionFileSpec,
  basePath: string,
  out: string,
  maxSectionLines?: number,
): Promise<CompileError[]> {
  if (!spec.sections) return [];
  const errors: CompileError[] = [];
  for (const [name, content] of Object.entries(spec.sections)) {
    // #4: reject reserved section keys that clash with structured fields
    if (RESERVED_SECTION_KEYS.has(name)) {
      errors.push({
        type: "reserved-section-key",
        message: `Section key "${name}" is reserved — use the dedicated \`${name}\` field on the spec instead.`,
      });
    }
    if (typeof content !== "string")
      errors.push(...(await validateRefs(content, basePath)));
    errors.push(
      ...layoutSectionErrors(
        spec.layout,
        { name, text: renderBody(content, out) },
        maxSectionLines,
      ),
    );
  }
  return errors;
}

function compileKeyFilesSection(
  spec: InstructionFileSpec,
  basePath: string,
): SectionResult {
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- keyFiles is deprecated, not removed: it still compiles until the next major
  const keyFiles = spec.keyFiles;
  if (!keyFiles) return { lines: [], errors: [] };
  const errors: CompileError[] = [];
  for (const [filePath, desc] of Object.entries(keyFiles)) {
    const err = validateFileRef(filePath, basePath);
    if (err) errors.push(err);
    if (desc.length > DEFAULT_MAX_KEYFILE_CHARS) {
      errors.push({
        type: "section-too-long",
        message: `Key file "${filePath}" has a ${String(desc.length)}-character description (max ${String(DEFAULT_MAX_KEYFILE_CHARS)}). A key-files entry is a pointer; move the reasoning into that file's own header comment, where a reader meets it on opening the file.`,
      });
    }
  }
  // The one renderer the `deprecated-key-files` rule measures with, so the
  // size a finding reports is the size of what this emits.
  return { lines: [renderKeyFiles(keyFiles)], errors };
}

function compileCommandsSection(
  spec: InstructionFileSpec,
  basePath: string,
): SectionResult {
  if (!spec.commands) return { lines: [], errors: [] };
  const lines = ["## Commands", ""];
  const errors: CompileError[] = [];
  for (const [command, desc] of Object.entries(spec.commands)) {
    lines.push(`- \`${command}\` — ${desc}`);
    const err = validateCommandRef(command, basePath);
    if (err) errors.push(err);
  }
  return { lines: [lines.join("\n")], errors };
}

/**
 * Why a rule is NOT verified at all, checking three levels, or null to verify:
 * 1. Per-rule: enforce("...", "...", { verify: false })
 * 2. Global: options.verifyLinters === false
 * 3. Per-linter: options.linterModes[linterName] === false
 */
function skipVerificationReason(
  rule: Readonly<{ linterRule: string; verify: boolean }>,
  options: Readonly<LinterVerifyOptions>,
): UnverifiedReason | null {
  if (!rule.verify) return "verify-false";
  if (options.verifyLinters === false) return "verification-off";
  const linterName = extractLinterName(rule.linterRule);
  const linterMode = options.linterModes?.[linterName];
  if (linterMode === false) return "linter-off";
  return null;
}

/**
 * A rule's `details` must land somewhere: the file exists (the same check as
 * every `file()`), and its anchor, if any, is a heading or an explicit id in
 * that file. A short rule whose long text 404s is the rule deleted, with a
 * link standing where it was.
 */
function validateRuleDetails(
  details: RuleDetails,
  basePath: string,
): readonly CompileError[] {
  const missing = validateFileRef(details.file.path, basePath);
  if (missing) return [missing];
  if (details.anchor === undefined) return [];
  const text = readFileSync(resolve(basePath, details.file.path), "utf-8");
  if (markdownAnchors(text).has(details.anchor)) return [];
  return [
    {
      type: "stale-ref",
      message: `Anchor "#${details.anchor}" not found in "${details.file.path}" (no heading slugs to it and no <a id> defines it)`,
      path: `${details.file.path}#${details.anchor}`,
    },
  ];
}

/** The compile options that decide how an `enforce()` reference is verified. */
type LinterVerifyOptions = Pick<
  CompileInstructionFileOptions,
  "verifyLinters" | "linterModes" | "catalogOnly" | "linters"
>;

interface RulesSectionResult {
  /** The Rules section as it reads in the file at `out` (its links resolve from there). */
  render: (out: string) => string[];
  errors: CompileError[];
  linterResults: LinterCheckResult[];
  enforceVerdicts: EnforceVerdictEntry[];
}

/** What verifying one `enforce()` reference produced. */
interface EnforceCheck {
  readonly verdict: EnforceVerdict;
  /** Absent when verification was switched off for this reference. */
  readonly result?: LinterCheckResult;
  readonly error?: CompileError;
}

/** The compile error a checked reference earns, if any: decided by `enforceGate`, as lint decides it. */
function enforceError(
  ref: string,
  result: Readonly<LinterCheckResult>,
  basePath: string,
): CompileError | undefined {
  const gate = enforceGate(ref, result, basePath);
  return gate.kind === "fail"
    ? { type: "invalid-rule", message: gate.message, path: ref }
    : undefined;
}

/** Verify one `enforce()` reference: its verdict, check result and any error. */
function verifyEnforce(
  rule: Readonly<{ linterRule: string; verify: boolean }>,
  basePath: string,
  options: Readonly<LinterVerifyOptions>,
): EnforceCheck {
  const skipped = skipVerificationReason(rule, options);
  if (skipped !== null) {
    return { verdict: { kind: "unverified", reason: skipped } };
  }
  const linterMode = options.linterModes?.[extractLinterName(rule.linterRule)];
  const catalogOnly =
    options.catalogOnly === true || linterMode === "catalog-only";
  const result = checkLinterRule(rule.linterRule, basePath, {
    catalogOnly,
    linters: options.linters,
  });
  const verdict = verdictFromResult(result);
  // catalog-only never reads the config, so "unknown" there has a known cause.
  const explained: EnforceVerdict =
    catalogOnly &&
    verdict.kind === "unverified" &&
    verdict.reason === "enabled-unknown"
      ? { kind: "unverified", reason: "config-not-read" }
      : verdict;
  return {
    verdict: explained,
    result,
    error: enforceError(rule.linterRule, result, basePath),
  };
}

function compileRulesSection(
  spec: InstructionFileSpec,
  basePath: string,
  options: CompileInstructionFileOptions,
): RulesSectionResult {
  const ruleEntries = Object.entries(spec.rules);
  if (ruleEntries.length === 0) {
    return {
      render: () => [],
      errors: [],
      linterResults: [],
      enforceVerdicts: [],
    };
  }
  // Verify FIRST, render second: the marker an `enforce()` gets is the
  // verdict's, so rendering cannot run ahead of verification (#351). Verified
  // once; rendered once per output file, since links depend on where it sits.
  const verified = ruleEntries.map(([id, rule]) => {
    if (rule._kind !== "enforce") return { id, rule };
    const check = verifyEnforce(rule, basePath, options);
    return { id, rule, check: { ref: rule.linterRule, ...check } };
  });
  const checks = verified.flatMap((r) => (r.check ? [r.check] : []));
  return {
    render: (out) => [
      [
        "## Rules",
        ...verified.flatMap((r) => [
          "",
          compileRule(r.id, r.rule, out, r.check?.verdict),
        ]),
      ].join("\n"),
    ],
    errors: [
      ...checks.flatMap((c) => (c.error ? [c.error] : [])),
      ...ruleEntries.flatMap(([, rule]) =>
        rule._kind !== "guard" && rule.details
          ? validateRuleDetails(rule.details, basePath)
          : [],
      ),
    ],
    linterResults: checks.flatMap((c) => (c.result ? [c.result] : [])),
    enforceVerdicts: checks.map((c) => ({ ref: c.ref, verdict: c.verdict })),
  };
}

// ---------------------------------------------------------------------------
// compileInstructionFile
// ---------------------------------------------------------------------------

/** The spec must be named after its primary target: `<target>.spec.ts`. */
function specNameErrors(
  specFile: string,
  target: string,
): readonly CompileError[] {
  if (!specFile.endsWith(".spec.ts")) {
    return [
      {
        type: "spec-name-mismatch",
        message: `Spec file "${specFile}" must end with .spec.ts`,
      },
    ];
  }
  if (basename(specFile, ".spec.ts") === target) return [];
  return [
    {
      type: "spec-name-mismatch",
      message: `Spec file "${specFile}" doesn't match target "${target}". Expected "${target}.spec.ts".`,
    },
  ];
}

/** More rules than `maxRules` allows is an error. */
function ruleCountErrors(
  spec: InstructionFileSpec,
  maxRules: number | undefined,
): readonly CompileError[] {
  const ruleCount = Object.keys(spec.rules).length;
  if (!maxRules || ruleCount <= maxRules) return [];
  return [
    {
      type: "invalid-rule",
      message: `${String(ruleCount)} rules exceeds maxRules limit of ${String(maxRules)}. Split into subdirectory specs.`,
    },
  ];
}

/**
 * The target a spec with no `target` compiles to: the instruction file its own
 * name spells when the dialect recognizes it (`AGENTS.md.spec.ts` is AGENTS.md
 * even when another declared harness's file comes first), else the dialect's
 * first target.
 */
function defaultTarget(
  options: Readonly<CompileInstructionFileOptions>,
): string {
  const recognized = options.dialect?.instructionTargets ?? [];
  const named = options.specFile && basename(options.specFile, ".spec.ts");
  if (named && recognized.includes(named)) return named;
  return recognized[0] ?? DEFAULT_TARGET;
}

/**
 * Compile a InstructionFileSpec into markdown.
 *
 * Returns the compiled markdown, validation errors, and linter check results.
 * The markdown is generated even if there are errors (with warnings).
 */
// The instruction-file renderer is format-neutral: it emits plain markdown (h1
// from the dialect's instructionTargets, prose/Key-Files/Commands/Rules sections,
// and the trailing integrity-hash comment). That is exactly the AGENTS.md shape
// (no frontmatter), so Codex/OpenCode reuse it unchanged — only the h1 target
// differs, which already comes from the injected dialect. Nothing here is
// CC-only, so there is no per-dialect branch to gate.
export async function compileInstructionFile(
  spec: InstructionFileSpec,
  options: Readonly<CompileInstructionFileOptions>,
): Promise<CompileInstructionFileResult> {
  const targets = spec.target ?? defaultTarget(options);
  const target = Array.isArray(targets) ? targets[0] : targets;
  const basePath = options.basePath;
  const specFile = options.specFile ?? `${target}.spec.ts`;
  const errors: CompileError[] = [
    ...specNameErrors(specFile, target),
    ...ruleCountErrors(spec, options.maxRules),
  ];

  // Per-spec maxSectionLines takes precedence, then compile options
  const maxSectionLines = spec.maxSectionLines ?? options.maxSectionLines;
  const out = compiledPathOf(specFile);
  const proseErrors = await compileSectionsSection(
    spec,
    basePath,
    out,
    maxSectionLines,
  );
  const keyFiles = compileKeyFilesSection(spec, basePath);
  const commands = compileCommandsSection(spec, basePath);
  const rules = compileRulesSection(spec, basePath, options);
  errors.push(
    ...proseErrors,
    ...keyFiles.errors,
    ...commands.errors,
    ...rules.errors,
  );

  // The file at `at`, headed `heading`. Every link in it is written from
  // `at`'s own directory, so each target is rendered for its own path.
  const bodyAt = (heading: string, at: string): string =>
    layoutBody(spec.layout, heading, {
      sections: renderSections(spec, at),
      generated: [...keyFiles.lines, ...commands.lines, ...rules.render(at)],
    });
  const body = bodyAt(target, out);
  const tokens = estimateTokens(body);

  // Per-spec maxTokens takes precedence, then compile options. An explicit
  // ceiling is an error at any `compile-budget` severity, as it always was:
  // the author typed a number and asked for it to hold.
  const maxTokens = spec.maxTokens ?? options.maxTokens;
  if (maxTokens && tokens > maxTokens) {
    errors.push({
      type: "budget-exceeded",
      message: `Compiled output is ~${String(tokens)} tokens, exceeding maxTokens limit of ${String(maxTokens)}. Trim prose sections, split into multiple specs, or raise maxTokens.`,
    });
  }

  const markdown = addHash(body, specFile);
  const allTargets = Array.isArray(targets) ? targets : [targets];
  const severity = options.budgetSeverity ?? "warn";
  const budgetFindings =
    severity === false
      ? []
      : [
          ...checkContentBudgets(
            {
              spec,
              renderedSections: Object.fromEntries(
                Object.entries(spec.sections ?? {}).map(([name, content]) => [
                  name,
                  renderBody(content, out),
                ]),
              ),
              renderedRules: rules.render(out).join("\n\n"),
            },
            specFile,
            resolveBudgetLimits(options, severity),
          ),
        ];
  return {
    markdown,
    // The SAME objects as `budgetFindings`, so `lint` can tell them apart by
    // identity.
    errors: severity === "error" ? [...errors, ...budgetFindings] : errors,
    warnings: severity === "warn" ? budgetFindings : [],
    budgetFindings,
    linterResults: rules.linterResults,
    enforceVerdicts: rules.enforceVerdicts,
    tokens,
    targets: allTargets,
    outputs: allTargets.map((t, i) => {
      if (i === 0) return { path: out, markdown };
      const path = targetBeside(out, t);
      return { path, markdown: addHash(bodyAt(t, path), specFile) };
    }),
  };
}

// ---------------------------------------------------------------------------
// Compile SKILL.md spec → markdown
// ---------------------------------------------------------------------------

function renderBody(
  body: string | readonly InstructionFragment[],
  out: string,
): string {
  if (typeof body === "string") return body;
  return body.map((f) => renderFragment(f, out)).join("");
}

/** Derive the `argument-hint` frontmatter value from typed inputs. */
function renderArgumentHint(inputs: readonly SkillInput[]): string {
  return inputs
    .map((i) => (i.required === false ? `[<${i.name}>]` : `<${i.name}>`))
    .join(" ");
}

/** Render the `## Arguments` section from typed inputs. */
function renderArguments(inputs: readonly SkillInput[]): string {
  const lines = ["## Arguments", ""];
  inputs.forEach((i, idx) => {
    const opt = i.required === false ? " _(optional)_" : "";
    lines.push(`- \`$${String(idx + 1)}\` **${i.name}**${opt} — ${i.hint}`);
  });
  return lines.join("\n");
}

/** The human prose + machine-readable marker for a gate. */
function renderGate(
  gate: Gate,
  retry?: number,
): { prose: string; marker: string } {
  if (gate._ref === "cmd") {
    const r = retry && retry > 1 ? ` retry:${String(retry)}` : "";
    const proseR = retry && retry > 1 ? ` (retry up to ${String(retry)}×)` : "";
    return {
      prose: `**Gate** — run \`${gate.command}\`${proseR}; do not proceed until it passes.`,
      marker: `<!-- vigiles:gate "${gate.command}"${r} -->`,
    };
  }
  if (gate._ref === "role") {
    const proseR = retry && retry > 1 ? ` (retry up to ${String(retry)}×)` : "";
    const r = retry && retry > 1 ? ` retry:${String(retry)}` : "";
    return {
      prose: `**Gate** — run the project's ${gate.role} command${proseR}; do not proceed until it passes.`,
      marker: `<!-- vigiles:gate role:${gate.role}${r} -->`,
    };
  }
  return {
    prose: `**Gate** — \`${gate.path}\` must exist before proceeding.`,
    marker: `<!-- vigiles:gate file:${gate.path} -->`,
  };
}

/** Render the `## Steps` checklist with a gate per step. */
function renderSteps(steps: readonly SkillStep[], out: string): string {
  const lines = ["## Steps", ""];
  steps.forEach((s, idx) => {
    lines.push(`### Step ${String(idx + 1)}`, "");
    lines.push(renderBody(s.do, out).trim(), "");
    if (s.gate) {
      const g = renderGate(s.gate, s.retry);
      lines.push(g.prose, "", g.marker, "");
    }
  });
  return lines.join("\n").trimEnd();
}

/** Render the `## Result` postcondition gate. */
function renderResult(result: Gate): string {
  let target: string;
  let marker: string;
  if (result._ref === "cmd") {
    target = `\`${result.command}\` passes`;
    marker = `<!-- vigiles:result "${result.command}" -->`;
  } else if (result._ref === "role") {
    target = `the project's ${result.role} command passes`;
    marker = `<!-- vigiles:result role:${result.role} -->`;
  } else {
    target = `\`${result.path}\` exists`;
    marker = `<!-- vigiles:result file:${result.path} -->`;
  }
  return [
    "## Result",
    "",
    `This skill is complete when ${target}.`,
    "",
    marker,
  ].join("\n");
}

/** Gather every reference a skill carries that needs author-time verification. */
function collectSkillRefs(spec: SkillSpec): InstructionFragment[] {
  const refs: InstructionFragment[] = [];
  if (Array.isArray(spec.body)) refs.push(...spec.body);
  for (const s of spec.steps ?? []) {
    if (Array.isArray(s.do)) refs.push(...s.do);
    // Role gates resolve per host project at run time — nothing to verify here.
    if (s.gate && s.gate._ref !== "role") refs.push(s.gate);
  }
  if (spec.postcondition && spec.postcondition._ref !== "role")
    refs.push(spec.postcondition);
  return refs;
}

/**
 * Build the SKILL.md YAML frontmatter block under the harness's frontmatter
 * profile. The `"minimal"` profile (Codex/OpenCode) emits ONLY name +
 * description; `"claude-code"` adds the CC-only keys (disable-model-invocation,
 * argument-hint, tools). Default is `"claude-code"` so callers that pass no
 * dialect get byte-identical output to before.
 */
/**
 * A frontmatter scalar, quoted only when leaving it bare would not survive YAML.
 *
 * 🔴 WHY THIS EXISTS. `description: ${spec.description}` interpolated the value
 * raw, so a description containing a colon-space — `"…измеряет, где замер врёт:
 * неаналоги в выборке"` — emitted frontmatter that is not valid YAML. Measured
 * 2026-08-19 on two real skills: right after `vigiles compile`, `skillContract()`
 * reported `malformed: true` and `declared: []`. The file LOOKS like it declares
 * `allowed-tools`; a strict parser reads nothing, so the skill silently inherits
 * every tool the session grants.
 *
 * That is the exact defect `frontmatter-valid` exists to report — i.e. the
 * blessed path produced the thing the product hunts for. Worse, it PUNISHED the
 * fix: a human who quoted the value by hand got a hash mismatch on the next lint
 * ("manually edited after compilation"), and recompiling silently reverted them.
 *
 * The test is a ROUND TRIP rather than a list of dangerous characters: emit it,
 * read it back with the same loader the linter uses, and quote only if what comes
 * back is not the string that went in. Consequences of that choice:
 *   - a value that was already safe is emitted byte-identically, so no existing
 *     compiled file churns and no integrity hash moves;
 *   - the set of "dangerous" inputs never has to be enumerated or maintained —
 *     YAML itself decides, so `#`, `[`, `&`, `*`, leading/trailing space, `yes`,
 *     `null` and everything else are covered without being listed.
 */
function yamlScalar(value: string): string {
  try {
    const parsed = yaml.load(`v: ${value}`);
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      (parsed as Record<string, unknown>).v === value
    ) {
      return value;
    }
  } catch {
    // Did not parse at all — definitively needs quoting.
  }
  // A JSON string IS a YAML double-quoted scalar, escaping included.
  return JSON.stringify(value);
}

/**
 * Render a SKILL.md frontmatter block, emitting a key iff `keys` holds it.
 *
 * 🔴 ONE CODE PATH, NOT A PROFILE BRANCH. This used to take a
 * `SkillFrontmatterProfile` (`"claude-code" | "minimal"`) and wrap five `push`
 * calls in `if (profile === "claude-code")`. The branch was never about a
 * harness: it was about which keys the reader on the other end parses, which is
 * exactly what a key set says. A harness that reads four of the seven now gets
 * four, instead of falling into whichever of two buckets someone picked for it.
 */
/**
 * The frontmatter lines that say WHERE a skill runs, in render order: `context`,
 * then the subagent type and the model a fork starts (`agent`, `model`, #401).
 * Only keys the dialect reads (`emits`) and the spec sets.
 */
function executionFrontmatter(
  spec: SkillSpec,
  emits: (key: string) => boolean,
): readonly string[] {
  const set: readonly (readonly [string, string | undefined])[] = [
    ["context", spec.context],
    ["agent", spec.agent === undefined ? undefined : yamlScalar(spec.agent)],
    ["model", spec.model === undefined ? undefined : yamlScalar(spec.model)],
  ];
  return set.flatMap(([key, value]) =>
    emits(key) && value !== undefined ? [`${key}: ${value}`] : [],
  );
}

function renderSkillFrontmatter(
  spec: SkillSpec,
  keys: readonly string[] = RENDERABLE_SKILL_FRONTMATTER_KEYS,
): string {
  const emits = (key: string): boolean => keys.includes(key);
  const fm = ["---"];
  if (emits("name")) fm.push(`name: ${yamlScalar(spec.name)}`);
  if (emits("description")) {
    fm.push(`description: ${yamlScalar(spec.description)}`);
  }
  if (
    emits("disable-model-invocation") &&
    spec.disableModelInvocation !== undefined
  ) {
    fm.push(`disable-model-invocation: ${String(spec.disableModelInvocation)}`);
  }
  fm.push(...executionFrontmatter(spec, emits));
  const argHint =
    spec.inputs && spec.inputs.length > 0
      ? renderArgumentHint(spec.inputs)
      : spec.argumentHint;
  if (emits("argument-hint") && argHint) {
    fm.push(`argument-hint: ${yamlScalar(argHint)}`);
  }
  if (emits("allowed-tools") && spec.tools && spec.tools.length > 0) {
    // A Claude Code SKILL declares its tool contract under `allowed-tools`
    // (NOT `tools:` — that's the SUBAGENT key), as a real YAML sequence. Flow
    // style keeps it one line while parsing as a list, not a single comma
    // scalar. Previously this emitted `tools: a, b` — the wrong key AND an
    // ambiguous scalar, so the restriction was lost on the CC round-trip. (#107)
    fm.push(`allowed-tools: [${spec.tools.join(", ")}]`);
  }
  if (
    emits("disallowed-tools") &&
    spec.disallowedTools &&
    spec.disallowedTools.length > 0
  ) {
    // 🔴 `disallowed-tools`, HYPHENATED — that is a skill's fence. A subagent's
    // key is `disallowedTools:` (camelCase) and a different reader parses it, so
    // writing the agent spelling here emits a key nothing looks at: inert, and
    // inert in the direction that reads as protection. Same class as the #107
    // defect two lines up, where `tools:` on a skill silently lost the contract.
    fm.push(`disallowed-tools: [${spec.disallowedTools.join(", ")}]`);
  }
  fm.push("---");
  return fm.join("\n");
}

/**
 * Compose the body: Arguments, then the knowledge body (reference prose), then
 * the gated Steps, then the Result. body + steps compose — a skill can carry
 * both a rich reference body and a verified procedure.
 */
function renderSkillSections(spec: SkillSpec, out: string): string {
  const sections: string[] = [];
  if (spec.inputs && spec.inputs.length > 0) {
    sections.push(renderArguments(spec.inputs));
  }
  if (spec.body !== undefined) sections.push(renderBody(spec.body, out).trim());
  if (spec.steps && spec.steps.length > 0) {
    sections.push(renderSteps(spec.steps, out));
  }
  if (spec.postcondition) sections.push(renderResult(spec.postcondition));
  // A forked skill (context: fork) runs as a subagent, so it may carry the SAME
  // typed Result outcome — reuse the subagent renderer (one-renderer-no-drift).
  if (spec.output) sections.push(renderOutputContract(spec.output));
  return sections.join("\n\n");
}

const DEFAULT_MAX_INLINE_CODE_LINES = 20;

/**
 * Flag inline fenced code blocks longer than `max` lines (0 = disabled). These
 * are WARNINGS, not errors: a big inline code block is an authoring smell worth
 * surfacing ("extract it to a file"), but it never breaks the harness — and a
 * faithful adoption of an existing skill/subagent (`init`) must still compile.
 * Callers route the result into a result's `warnings` channel, never `errors`.
 */
function checkInlineCode(markdown: string, max: number): CompileError[] {
  if (max <= 0) return [];
  const warns: CompileError[] = [];
  const lines = markdown.split("\n");
  let start = -1;
  let lang = "";
  for (let i = 0; i < lines.length; i++) {
    const m = /^```(\w*)/.exec(lines[i].trim());
    if (!m) continue;
    if (start === -1) {
      start = i;
      lang = m[1];
    } else {
      const len = i - start - 1;
      if (len > max) {
        warns.push({
          type: "inline-code-too-long",
          message: `Inline ${lang || "code"} block is ${String(len)} lines (max ${String(max)}); consider extracting it to a file and referencing it with file().`,
        });
      }
      start = -1;
      lang = "";
    }
  }
  return warns;
}

export interface CompileSkillResult {
  /**
   * The stamped artifact — present ONLY when `errors` is empty. `null` is what
   * makes a failed compile unwritable: `writeArtifact` accepts nothing else.
   */
  artifact: StampedMarkdown | null;
  markdown: string;
  errors: CompileError[];
  /** Non-blocking advisories (e.g. an over-long inline code block). */
  warnings: CompileError[];
  /**
   * The companion agent of a skill that declares `access`, or null. Its
   * `artifact` is null exactly when the skill's is: the pair is written whole
   * or not at all.
   */
  companion: CompiledCompanion | null;
}

/** The fence agent compiled beside a skill that declares `access`. */
export interface CompiledCompanion {
  /** Repo-relative path the harness's lowering chose. */
  readonly path: string;
  readonly markdown: string;
  readonly artifact: StampedMarkdown | null;
}

interface FenceOutcome {
  readonly spec: SkillSpec;
  readonly errors: readonly CompileError[];
  readonly companion: CompiledCompanion | null;
}

/**
 * Lower a skill's `access` through the harness port (see ./skill-fence.ts). Runs
 * BEFORE every other skill check, so those checks see the fields the fence set
 * (`context`, `agent`) rather than the author's absent ones.
 */
async function fenceFor(
  spec: SkillSpec,
  options: SkillCompileOptions,
  specFile: string,
): Promise<FenceOutcome> {
  const plan = planSkillFence(spec, options.fence);
  switch (plan.kind) {
    case "none":
      return { spec, errors: [], companion: null };
    case "refused":
      return {
        spec,
        errors: plan.messages.map((message) => ({
          type: "skill-fence",
          message,
        })),
        companion: null,
      };
    case "fenced":
      return compileCompanion(plan, options, specFile);
    default:
      return assertNever(plan);
  }
}

const NO_DIALECT: Readonly<CompileError> = {
  type: "skill-fence",
  message:
    "A fenced skill needs the harness dialect to check its companion's tools.",
};

async function compileCompanion(
  plan: Extract<SkillFencePlan, { kind: "fenced" }>,
  options: SkillCompileOptions,
  specFile: string,
): Promise<FenceOutcome> {
  const { dialect, basePath } = options;
  if (dialect === undefined) {
    return { spec: plan.spec, errors: [NO_DIALECT], companion: null };
  }
  const r = await compileAgent(plan.companion, { basePath, specFile, dialect });
  return {
    spec: plan.spec,
    errors: r.errors.map((e) => ({
      ...e,
      message: `fence agent ${plan.companionPath}: ${e.message}`,
    })),
    companion: {
      path: plan.companionPath,
      markdown: r.markdown,
      artifact: r.artifact,
    },
  };
}

/** What {@link compileSkill} takes besides the spec. */
type SkillCompileOptions = Readonly<{
  /** The repo root every reference resolves against. Required: no cwd fallback. */
  readonly basePath: string;
  specFile?: string;
  /** The harness dialect — supplies `skillFrontmatterKeys`. Omitting it emits
   *  every key the compiler can render, so existing callers are unchanged. */
  dialect?: HarnessDialect;
  /**
   * What the composition root found for a skill's fence (harness ports,
   * readers of the file, agents on disk). Omitted, a skill that declares
   * `access` is refused, never compiled without its fence.
   */
  fence?: SkillFenceContext;
  /**
   * The spec compiles to a file the resolved harness reads, so it must declare
   * `purity` ({@link purityContractErrors}). Off for a library caller.
   */
  requirePurity?: boolean;
  /**
   * The scan's trifecta detectors, so a declared `pure`/`bounded` skill that
   * leaves the trifecta standing is refused. Absent, that check is skipped.
   */
  trifecta?: TrifectaDetectors;
}>;

/** What the purity contract needs from a compile call. */
type PurityOptions = Readonly<{
  requirePurity?: boolean;
  dialect?: HarnessDialect;
  trifecta?: TrifectaDetectors;
}>;

/**
 * The purity contract's refusals: a unit compiled to a file must declare
 * `purity`, and a declared `pure`/`bounded` level must not leave the
 * trifecta standing (src/core/purity-contract.ts). Both read the dialect, so
 * a caller without one is not checked, like the purity floor; the trifecta
 * half also needs the injected detectors.
 */
function purityContractErrors(
  unit: PurityUnit,
  purity: AuthoredPurity | undefined,
  options: PurityOptions,
): readonly CompileError[] {
  const { dialect, trifecta } = options;
  if (dialect === undefined) return [];
  const context = { dialect, detectors: trifecta };
  if (purity === undefined) {
    return options.requirePurity === true
      ? [
          {
            type: "purity-required",
            message: purityRequiredMessage(unit, context),
          },
        ]
      : [];
  }
  const why = purityTrifectaRefusal(unit, purity, context);
  return why === null ? [] : [{ type: "purity-trifecta", message: why }];
}

/**
 * Which tool pool a skill runs with, in the order the scan decides it: a
 * user-invoked skill is never graded, then the fence compile wrote, then a
 * fork into an agent compile does not write; a fork naming no agent is inline.
 */
function runsOf(spec: SkillSpec, fenced: boolean): SkillRuns {
  if (spec.disableModelInvocation === true) return { kind: "user-invoked" };
  if (fenced) return { kind: "fenced" };
  return spec.context === "fork" && spec.agent !== undefined
    ? { kind: "fork-unread", agent: spec.agent }
    : { kind: "inline" };
}

/** A skill, as the purity contract reads it. */
function skillRuns(spec: SkillSpec, fenced: boolean): PurityUnit {
  return {
    kind: "skill",
    tools: spec.tools,
    disallowedTools: spec.disallowedTools,
    runs: runsOf(spec, fenced),
  };
}

/**
 * Fields that mean something only for a FORKED skill, reported when the skill is
 * inline. `output`: an inline skill has no call→return boundary, so a typed
 * outcome there is a category error (see research/spec-syntax-and-railway-scope.md).
 * `agent`: the subagent type a fork starts — inline, no subagent starts (#401).
 * `model` is NOT here: inline it sets the turn's model, which is a real meaning.
 */
function forkOnlyErrors(spec: SkillSpec): readonly CompileError[] {
  if (spec.context === "fork") return [];
  const output: readonly CompileError[] = spec.output
    ? [
        {
          type: "output-without-fork",
          message:
            'A skill `output` (result() contract) requires `context: "fork"` — an ' +
            "inline skill has no return value to type. Add context:'fork' to run it " +
            "as a subagent, or drop `output`.",
        },
      ]
    : [];
  const agent: readonly CompileError[] =
    spec.agent === undefined
      ? []
      : [
          {
            type: "agent-without-fork",
            message:
              `A skill \`agent\` ("${spec.agent}") requires \`context: "fork"\` — it ` +
              "names the subagent a forked skill starts, and an inline skill starts " +
              "none. Add context:'fork', or drop `agent`.",
          },
        ];
  return [...output, ...agent];
}

/**
 * Compile a SkillSpec into SKILL.md markdown with YAML frontmatter.
 */
export async function compileSkill(
  authored: SkillSpec,
  options: SkillCompileOptions,
): Promise<CompileSkillResult> {
  // 🔴 NORMALISE FIRST, before anything reads the spec. `compileSkill` accepts a
  // `SkillSpec` STRUCTURALLY, so a caller can hand us `{ _specType: "skill", …,
  // result: cmd(…) }` without ever touching `experimental_skill()`. Both readers
  // below (`collectSkillRefs`, `renderSkillSections`) look only at
  // `postcondition`, so without this line such a spec loses its `## Result`
  // section AND its reference verification, silently. Doing it here rather than
  // in the readers means a reader added later cannot reintroduce the gap.
  const specFile = options.specFile ?? "SKILL.md.spec.ts";
  const fence = await fenceFor(
    foldLegacyPostcondition(authored),
    options,
    specFile,
  );
  const spec = fence.spec;
  const basePath = options.basePath;
  const frontmatterKeys =
    options.dialect?.skillFrontmatterKeys ?? RENDERABLE_SKILL_FRONTMATTER_KEYS;
  const errors: CompileError[] = [
    // The AUTHORED purity: a fence moves it onto the companion agent.
    ...purityContractErrors(
      skillRuns(spec, fence.companion !== null),
      authored.purity,
      options,
    ),
    ...fence.errors,
  ];

  // Verify spec file naming
  if (!specFile.endsWith(".spec.ts")) {
    errors.push({
      type: "spec-name-mismatch",
      message: `Spec file "${specFile}" must end with .spec.ts`,
    });
  } else {
    const baseName = basename(specFile, ".spec.ts");
    if (!/\.md$/i.test(baseName)) {
      errors.push({
        type: "spec-name-mismatch",
        message: `Spec file "${specFile}" should be named <output>.spec.ts (e.g., SKILL.md.spec.ts)`,
      });
    }
  }

  errors.push(...(await validateRefs(collectSkillRefs(spec), basePath)));

  errors.push(...forkOnlyErrors(spec), ...wildcardToolsErrors(spec.tools));

  // effect() is a SUBAGENT primitive. A deterministic effect REGION needs a
  // structural call→return bracket to scope it; a default skill is spliced into
  // the main conversation and has none (the dogfood that proved the model-emitted
  // boundary is fragile — research/effect-boundary-design.md). A skill bounds its
  // effects with a `purity` floor and promotes to `context:'fork'` (a subagent)
  // when it must mutate.
  if (
    collectSkillRefs(spec).some(
      (f) => typeof f !== "string" && f._ref === "effect",
    )
  ) {
    errors.push({
      type: "effect-in-skill",
      message:
        "effect() is a subagent primitive — a skill has no call→return boundary to " +
        "scope an effect region. Declare a `purity` floor on the skill and use " +
        "context:'fork' to run it as a subagent when it must mutate.",
    });
  }

  // purity floor check — the dialect is optional (callers that don't pass one
  // skip the check rather than crash; the CLI always passes it). An absent
  // tools list inherits ALL tools, so it's checked as the "*" wildcard (a
  // violation at the pure/bounded floors), never as the empty set.
  if (
    spec.purity &&
    spec.purity !== "dangerously-unrestricted" &&
    options.dialect
  ) {
    for (const v of purityViolations(
      spec.tools ?? ["*"],
      options.dialect,
      spec.purity,
    )) {
      errors.push({ type: "purity-violation", message: v.message });
    }
  }

  // A fence entry that is a close typo of a real tool blocks NOTHING while reading
  // as protection — the same high-precision check a subagent's `disallowedTools`
  // gets. Skipped without a dialect, like the purity check above, because the tool
  // catalog is what a typo is measured against.
  if (spec.disallowedTools && options.dialect) {
    for (const issue of disallowedToolIssues(
      spec.disallowedTools,
      options.dialect,
    )) {
      errors.push({ type: UNKNOWN_TOOL, message: issue.message });
    }
  }

  const sections = renderSkillSections(spec, compiledPathOf(specFile));
  // Over-long inline code blocks are WARNINGS, not errors — they don't block
  // compilation (so adoption always compiles), just nudge toward file().
  const warnings = checkInlineCode(
    sections,
    spec.maxInlineCodeLines ?? DEFAULT_MAX_INLINE_CODE_LINES,
  );

  const marker = purityMarker(spec.purity);
  const content =
    renderSkillFrontmatter(spec, frontmatterKeys) +
    // ONE newline, not two: `placeIntegrityHeader` puts the stamp AFTER the
    // frontmatter and supplies its own blank line on each side, so a second one
    // here becomes two blank lines in the artifact — which `prettier --check`
    // rejects, and a freshly compiled artifact then cannot pass `npm run check`.
    // Fixed HERE rather than in the stamper: the hash is computed over this
    // content (compile.ts `seal`), so trimming inside `placeIntegrityHeader`
    // would hash one string and write another — measured, it broke integrity on
    // all three frontmatter-bearing artifacts.
    "\n" +
    (marker ? marker + "\n\n" : "") +
    sections.trim() +
    "\n";
  const sealed = seal(content, errors, specFile);
  const companion =
    fence.companion === null
      ? null
      : {
          ...fence.companion,
          artifact: sealed.artifact && fence.companion.artifact,
        };
  return { ...sealed, errors, warnings, companion };
}

// ---------------------------------------------------------------------------
// Compile a subagent spec → agents/<name>.md
// ---------------------------------------------------------------------------

// The subagent tool catalog (built-in / never-available / MCP shape) is the
// harness's format-axis vocabulary — it lives in the HarnessDialect port
// (src/core/dialect.ts), injected here, never hard-coded for one harness.
//
// SCOPE: compileAgent renders vigiles's experimental_agent() — a VERIFIED TOOL CONTRACT — to
// a Claude-Code-shaped subagent markdown file. Compiling that to Codex is a
// deliberate NON-GOAL, not a missing renderer: a Codex "subagent" is an
// [agents.<name>] TOML concurrency table (max_threads / max_depth), which is a
// runtime-orchestration knob, NOT a tool contract. The two models don't map, so
// vigiles does not emit a TOML [agents] block. The Codex dialect still verifies
// an experimental_agent()'s tool contract (its built-in catalog) — only the OUTPUT renderer
// is CC-only here. See research/codex-prototype-findings.md (gaps).

const UNKNOWN_TOOL: CompileError["type"] = "unknown-tool";

const WILDCARD_TOOLS_MESSAGE =
  'tools: ["*"] is not a valid tool list — a wildcard is the same as omitting `tools` (the unit inherits every tool). Omit the `tools` field, or list the tools by name.';

/**
 * A `tools: ["*"]` wildcard is not a contract. It would render the invalid
 * frontmatter `tools: *`, and its meaning is already spelled by omitting the
 * field (the unit inherits every tool), so it is refused rather than rendered.
 * Only a literal `*` entry counts: `tools: []` is a separate decision.
 */
function wildcardToolsErrors(
  tools: readonly string[] | undefined,
): readonly CompileError[] {
  return tools?.some((t) => t.trim() === "*")
    ? [{ type: UNKNOWN_TOOL, message: WILDCARD_TOOLS_MESSAGE }]
    : [];
}

/** Verify a subagent's allowed-tools contract — the rails are real tools. The
 * detection lives in the shared `verifyToolContract` detector (one-detector-no-
 * drift: compile + scan + the subagent-tool-contract lint rule call the same code). */
function validateAgentTools(
  tools: readonly string[],
  dialect: HarnessDialect,
): CompileError[] {
  // `authoringIssues` drops the `conditional` verdicts: `Agent`, `ExitPlanMode`
  // and the foreground-only built-ins are REAL tools, legitimate to declare, and
  // erroring on them is what made `tools: Agent, Read, Bash` — a worked example
  // in the vendor's own docs — fail to compile. Everything else stays an error,
  // because authoring your own spec is a closed world.
  // A spec-authored agent is compiled as a subagent definition.
  return authoringIssues(verifyToolContract(tools, dialect, "subagent")).map(
    (issue) => ({
      type: UNKNOWN_TOOL,
      message: issue.message,
    }),
  );
}

/** Build the subagent YAML frontmatter (name / description / model / tools). */
function renderAgentFrontmatter(spec: AgentSpec): string {
  // Same round-trip quoting as the skill renderer — a subagent description is
  // written just as freely and breaks its frontmatter the same way. See
  // {@link yamlScalar}.
  const fm = [
    "---",
    `name: ${yamlScalar(spec.name)}`,
    `description: ${yamlScalar(spec.description)}`,
  ];
  if (spec.model !== undefined) fm.push(`model: ${spec.model}`);
  if (spec.color !== undefined) fm.push(`color: ${spec.color}`);
  // An EMPTY list is rendered, not dropped: Claude Code reads `tools: []` as
  // "no tools" and a missing line as "every tool", so dropping it turned the
  // tightest contract into the loosest one. Skills differ: an empty
  // `allowed-tools` pre-approves nothing, which equals no line at all.
  if (spec.tools) {
    fm.push(
      spec.tools.length > 0 ? `tools: ${spec.tools.join(", ")}` : "tools: []",
    );
  }
  if (spec.disallowedTools && spec.disallowedTools.length > 0) {
    fm.push(`disallowedTools: ${spec.disallowedTools.join(", ")}`);
  }
  fm.push("---");
  return fm.join("\n");
}

/**
 * The `<!-- vigiles:purity:LEVEL -->` marker the runtime PreToolUse gate reads to
 * enforce a unit's declared purity floor against live tool calls (see
 * `decidePurityGate` / `parseAgentPurity`). Returns "" when no purity is
 * declared. The loud authoring word `dangerously-unrestricted` maps to the
 * neutral report/runtime level `unrestricted` (no constraint to enforce).
 */
function purityMarker(purity: AuthoredPurity | undefined): string {
  if (!purity) return "";
  const level = purity === "dangerously-unrestricted" ? "unrestricted" : purity;
  return purityMarkerFor(level);
}

/** Render the subagent's named `##` system-prompt sections (verified like CLAUDE.md). */
async function renderAgentSections(
  sections: Record<string, string | InstructionFragment[]>,
  basePath: string,
  out: string,
): Promise<SectionResult> {
  const lines: string[] = [];
  const errors: CompileError[] = [];
  for (const [name, content] of Object.entries(sections)) {
    if (name.toLowerCase() === "rules") {
      errors.push({
        type: "reserved-section-key",
        message: `Section key "${name}" is reserved — use the \`rules\` field instead.`,
      });
    }
    const heading = name.charAt(0).toUpperCase() + name.slice(1);
    if (typeof content === "string") {
      errors.push(...validateSectionContent(name, content));
      lines.push(`## ${heading}\n\n${content.trim()}`);
    } else {
      errors.push(...(await validateRefs(content, basePath)));
      const rendered = renderBody(content, out);
      errors.push(...validateSectionContent(name, rendered));
      lines.push(`## ${heading}\n\n${rendered.trim()}`);
    }
  }
  return { lines, errors };
}

/** Render a result-contract track shape as a compact `{ "f": type, … }` line. */
function renderShape(shape: Readonly<Record<string, OutputFieldType>>): string {
  const fields = Object.entries(shape)
    // An enum renders as the choice itself — `"verdict": "CUT" | "MERGE" | "KEEP"` — so
    // the fenced rail shows a worker the same permitted values the tool schema shows.
    .map(
      ([k, t]) =>
        `"${k}": ${typeof t === "string" ? t : t.map((v) => JSON.stringify(v)).join(" | ")}`,
    )
    .join(", ");
  return fields ? `{ ${fields} }` : "{}";
}

/**
 * Render the subagent's typed result contract — the `## Output contract` section
 * that turns a flat worker into a railway step: it must end its turn with a
 * `vigiles:ok` / `vigiles:err` block matching one of these shapes, so its
 * outcome is parseable (`parseAgentResult`) and testable (`experimental_assertAgentOk`).
 */
function renderOutputContract(contract: OutputContract): string {
  return [
    "## Output contract",
    "",
    "Finish your turn with exactly one fenced block — success or error — matching one of these shapes.",
    "",
    "On success:",
    "",
    "```vigiles:ok",
    renderShape(contract.ok),
    "```",
    "",
    "On error:",
    "",
    "```vigiles:err",
    renderShape(contract.err),
    "```",
  ].join("\n");
}

/**
 * Render the rules a subagent must follow as a `## Rules` section. Each
 * `enforce()` is verified the same way `compileInstructionFile` verifies it, so the
 * marker is the verdict's and a missing or switched-off rule is an error here
 * too (#351).
 */
function renderAgentRules(
  rules: Readonly<Record<string, Rule>>,
  basePath: string,
  out: string,
  verify: Readonly<LinterVerifyOptions>,
): { readonly text: string; readonly errors: readonly CompileError[] } {
  const rendered = Object.entries(rules).map(([id, rule]) => {
    if (rule._kind !== "enforce") return { text: compileRule(id, rule, out) };
    const check = verifyEnforce(rule, basePath, verify);
    return {
      text: compileRule(id, rule, out, check.verdict),
      error: check.error,
    };
  });
  return {
    text: ["## Rules", ...rendered.flatMap((r) => ["", r.text])].join("\n"),
    errors: rendered.flatMap((r) => ("error" in r && r.error ? [r.error] : [])),
  };
}

export interface CompileAgentResult {
  /**
   * The stamped artifact — present ONLY when `errors` is empty. `null` is what
   * makes a failed compile unwritable: `writeArtifact` accepts nothing else.
   */
  artifact: StampedMarkdown | null;
  markdown: string;
  errors: CompileError[];
  /** Non-blocking advisories (e.g. an over-long inline code block). */
  warnings: CompileError[];
}

/**
 * Compile an AgentSpec into a subagent markdown file with YAML frontmatter.
 * Verifies the tool contract and the body's references; the marks the body
 * carries (`vigiles:symbol`, file/cmd refs) are the same ones `lint` re-checks.
 */
export async function compileAgent(
  spec: AgentSpec,
  options: Readonly<
    {
      /** The repo root every reference resolves against. Required: no cwd fallback. */
      basePath: string;
      specFile?: string;
      /** The harness dialect to verify the tool contract against (required — the
       *  core defines no default dialect; the adapter/composition root injects it). */
      dialect: HarnessDialect;
      /** The spec compiles to a file the resolved harness reads, so it must declare `purity`. */
      requirePurity?: boolean;
      /** The scan's trifecta detectors; absent, a `bounded` agent's trifecta is not read. */
      trifecta?: TrifectaDetectors;
    } & LinterVerifyOptions
  >,
): Promise<CompileAgentResult> {
  const basePath = options.basePath;
  const specFile = options.specFile ?? "agent.md.spec.ts";
  const dialect = options.dialect;
  const errors: CompileError[] = [
    ...purityContractErrors(
      {
        kind: "agent",
        tools: spec.tools,
        disallowedTools: spec.disallowedTools,
      },
      spec.purity,
      options,
    ),
  ];

  if (!specFile.endsWith(".spec.ts")) {
    errors.push({
      type: "spec-name-mismatch",
      message: `Spec file "${specFile}" must end with .spec.ts`,
    });
  } else if (!/\.md$/i.test(basename(specFile, ".spec.ts"))) {
    errors.push({
      type: "spec-name-mismatch",
      message: `Spec file "${specFile}" should be named <output>.spec.ts (e.g., agents/reviewer.md.spec.ts)`,
    });
  }

  if (spec.tools) {
    errors.push(
      ...wildcardToolsErrors(spec.tools),
      ...validateAgentTools(spec.tools, dialect),
    );
  }
  if (spec.disallowedTools) {
    // A disallowedTools entry that's a close typo of a real tool blocks NOTHING —
    // the same high-precision detector scan + the disallowed-tools-contract rule use.
    for (const issue of disallowedToolIssues(spec.disallowedTools, dialect)) {
      errors.push({ type: UNKNOWN_TOOL, message: issue.message });
    }
  }
  if (spec.purity && spec.purity !== "dangerously-unrestricted") {
    // Enforce the declared purity floor against the tool contract. An absent
    // tools list inherits ALL tools, so it's checked as the "*" wildcard (a
    // violation at the pure/bounded floors), never as the empty set.
    for (const v of purityViolations(
      spec.tools ?? ["*"],
      dialect,
      spec.purity,
    )) {
      errors.push({ type: "purity-violation", message: v.message });
    }
  }
  if (Array.isArray(spec.body)) {
    errors.push(...(await validateRefs(spec.body, basePath)));
  }

  const out = compiledPathOf(specFile);
  const sections: string[] = [];
  if (spec.body !== undefined) sections.push(renderBody(spec.body, out).trim());
  if (spec.sections) {
    const result = await renderAgentSections(spec.sections, basePath, out);
    sections.push(...result.lines);
    errors.push(...result.errors);
  }
  if (spec.rules && Object.keys(spec.rules).length > 0) {
    const agentRules = renderAgentRules(spec.rules, basePath, out, options);
    sections.push(agentRules.text);
    errors.push(...agentRules.errors);
  }
  if (spec.output) sections.push(renderOutputContract(spec.output));
  const body = sections.join("\n\n");
  // Over-long inline code blocks are WARNINGS, not errors (see checkInlineCode).
  const warnings = checkInlineCode(body, DEFAULT_MAX_INLINE_CODE_LINES);

  const marker = purityMarker(spec.purity);
  const content =
    renderAgentFrontmatter(spec) +
    // ONE newline, not two: `placeIntegrityHeader` puts the stamp AFTER the
    // frontmatter and supplies its own blank line on each side, so a second one
    // here becomes two blank lines in the artifact — which `prettier --check`
    // rejects, and a freshly compiled artifact then cannot pass `npm run check`.
    // Fixed HERE rather than in the stamper: the hash is computed over this
    // content (compile.ts `seal`), so trimming inside `placeIntegrityHeader`
    // would hash one string and write another — measured, it broke integrity on
    // all three frontmatter-bearing artifacts.
    "\n" +
    (marker ? marker + "\n\n" : "") +
    body.trim() +
    "\n";
  return { ...seal(content, errors, specFile), errors, warnings };
}

// ---------------------------------------------------------------------------
// Compile a railway → an orchestrator command
//
// A railway composes flat subagents on a success/error track. It compiles to an
// orchestrator command the lead agent reads — NOT a runtime engine (vigiles
// verifies + emits; the agent executes; the per-step rails enforce). Every
// delegate target is resolved against the known agent set (stale-ref), the
// step list must be non-empty, and recovery must be bounded — the finite,
// sub-Turing guarantees that make the whole flow checkable.
// ---------------------------------------------------------------------------

export interface CompileRailwayOptions {
  /** Names of compiled agents, to resolve `delegate` targets. Skipped if omitted. */
  knownAgents?: readonly string[];
  specFile?: string;
}

export interface CompileRailwayResult {
  /**
   * The stamped artifact — present ONLY when `errors` is empty. `null` is what
   * makes a failed compile unwritable: `writeArtifact` accepts nothing else.
   */
  artifact: StampedMarkdown | null;
  markdown: string;
  errors: CompileError[];
}

/** Verify a railway: non-empty, bounded recovery, every delegate target real. */
export function validateRailway(
  rw: Railway,
  knownAgents?: readonly string[],
): CompileError[] {
  const errors: CompileError[] = [];
  if (rw.steps.length === 0) {
    errors.push({
      type: "invalid-railway",
      message: `Railway "${rw.name}" has no steps.`,
    });
  }
  if (rw.recover && rw.recover.max < 1) {
    errors.push({
      type: "invalid-railway",
      message: `Railway "${rw.name}" recover.max must be ≥ 1 (got ${String(rw.recover.max)}).`,
    });
  }
  if (knownAgents) {
    const known = new Set(knownAgents);
    const refs: RailwayStep[] = [...rw.steps];
    if (rw.onError) refs.push(rw.onError);
    if (rw.recover) refs.push(rw.recover.step);
    for (const s of refs) {
      if (!known.has(s.agent)) {
        errors.push({
          type: "stale-ref",
          message: `Railway "${rw.name}" delegates to unknown agent "${s.agent}".`,
          path: s.agent,
        });
      }
    }
  }
  return errors;
}

/** Render the orchestrator command markdown for a railway. */
function renderRailwayMarkdown(rw: Railway): string {
  const lines = [
    `# Railway: ${rw.name}`,
    "",
    "Dispatch these subagents on the **success track**, in order. Each returns a " +
      "result block (`vigiles:ok` / `vigiles:err`). If a step returns an error, " +
      "stop the success track and run the error handler with that error payload.",
    "",
    "## Success track",
    "",
  ];
  rw.steps.forEach((s, i) => {
    const task = s.task ? ` — ${s.task}` : "";
    lines.push(`${String(i + 1)}. **${s.agent}**${task}`);
  });
  if (rw.recover) {
    lines.push(
      "",
      "## Recovery",
      "",
      `If a step errors, retry it via **${rw.recover.step.agent}** up to ${String(rw.recover.max)}× before falling to the error track.`,
    );
  }
  if (rw.onError) {
    lines.push(
      "",
      "## On error",
      "",
      `Run **${rw.onError.agent}** with the failing step's error payload.`,
    );
  }
  return lines.join("\n");
}

/**
 * Compile a railway into an orchestrator command markdown (with integrity hash),
 * resolving every delegate target against `knownAgents` when provided.
 */
export function compileRailway(
  rw: Railway,
  options: CompileRailwayOptions = {},
): CompileRailwayResult {
  const errors = validateRailway(rw, options.knownAgents);
  const specFile = options.specFile ?? `${rw.name}.railway.spec.ts`;
  const content = renderRailwayMarkdown(rw) + "\n";
  return { ...seal(content, errors, specFile), errors };
}

// ---------------------------------------------------------------------------
// Hash check for existing files
// ---------------------------------------------------------------------------

export interface HashCheckResult {
  hasHash: boolean;
  valid: boolean;
  specFile: string | null;
}

/** Check if a generated file's hash is intact. */
export function checkFileHash(filePath: string): HashCheckResult {
  if (!existsSync(filePath)) {
    return { hasHash: false, valid: false, specFile: null };
  }
  const content = readFileSync(filePath, "utf-8");
  const result = verifyHash(content);
  if (!result) {
    return { hasHash: false, valid: false, specFile: null };
  }
  return { hasHash: true, valid: result.valid, specFile: result.specFile };
}

// ---------------------------------------------------------------------------
// Adopt: detect manual edits and show diff
// ---------------------------------------------------------------------------

export interface AdoptResult {
  filePath: string;
  hasHash: boolean;
  valid: boolean;
  specFile: string | null;
  currentContent: string;
  compiledContent: string | null;
  addedLines: string[];
  removedLines: string[];
  changed: boolean;
}

/**
 * Compare a generated file against what the spec would produce.
 * Returns the diff so users can see what was manually changed.
 */
export async function adoptDiff(
  filePath: string,
  spec: InstructionFileSpec | SkillSpec | AgentSpec,
  basePath: string,
  dialect: HarnessDialect,
): Promise<AdoptResult> {
  const fullPath = resolve(basePath, filePath);
  const currentContent = existsSync(fullPath)
    ? readFileSync(fullPath, "utf-8")
    : "";

  const hashResult = verifyHash(currentContent);

  // Compile the spec to get what it WOULD produce
  let compiledContent: string | null = null;
  if (spec._specType === "claude") {
    const { markdown } = await compileInstructionFile(spec, {
      basePath,
      specFile: filePath,
      dialect,
    });
    compiledContent = markdown;
  } else if (spec._specType === "skill") {
    const { markdown } = await compileSkill(spec, {
      basePath,
      specFile: filePath,
    });
    compiledContent = markdown;
  } else if (spec._specType === "agent") {
    const { markdown } = await compileAgent(spec, {
      basePath,
      specFile: filePath,
      dialect,
    });
    compiledContent = markdown;
  }

  // Simple line-based diff
  const currentLines = (
    findIntegrityHeader(currentContent)?.withoutHeader ?? currentContent
  ).split("\n");
  const compiledLines = (() => {
    const c = compiledContent ?? "";
    return (findIntegrityHeader(c)?.withoutHeader ?? c).split("\n");
  })();

  const currentSet = new Set(currentLines);
  const compiledSet = new Set(compiledLines);

  const addedLines = currentLines.filter(
    (l) => l.trim() && !compiledSet.has(l),
  );
  const removedLines = compiledLines.filter(
    (l) => l.trim() && !currentSet.has(l),
  );

  return {
    filePath,
    hasHash: hashResult !== null,
    valid: hashResult?.valid ?? false,
    specFile: hashResult?.specFile ?? null,
    currentContent,
    compiledContent,
    addedLines,
    removedLines,
    changed: addedLines.length > 0 || removedLines.length > 0,
  };
}
