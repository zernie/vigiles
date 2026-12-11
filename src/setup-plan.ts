/**
 * Pure decision logic for `vigiles init`.
 *
 * Turns CLI args + whether a human's at a TTY into a concrete setup PLAN, so the
 * IO-heavy `setup()` in cli.ts stays a thin shell and every choice is unit-tested.
 * Best-practice onboarding: **interactive** when a human runs it in a terminal,
 * **non-interactive** (sensible defaults) for agents / CI / piped input — so
 * "set up vigiles" from a Claude Code or Codex prompt Just Works without hanging
 * on a prompt. See docs/install.md.
 */

import type { Missing, SandboxAvailability } from "./core/confinement.js";
import { extendedPresets } from "./core/presets.js";
import type { InitPolicy } from "./core/rule.js";
import {
  cureFor,
  describeMissing,
  type OsRelease,
} from "./core/sandbox-cure.js";
import { esmTypeScriptExt } from "./core/test-file-ext.js";

/** What `vigiles init` will set up. */
export interface SetupPlan {
  /** Lint pillar — verify instruction-file references (specs, types, compile, lint, hooks). */
  lint: boolean;
  /** Test pillar — test the harness (scaffold a starter harness test + CI job). */
  test: boolean;
  /** Wire CI (the `zernie/vigiles@v1` Action; creates a workflow if none). */
  gha: boolean;
  /**
   * Install vigiles's skills + hooks for the agent: the package installed into
   * the repo, its skills LINKED and its hook rows written into each harness's
   * settings (every clone, after its package install).
   */
  plugin: boolean;
  /**
   * Adopt/scaffold the instruction file(s) into typed `.spec.ts` (the compiled
   * `CLAUDE.md` + integrity hash). GATE-FIRST (see `gate-first-adoption`): the
   * INTEGRITY GATE (structural rules on your raw files + CI) is the
   * universal floor and needs NO spec — the `structural` rule group reads
   * skills/agents/hooks as-is, and a setup with this flag off writes
   * `require-instructions-spec: "off"` (`mergeProjectConfig`'s `specs`). So
   * scaffolding a spec (extra maintenance + a compiled artifact) is the INVITED
   * layer, gated on this flag (`setupPillar1` runs iff `lint && scaffoldSpecs`).
   * Default: TRACKS the lint pillar (`resolvePlan` sets it to `plan.lint`), so bare
   * `init` / `--lint` scaffold as before — non-interactive behaviour is unchanged.
   * The ONE thing that turns it off with lint on is the wizard's "gate" choice: a
   * pure lint gate on your raw files, nothing installed, no spec. No new CLI flag —
   * a non-interactive gate is a documented follow-up (research/adoption-design.md §1).
   */
  scaffoldSpecs: boolean;
  /** Strict rule severities in `.vigilesrc.json`. */
  strict: boolean;
  /** Rewrite an existing STALE CI workflow in place (instead of only warning). */
  force: boolean;
}

/**
 * Whether a file this setup writes imports vigiles: a spec (`vigiles/spec`) or
 * the starter harness test (`vigiles`). Only then does a run without the plugin
 * layer declare vigiles in package.json. The CI-only gate (`--ci-only`, the
 * wizard's "gate") writes neither, so it never touches package.json or the
 * lockfile: a declaration without its lockfile entry fails the next `npm ci`
 * (#1162), and the Action runs the latest release when nothing declares one.
 */
export function writesVigilesImport(
  plan: Readonly<Pick<SetupPlan, "lint" | "test" | "scaffoldSpecs">>,
): boolean {
  return plan.test || (plan.lint && plan.scaffoldSpecs);
}

/** The explicit choices a user pinned via flags (undefined = "not specified"). */
export interface ParsedSetupArgs {
  target?: string;
  strict: boolean;
  /** `--warn-only` — write the gating rules at "warn" (nothing fails CI). The
   * orthogonal severity dial; composes with `--strict` (which rules) by setting
   * their severity. It still WRITES the whole setup: the no-write preview is
   * `dryRun`. */
  warnOnly: boolean;
  /** `--dry-run` — print what this run would write and write nothing (#583).
   * It previews the run the other flags select, never prompts, and never
   * reaches a writer: `setup` returns before its first one. */
  dryRun: boolean;
  yes: boolean;
  /** `--force` — rewrite a stale CI workflow in place. */
  force: boolean;
  /** Lint pillar — `--lint` → true, `--no-lint` → false, absent → undefined. */
  lint?: boolean;
  /** Test pillar — `--test` → true, `--no-test` → false, absent → undefined. */
  test?: boolean;
  /** `--harness=claude,codex` override (empty = auto-detect). */
  harness?: string;
  gha?: boolean;
  plugin?: boolean;
  /**
   * `--ci-only` — the explicit CI-gate-only opt-in: the non-interactive equal of
   * the wizard's "gate" choice (the lint gate in CI, no plugin, no spec,
   * no test). Lets an agent/CI reach it without a TTY. Full stays the DEFAULT (bare
   * `init` is unchanged), so this is opt-IN — it never buries the richer layers
   * behind a default flip. (Named for what it sets up — the CI check — not the
   * internal "integrity gate" concept.)
   *
   * THE DISCOVERY FAILURE THIS FLAG IS THE WORKED EXAMPLE OF: it shipped in the
   * CLI and was invisible on the README, the site, the recommended agent prompt
   * and the internal doc, so an agent taking the full default never learned it
   * existed. Working code is not a delivered capability — a flag nobody can FIND
   * is not done. The fix was a pointer in the non-interactive summary, `--help`,
   * docs/install.md and the README; the standing rule it produced is the
   * DISCOVERY row of `cohesive-feature-delivery`.
   */
  ciOnly: boolean;
  /**
   * `--full` — run the whole setup even on a repo that already uses vigiles.
   * Without it, a re-run there is the minimal one (see {@link rerunScope}).
   */
  full: boolean;
  /**
   * `--no-install` — do not run the package manager: the hook rows then wait
   * for an install that puts `dist/hook-entry.js` on disk, and `init` prints the
   * command that does it.
   */
  install: boolean;
}

function flagValue(
  args: readonly string[],
  prefix: string,
): string | undefined {
  return args.find((a) => a.startsWith(prefix))?.slice(prefix.length);
}

/** `--name` → true, `--no-name` → false, neither present → undefined. */
function boolFlag(args: readonly string[], name: string): boolean | undefined {
  if (args.includes(`--${name}`)) return true;
  if (args.includes(`--no-${name}`)) return false;
  return undefined;
}

/** Parse `init` args into the choices the user pinned. The two pillars are
 * selected with `--lint` / `--test`. */
export function parseSetupArgs(args: readonly string[]): ParsedSetupArgs {
  return {
    target: flagValue(args, "--target="),
    strict: args.includes("--strict"),
    warnOnly: args.includes("--warn-only"),
    dryRun: args.includes("--dry-run"),
    yes: args.includes("--yes") || args.includes("-y"),
    force: args.includes("--force"),
    lint: boolFlag(args, "lint"),
    test: boolFlag(args, "test"),
    harness: flagValue(args, "--harness="),
    gha: args.includes("--no-gha") ? false : undefined,
    plugin: args.includes("--no-plugin") ? false : undefined,
    ciOnly: args.includes("--ci-only"),
    full: args.includes("--full"),
    install: !args.includes("--no-install"),
  };
}

/** The non-interactive defaults: both pillars, CI, and the plugin. `scaffoldSpecs`
 * tracks the lint pillar (specs are created when the lint layer is set up) — the
 * ONE exception is the wizard's "gate" choice, which sets up the lint GATE on your
 * raw files WITHOUT scaffolding a spec (gate-first-adoption). Non-interactive
 * behaviour is unchanged: bare `init` (lint on) scaffolds as before. */
export function defaultPlan(strict = false): SetupPlan {
  return {
    lint: true,
    test: true,
    gha: true,
    plugin: true,
    scaffoldSpecs: true,
    strict,
    force: false,
  };
}

/**
 * Pure config-merge for what `vigiles init` writes to `.vigilesrc.json`: record
 * the harnesses if absent, gate the structural rules by EXTENDING the
 * `vigiles:recommended` preset (never by writing each rule), add the workflow
 * rules on `--strict`, and NEVER clobber an existing key or severity. Returns
 * the merged config, or `null` when nothing changed (so the IO layer skips the
 * write). The IO (read/parse/write + the malformed-file guard) stays in cli.ts.
 *
 * 🔴 THE PRESET, NOT NINE LINES (#338). Written lines are a snapshot of the
 * structural group on the day `init` ran, so a repo adopted earlier never got a
 * rule added to the group later; the preset is resolved by the loader on every
 * run (`src/core/presets.ts`).
 *
 * `--warn-only` is the exception and stays EXPLICIT: it promises that nothing
 * fails CI, and extending a preset that later gains a rule at `error` would
 * break that promise on an upgrade. So it writes the same rules at `warn`.
 */
export function mergeProjectConfig(
  existing: Readonly<Record<string, unknown>>,
  opts: Readonly<{
    /** What `init` writes, derived from the rule groups by the root. */
    policy: InitPolicy;
    /** Canonical harness names this repo targets, in the order to declare them. */
    harnesses: readonly string[];
    strict: boolean;
    warnOnly?: boolean;
    /** Whether the LINT pillar is on (default true). The rule gate is a lint-layer
     * concern, so a test-only setup (`init --test` / `--no-lint`) records the
     * harness but writes NO lint rules. */
    lint?: boolean;
    /** Whether this setup scaffolds specs (default true). `false` is the
     * gate-only choice (`--ci-only`, the wizard's "gate"): it declines specs,
     * so `require-instructions-spec` is written `off` rather than left to the
     * preset's `error` to fail the first `lint`. */
    specs?: boolean;
  }>,
): Record<string, unknown> | null {
  // The NESTED key (#240). `init` writes the declaration with no roots — a repo
  // whose surfaces sit where its harness reads them needs none, and a root is a
  // fact only the owner knows.
  const harnesses =
    existing.harnesses === undefined
      ? { harnesses: Object.fromEntries(opts.harnesses.map((h) => [h, {}])) }
      : {};
  const gate = opts.lint === false ? {} : lintGate(existing, opts);
  const added = { ...harnesses, ...gate };
  return Object.keys(added).length === 0 ? null : { ...existing, ...added };
}

/**
 * The lint-layer keys `init` adds: `extends` and/or the `rules` it fills.
 * Only the keys that CHANGE are returned, so an already-satisfied config
 * yields `{}` and is not rewritten.
 */
function lintGate(
  existing: Readonly<Record<string, unknown>>,
  opts: Readonly<{
    policy: InitPolicy;
    strict: boolean;
    warnOnly?: boolean;
    specs?: boolean;
  }>,
): Readonly<Record<string, unknown>> {
  const workflow = opts.strict ? opts.policy.strictRules : [];
  const explicit: readonly string[] = opts.warnOnly
    ? [...opts.policy.presetRules, ...workflow]
    : workflow;
  const severity = opts.warnOnly ? "warn" : "error";
  const before = (existing.rules ?? {}) as Readonly<Record<string, unknown>>;
  const wanted: ReadonlyArray<readonly [string, string]> = [
    ...explicit.map((r) => [r, severity] as const),
    ...(opts.specs === false
      ? [["require-instructions-spec", "off"] as const]
      : []),
  ];
  // Never clobber a severity the user already set — only fill the undefined
  // ones. A later entry for the same rule wins (`specs: false` over the
  // `--warn-only` warn).
  const filled = Object.fromEntries(
    wanted.filter(([r]) => before[r] === undefined),
  );
  const rules =
    Object.keys(filled).length === 0 ? {} : { rules: { ...before, ...filled } };
  return {
    ...recommendedExtends(existing.extends, opts.warnOnly, opts.policy),
    ...rules,
  };
}

/**
 * The `extends` value `init` writes so the repo extends `vigiles:recommended`,
 * or `{}` when nothing changes: it already does, `--warn-only` writes rule
 * lines instead, or the value is not a preset list at all (left for the config
 * validator to refuse, never silently rewritten). A repo that extends only
 * `vigiles:experimental` gets recommended FIRST, so its own preset still wins.
 */
function recommendedExtends(
  current: unknown,
  warnOnly: boolean | undefined,
  policy: InitPolicy,
): Readonly<{ extends?: string | readonly string[] }> {
  const listed = extendedPresets(policy.presets, current);
  if (warnOnly || listed === null || listed.includes(policy.preset)) return {};
  return {
    extends: listed.length === 0 ? policy.preset : [policy.preset, ...listed],
  };
}

/**
 * Whether to drop into interactive prompts: a human at a TTY who passed neither
 * `--yes` nor an explicit `--target`, and who hasn't already pinned every choice
 * via flags. Agents / CI / piped input (no TTY) never prompt.
 */
export function shouldPrompt(parsed: ParsedSetupArgs, isTTY: boolean): boolean {
  // `--ci-only` is an explicit setup-shape choice (the CLI equal of the wizard's
  // "gate" answer), so it settles the fork — never prompt over it.
  if (!isTTY || parsed.yes || parsed.target || parsed.ciOnly) return false;
  const pillarsPinned = parsed.lint !== undefined || parsed.test !== undefined;
  const allPinned =
    pillarsPinned && parsed.gha !== undefined && parsed.plugin !== undefined;
  return !allPinned;
}

/** Interactive answers (only the fields the prompts cover). */
export type SetupAnswers = Partial<
  Pick<
    SetupPlan,
    "lint" | "test" | "gha" | "plugin" | "strict" | "scaffoldSpecs"
  >
>;

/** Ask one question with a default — injected so the interactive Q&A is pure +
 *  unit-testable (a fake `ask` scripts answers; no TTY, no readline). */
export type AskFn = (question: string, def: string) => Promise<string>;

const isYesAnswer = (s: string): boolean => /^y(es)?$/i.test(s);

/**
 * `init`'s harness question at a terminal (#1025), as pure logic over `ask`.
 * `known` are the registered harness names, `defaults` the ones the repo's own
 * files point at (pre-selected; Enter accepts them). Resolves to the canonical
 * names chosen, or `undefined` when the answer chooses nothing a harness is
 * called — then `init` writes nothing, rather than guess.
 */
export async function collectHarnessAnswer(
  ask: AskFn,
  opts: Readonly<{
    known: readonly string[];
    defaults: readonly string[];
    normalize: (name: string) => string;
  }>,
): Promise<readonly string[] | undefined> {
  const def = opts.defaults.join(",");
  const answer = await ask(
    `Which harness(es) is this repo for? [${opts.known.join(",")}] (${def === "" ? "none found — type one" : def}): `,
    def,
  );
  const names = [
    ...new Set(
      answer
        .split(",")
        .map(opts.normalize)
        .filter((n) => n !== ""),
    ),
  ];
  if (names.length === 0 || names.some((n) => !opts.known.includes(n)))
    return undefined;
  return names;
}

/**
 * The interactive setup Q&A as PURE logic over an injected `ask` — the prompts,
 * their defaults, and the answer→`SetupAnswers` mapping. The IO shell (readline)
 * lives in `cli.ts`'s `promptSetup`, which just supplies a real `ask`. Keeping
 * this here means the fragile interactive path is unit-tested deterministically
 * (the questions can't silently break) without a terminal.
 */
export async function collectSetupAnswers(ask: AskFn): Promise<SetupAnswers> {
  // GATE-FIRST fork (gate-first-adoption): the FIRST question is the shape of the
  // setup, not a pillar list — because the integrity GATE is the universal floor and
  // everything richer is invited. "gate" = lint your files in CI, nothing installed,
  // zero conflict (the existing-harness / non-JS path). "full" = also scaffold specs
  // + install the skills/hooks. Default "full" keeps the newcomer experience; an
  // existing-harness user picks "gate" (and its tradeoff is stated inline).
  const mode = (
    await ask(
      "Setup mode — [gate] lint your files in CI, nothing installed (best if you already have a harness) · [full] also scaffold specs + install skills/hooks? [gate/full] (full): ",
      "full",
    )
  ).toLowerCase();
  if (mode === "gate" || mode === "g") {
    // Pure gate: the structural rules on your raw files + CI. No spec, no
    // plugin, no test scaffold, no package.json edit (#1162) — nothing installed,
    // nothing to maintain.
    return {
      lint: true,
      test: false,
      plugin: false,
      scaffoldSpecs: false,
      strict: false,
    };
  }
  const pillars = (
    await ask("Set up which pillars? [both/lint/test] (both): ", "both")
  ).toLowerCase();
  const gha = isYesAnswer(await ask("Wire CI (GitHub Action)? [Y/n]: ", "y"));
  const plugin = isYesAnswer(
    await ask(
      "Install vigiles's skills + hooks for your agent (skills linked into the repo, hooks via the Claude Code plugin)? [Y/n]: ",
      "y",
    ),
  );
  // Structural gating (broken tools/hooks/MCP/collisions, and a spec per
  // instruction file) is always on. This asks about the WORKFLOW tier — a test
  // per surface — which a clean repo can fail just for not having done the work
  // yet, so it's the recommended default a human opts OUT of (never forced on a
  // silent run).
  const strict = isYesAnswer(
    await ask("Also enforce a test per surface (recommended)? [Y/n]: ", "y"),
  );
  return {
    lint: pillars !== "test",
    test: pillars !== "lint" && pillars !== "verify",
    gha,
    plugin,
    strict,
    // "full" scaffolds specs whenever the lint pillar is on (specs are how the full
    // setup works); `strict` is a separate axis (it gates the workflow RULES, not
    // whether a spec exists).
    scaffoldSpecs: pillars !== "test",
  };
}

/**
 * Apply the pillar flags. A positive flag (`--lint` and/or `--test`) is an
 * explicit SELECTION — enable exactly the named pillars. Otherwise default to
 * both and let a `--no-*` flag drop one.
 */
function applyPillarFlags(plan: SetupPlan, parsed: ParsedSetupArgs): void {
  if (parsed.lint === true || parsed.test === true) {
    plan.lint = parsed.lint === true;
    plan.test = parsed.test === true;
    return;
  }
  if (parsed.lint === false) plan.lint = false;
  if (parsed.test === false) plan.test = false;
}

function applyAnswers(plan: SetupPlan, answers: SetupAnswers): void {
  if (answers.lint !== undefined) plan.lint = answers.lint;
  if (answers.test !== undefined) plan.test = answers.test;
  if (answers.gha !== undefined) plan.gha = answers.gha;
  if (answers.plugin !== undefined) plan.plugin = answers.plugin;
  if (answers.strict !== undefined) plan.strict = answers.strict;
  if (answers.scaffoldSpecs !== undefined)
    plan.scaffoldSpecs = answers.scaffoldSpecs;
}

/**
 * The NON-EVIL invitation to graduate a gate-only setup to the full layer (skills
 * + typed specs) — `gate-first-adoption`'s "invite the rest". Pure: returns the
 * one-line invitation when the setup landed as a pure gate (no plugin, no specs),
 * else null. It's INFORMATIONAL — a printed line, never a second prompt (the TTY
 * wizard already asked; a headless run must never hang), and declining costs
 * nothing (the gate is fully functional). The IO (printing it, and the optional
 * later reminder on `audit`/`lint`) lives in cli.ts.
 */
export function gateOnlyInvitation(plan: SetupPlan): string | null {
  const gateOnly = !plan.plugin && !plan.scaffoldSpecs;
  if (!gateOnly) return null;
  return "→ Want your agent to maintain this + measure whether your skills fire? Run `npx vigiles init --full` and choose 'full' (installs the skills). Optional — the gate above already works.";
}

/**
 * What `init`'s test pillar does about the sandbox that confines hook tests
 * and evals: say it is ready, ask once to install the missing packages, or
 * print the cure. Only package installs are ever run, and only on a yes at a
 * terminal: an AppArmor or sysctl change is machine-wide, so it is printed for
 * the user to run on a machine they keep, never run for them. A headless
 * `init` (agent, CI, pipe) prints and runs nothing.
 */
export type SandboxInitStep =
  | { readonly kind: "ready"; readonly line: string }
  | {
      readonly kind: "ask";
      readonly question: string;
      /** The package commands a yes runs, in order. */
      readonly commands: readonly string[];
      /** What a yes does not fix, printed either way. */
      readonly printed: readonly string[];
    }
  | { readonly kind: "print"; readonly lines: readonly string[] };

export interface SandboxInitFacts {
  readonly release: OsRelease;
  /** A human at a terminal may be asked (`shouldPrompt`). */
  readonly prompted: boolean;
  /** Probes the sandbox; not called on macOS, where Seatbelt is always there. */
  readonly probe: () => SandboxAvailability;
}

const SANDBOX_READY = "✓ Sandbox ready: hook tests and evals run confined.";

/** A package install `init` may run: a known distro's package command. */
function runnable(m: Missing, release: OsRelease): boolean {
  return (
    m.kind === "packages" &&
    release.os === "linux" &&
    release.distro !== "unknown"
  );
}

function indented(lines: readonly string[]): readonly string[] {
  return lines.map((l) => `    ${l}`);
}

/** The cure printed when nothing is run: what is missing, then each step. */
export function sandboxCureLines(
  missing: readonly Missing[],
  release: OsRelease,
): readonly string[] {
  if (missing.length === 0) return [];
  return [
    `⚠ No sandbox here yet: ${missing.map(describeMissing).join("; ")}. ` +
      "Hook tests run without one (with a notice) and the guardrail battery refuses. Fix:",
    ...indented(missing.flatMap((m) => cureFor(m, release))),
  ];
}

/** `init`'s sandbox step for this machine. */
export function sandboxInitStep(f: SandboxInitFacts): SandboxInitStep {
  if (f.release.os === "darwin") return { kind: "ready", line: SANDBOX_READY };
  const a = f.probe();
  if (a.kind === "usable") return { kind: "ready", line: SANDBOX_READY };
  const installs = a.missing.filter((m) => runnable(m, f.release));
  const rest = a.missing.filter((m) => !runnable(m, f.release));
  if (!f.prompted || installs.length === 0)
    return { kind: "print", lines: sandboxCureLines(a.missing, f.release) };
  const commands = installs.flatMap((m) => cureFor(m, f.release));
  return {
    kind: "ask",
    question: [
      `The sandbox that confines hook tests and evals needs: ${installs.map(describeMissing).join("; ")}. Install it now?`,
      ...indented(commands),
      "[y/N] ",
    ].join("\n"),
    commands,
    printed: sandboxCureLines(rest, f.release),
  };
}

/**
 * How to install vigiles's skills/hooks for ONE harness — the deterministic
 * decision behind the IO in cli.ts, so a CI test asserts WHICH commands an
 * install runs without a network call or a real `claude`/`codex` binary.
 *
 * Since #751 nothing here installs vigiles's hooks: `init` writes them into
 * each harness's own settings. What is left is the GLOBAL skills install for a
 * harness whose skills could not be linked into the repo (Codex's `skills`
 * CLI); a harness with no such install gets no commands.
 */
export interface InstallPlan {
  harness: string;
  /** Shell commands to auto-run (empty = nothing runnable here). */
  commands: string[];
  /** One-line success message printed after the commands run. */
  successMessage: string;
  /** The equivalent commands a user runs by hand (printed on failure / no-CLI). */
  manualSteps: string[];
  /** Always-printed informational lines (where it installs, caveats). */
  notes: string[];
  /**
   * Link the package's shipped skills into the repo's skills home
   * (`src/skill-links.ts`). True only where the vendor documents following a
   * symlinked skill folder — a link the harness skips is a silent absence.
   */
  linkSkills: boolean;
}

/**
 * The SHIPPED consumer skills (the `skills/` dir, published via `plugin.json`) —
 * the ONLY ones a user's install should get. The cross-agent `skills` CLI would
 * otherwise clone the whole repo and install EVERY skill dir it finds, including
 * this repo's CONTRIBUTOR-only `.claude/skills/` (generate-logo, landing-site,
 * pr-to-lint-rule, …) — internal tooling users never asked for. So the Codex
 * install is scoped with `-s`. Kept in lockstep with `skills/` on disk by the
 * dogfood test in `src/adapters/claude-code/skills-dogfood.test.ts`.
 */
export const SHIPPED_SKILLS = [
  "adopt-spec",
  "debug-my-harness",
  "edit-spec",
  "linter-docs",
  "strengthen",
  "test-harness",
] as const;

/**
 * Per-harness install plan. The SKILLS are linked into the repo (`linkSkills`), so every clone and
 * container has them after its package install. The only GLOBAL install left is
 * Codex's `skills` CLI (~/.agents/skills/), which runs only when the links could
 * not be made (no `package.json` to install into).
 *
 * THE CODEX GLOBAL COMMAND. The cross-agent `skills` CLI with `-g -y` installs
 * to the global store ~/.agents/skills/ (NOT the repo, and NOT ~/.codex/ —
 * verified against the real CLI). It is scoped to the SHIPPED skills with `-s`
 * — without it the `skills` CLI installs EVERY SKILL.md in the repo, leaking
 * the contributor-only .claude/skills/ into the user's global store
 * (#dogfood-I2; confirmed — the CLI's `-l` list shows 17 skills for this repo,
 * incl. .claude/skills). The `-s` parser is SPACE-separated (it consumes
 * consecutive non-dash args), NOT comma-separated — a comma list is read as one
 * literal skill name, matches nothing, and the install exits 1 (verified against
 * the real `skills@1.5.20` arg parser).
 */
export function planPluginInstall(harnesses: readonly string[]): InstallPlan[] {
  return harnesses.map((harness) => ({
    ...globalInstallFor(harness),
    linkSkills: linksSkills(harness),
  }));
}

/**
 * Whether the skills are linked into the repo: only where the vendor documents
 * following a symlinked skill folder (quoted in `./skill-links.ts`).
 */
function linksSkills(harness: string): boolean {
  // eslint-disable-next-line local/no-harness-names -- init's per-harness install plan is keyed by harness name, like the global install beside it
  return harness === "claude" || harness === "codex";
}

/** The global install half of {@link planPluginInstall}, per harness. */
function globalInstallFor(
  harness: string,
): Readonly<Omit<InstallPlan, "linkSkills">> {
  if (harness === "codex") {
    const skillScope = `-s ${SHIPPED_SKILLS.join(" ")}`;
    return {
      harness,
      commands: [
        `npx --yes skills add zernie/vigiles -a codex ${skillScope} -g -y`,
      ],
      successMessage:
        "✓ Installed the vigiles skills into ~/.agents/skills/ (global, not vendored)",
      manualSteps: [
        `npx skills add zernie/vigiles -a codex ${skillScope} -g -y`,
      ],
      notes: [
        "Codex reads AGENTS.md directly; the skills install globally to ~/.agents/skills/ (not the repo).",
      ],
    };
  }
  return {
    harness,
    commands: [],
    successMessage: "",
    manualSteps: [],
    notes: [],
  };
}

/**
 * Run a plan's GLOBAL install, given whether the skills were linked into the
 * repo? Only when it has a command and the links could not be made: running it
 * anyway would list every skill twice (Codex: "If two skills share the same
 * `name`, Codex doesn't merge them; both can appear in skill selectors").
 */
export function shouldRunGlobalInstall(
  plan: Readonly<Pick<InstallPlan, "commands">>,
  skillsLinked: boolean,
): boolean {
  return plan.commands.length > 0 && !skillsLinked;
}

/**
 * The top-level `.vigilesrc.json` keys that hold only a REMEMBERED ANSWER, never
 * a setup: `audit` (a declined consent, `audit.measure: false`), `nudge` (a
 * dismissed adoption nudge) and `$schema` (an editor pointer, never read).
 */
const REMEMBERED_ANSWER_KEYS: ReadonlySet<string> = new Set([
  "audit",
  "nudge",
  "$schema",
]);

/**
 * `.vigilesrc.json` as `init` reads it, parsed ONCE into what it says about
 * adoption (#1159).
 *
 * 🔴 PRESENCE IS NOT ADOPTION. `audit` remembers a declined consent by writing
 * `{"audit":{"measure":false}}`, so a file that exists can hold nothing but an
 * answer; reading "the file exists" as "set up" turned the README's first two
 * steps (audit, Enter, init) into a minimal re-run with no CI check.
 * `unreadable` is kept apart from `set-up` so the evidence stays honest, and
 * both count as adopted: a malformed file is the owner's and is never rewritten.
 */
export type ProjectConfigState =
  | { readonly kind: "absent" }
  | { readonly kind: "answers-only" }
  | { readonly kind: "set-up" }
  | { readonly kind: "unreadable" };

const isJsonObject = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** {@link ProjectConfigState} from the file's text, `null` when there is no file. */
export function projectConfigState(text: string | null): ProjectConfigState {
  if (text === null) return { kind: "absent" };
  const raw = parsedJson(text);
  if (!isJsonObject(raw)) return { kind: "unreadable" };
  return Object.keys(raw).every((k) => REMEMBERED_ANSWER_KEYS.has(k))
    ? { kind: "answers-only" }
    : { kind: "set-up" };
}

/** JSON text parsed, or `undefined` when it is not JSON. */
function parsedJson(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return undefined;
  }
}

/**
 * Whether this repo already uses vigiles, decided from what is ON DISK.
 *
 * 🔴 THE SIGNAL IS A SET-UP `.vigilesrc.json` OR A SPEC NEXT TO AN INSTRUCTION
 * FILE, and deliberately NOT a `vigiles` devDependency: the documented first step
 * on a new repo can be `npm i -D vigiles` followed by `npx vigiles init`, and
 * that run must still be the full setup. Every `init` writes `.vigilesrc.json`
 * (it records the harnesses even on a test-only run), and a hand-written one
 * means the owner has already configured vigiles; one holding only remembered
 * answers ({@link ProjectConfigState}) does not. A spec beside
 * `CLAUDE.md`/`AGENTS.md` covers a repo adopted before the config file existed.
 */
export type AdoptionState =
  | { readonly kind: "fresh" }
  | { readonly kind: "adopted"; readonly evidence: string };

/** {@link AdoptionState} from the two disk facts that decide it. */
export function adoptionState(
  facts: Readonly<{ config: ProjectConfigState; specs: readonly string[] }>,
): AdoptionState {
  switch (facts.config.kind) {
    case "set-up":
    case "unreadable":
      return { kind: "adopted", evidence: ".vigilesrc.json" };
    case "absent":
    case "answers-only": {
      const [spec] = facts.specs;
      return spec === undefined
        ? { kind: "fresh" }
        : { kind: "adopted", evidence: spec };
    }
  }
}

/**
 * Which setup a run performs: the full one, or the minimal re-run (#338).
 *
 * MINIMAL only when the repo is adopted AND the run named nothing that asks for
 * more. A flag that selects or widens the setup (`--full`, `--strict`,
 * `--ci-only`, `--warn-only`, `--force`, `--target=`, a positive `--lint` /
 * `--test`) is an explicit request and keeps today's behaviour; the narrowing
 * flags (`--no-*`, `--harness=`, `--yes`) do not, because they can only make a
 * run do less.
 */
export function rerunScope(
  parsed: Readonly<ParsedSetupArgs>,
  state: AdoptionState,
): "full" | "minimal" {
  if (state.kind === "fresh") return "full";
  const asksForMore =
    parsed.full ||
    parsed.strict ||
    parsed.ciOnly ||
    parsed.warnOnly ||
    parsed.force ||
    parsed.target !== undefined ||
    parsed.lint === true ||
    parsed.test === true;
  return asksForMore ? "full" : "minimal";
}

/**
 * The `devDependencies` a minimal re-run writes, or null to leave package.json
 * alone. It ADDS vigiles when no dependency field declares it and never edits an
 * existing declaration: rewriting `^33.3.0` to `^33` loosens a pin the owner
 * chose, and moving it between fields is a decision, not a missing piece.
 */
export function missingVigilesDevDep(
  pkg: Readonly<{
    dependencies?: Readonly<Record<string, string>>;
    devDependencies?: Readonly<Record<string, string>>;
  }>,
  spec: string,
): Readonly<Record<string, string>> | null {
  const declared =
    pkg.dependencies?.vigiles !== undefined ||
    pkg.devDependencies?.vigiles !== undefined;
  return declared ? null : { ...pkg.devDependencies, vigiles: spec };
}

/**
 * The note for a vigiles declaration `init` keeps although it is not `spec`,
 * or null when there is nothing to say. `init` never rewrites it: a version
 * edited beside the lockfile breaks `--frozen-lockfile` installs (#750).
 */
export function keptVigilesSpecNote(
  pkg: Readonly<{
    name?: string;
    dependencies?: Readonly<Record<string, string>>;
    devDependencies?: Readonly<Record<string, string>>;
  }>,
  spec: string,
): string | null {
  if (pkg.name === "vigiles") return null;
  const declared = pkg.devDependencies?.vigiles ?? pkg.dependencies?.vigiles;
  if (declared === undefined || declared === spec) return null;
  return `ℹ Kept vigiles@${declared} as declared (this CLI is ${spec}). To upgrade, use your package manager so the lockfile follows, e.g. \`npm install -D vigiles@${spec}\`.`;
}

/** The names `init`'s starter harness test can have. */
export type StarterHarnessName =
  | "vigiles.harness.ts"
  | "vigiles.harness.mts"
  | "vigiles.harness.mjs";

/**
 * Every name, so a repo holding any one counts as already having a starter
 * (a re-run never adds a `.ts` beside an existing `.mjs`, or the reverse).
 */
export const STARTER_HARNESS_NAMES: readonly StarterHarnessName[] = [
  "vigiles.harness.ts",
  "vigiles.harness.mts",
  "vigiles.harness.mjs",
];

/**
 * The starter harness test `init` writes: TypeScript, so the author gets edit-time
 * type errors, whenever anything here can RUN a `.ts` script (`tsx`, or Node's type
 * stripping) — the same question `vigiles test` asks before it runs one
 * (`canRunTypeScript`). Only where nothing can (Node 20 with no `tsx`) is it
 * JavaScript: a starter the runner then refused would be worse than a `.mjs`.
 * The starter uses `import`, so a package that says `"type": "commonjs"` gets
 * `.mts`, which Node runs as ESM whatever the package says (`esmTypeScriptExt`).
 */
export function starterHarnessName(
  canRunTypeScript: boolean,
  packageJson: string | undefined,
): StarterHarnessName {
  if (!canRunTypeScript) return "vigiles.harness.mjs";
  return esmTypeScriptExt(packageJson) === "mts"
    ? "vigiles.harness.mts"
    : "vigiles.harness.ts";
}

/** What a full setup would add on an adopted repo — the facts that decide it. */
export interface FullSetupGap {
  /** `.github/workflows/vigiles.yml` is absent (and CI wiring is not opted out). */
  readonly workflow: boolean;
  /** `.vigilesrc.json`: absent, present without the preset, or already extending it. */
  readonly config: "missing" | "no-preset" | "has-preset";
  /** The starter harness test a full setup would scaffold — `null` when the repo
   *  already has one (either name) or the test layer is opted out. */
  readonly harnessTest: StarterHarnessName | null;
  /** Instruction files and surfaces a full setup would adopt into a spec. */
  readonly unspecced: readonly string[];
  /** `.vigiles/generated.d.ts` / `.vigiles/schema.json` would be created. */
  readonly generated: boolean;
  /** The global plugin install / hook wiring a full setup would run, one line each. */
  readonly installs: readonly string[];
}

/**
 * The lines a minimal re-run prints about what it did NOT do: each thing a full
 * setup would add here, then the flag that does it. Empty when nothing is
 * missing, so a fully set-up repo is not told to run anything.
 */
export function fullSetupFollowUps(
  gap: FullSetupGap,
  /** The preset `init` writes (`InitPolicy.preset`). */
  preset: string,
): readonly string[] {
  const items = fullSetupItems(gap, preset);
  return items.length === 0
    ? []
    : [
        "A full setup would also:",
        ...items.map((l) => `  - ${l}`),
        "Run `npx vigiles init --full` for that (flags such as --no-gha still apply).",
      ];
}

/** One line per thing a full setup would add, from the same gap. */
function gapConfigLine(
  config: FullSetupGap["config"],
  preset: string,
): string | null {
  return {
    missing: `write .vigilesrc.json with your harnesses and "extends": "${preset}" (structural rules fail CI)`,
    "no-preset": `add "extends": "${preset}" to .vigilesrc.json (structural rules fail CI)`,
    "has-preset": null,
  }[config];
}

function fullSetupItems(gap: FullSetupGap, preset: string): readonly string[] {
  return [
    gap.workflow
      ? "create .github/workflows/vigiles.yml (a CI workflow — new CI minutes)"
      : null,
    gapConfigLine(gap.config, preset),
    gap.harnessTest === null
      ? null
      : `scaffold ${gap.harnessTest} (a starter harness test)`,
    gap.unspecced.length > 0
      ? `write specs for ${String(gap.unspecced.length)} hand-written file(s): ${gap.unspecced.join(", ")}`
      : null,
    gap.generated
      ? "generate .vigiles/generated.d.ts and .vigiles/schema.json"
      : null,
    ...gap.installs,
  ].filter((l): l is string => l !== null);
}

/**
 * What `init --dry-run` observed — every field read from disk by the IO edge,
 * nothing written. Each `null` / empty value means "this run writes nothing
 * there".
 */
export type DryRunFacts =
  | Readonly<{
      /** `init --target=<file>`: it scaffolds that one spec and nothing else. */
      kind: "spec";
      /** The spec it would create, or null when it already exists. */
      spec: string | null;
    }>
  | SetupDryRunFacts;

/**
 * What `init --force` does to an existing CI workflow: nothing, swap a removed
 * subcommand for its replacement in place, or regenerate a bare-`npx vigiles`
 * workflow. One decision read by the run and by its preview (#797).
 */
export type WorkflowRewrite =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "subcommand"; sub: string; replacement: string }>
  | Readonly<{ kind: "regenerate" }>;

/** The full or minimal setup's facts. */
export interface SetupDryRunFacts {
  readonly kind: "setup";
  /** Which setup the same flags would run without `--dry-run`. */
  readonly scope: "full" | "minimal";
  /** The adoption evidence, for the minimal run's header. */
  readonly evidence: string | null;
  /** The full setup's additions (ignored for a minimal run). */
  readonly gap: FullSetupGap;
  /** The `.vigilesrc.json` a full run would write: created, changed, or left. */
  readonly config: "create" | "update" | "unchanged";
  /** The files the full run's compile step would create or rewrite. */
  readonly compiled: Readonly<{
    creates: readonly string[];
    rewrites: readonly string[];
  }>;
  /** The full run overwrites the existing generated types and schema. */
  readonly regenerated: boolean;
  /** The rewrite `--force` makes to the existing CI workflow. */
  readonly workflowRewrite: WorkflowRewrite;
  /** The devDependency a run would add, when nothing declares vigiles. */
  readonly addDevDep: string | null;
  /** The skills home each linking harness would get links in. */
  readonly skillHomes: readonly string[];
  /** The baseline file a run would record, or null. */
  readonly baseline: string | null;
  /** The package step: files it creates, the install it runs. */
  readonly packageStep: PackageStepPreview;
  /** The settings files that would get vigiles's hook rows, after the install. */
  readonly hookFiles: readonly string[];
}

/** What the package step of a run would do, observed without doing it. */
export interface PackageStepPreview {
  /** No `package.json` here: a private one declaring vigiles is created. */
  readonly createPackageJson: boolean;
  /** `node_modules/` would be added to `.gitignore`. */
  readonly gitignore: boolean;
  /** The install command it would run, or null when it runs none. */
  readonly install: string | null;
  /** That command adds vigiles, writing it into package.json. */
  readonly addsDependency: boolean;
  /** The lockfile that install would create, or null when one exists. */
  readonly lockfile: string | null;
}

/**
 * The report `init --dry-run` prints (#583): what the same command would
 * write without the flag, then that nothing was written. Pure: the facts are
 * observed by the caller and nothing here can touch a file.
 */
export function dryRunReport(
  facts: DryRunFacts,
  preset: string,
): readonly string[] {
  const footer = [
    "",
    "Dry run: nothing was written. Run the same command without --dry-run to apply it.",
  ];
  switch (facts.kind) {
    case "spec":
      return [
        facts.spec === null
          ? "`init` would write nothing: the spec already exists."
          : `\`init\` would:\n  - create ${facts.spec}`,
        ...footer,
      ];
    case "setup":
      return [...setupDryRun(facts, preset), ...footer];
  }
}

/** The setup's planned writes, one line each. */
function setupDryRun(
  facts: SetupDryRunFacts,
  preset: string,
): readonly string[] {
  const minimal = facts.scope === "minimal";
  const items = minimal
    ? localDryRunItems(facts)
    : fullDryRunItems(facts, preset);
  const head = minimal
    ? `vigiles is already set up here (found ${facts.evidence ?? "a config"}); \`init\` would add only what is missing:`
    : "`init` would:";
  const tail = minimal ? fullSetupFollowUps(facts.gap, preset) : [];
  return [
    items.length === 0
      ? "`init` would write nothing: nothing is missing."
      : head,
    ...items.map((l) => `  - ${l}`),
    ...(tail.length > 0 ? ["", ...tail] : []),
  ];
}

/** The full setup's writes: the gap, the new instruction files, the config, then the local ones. */
function fullDryRunItems(
  facts: SetupDryRunFacts,
  preset: string,
): readonly string[] {
  const configLine = {
    create: "create .vigilesrc.json (your harnesses and the rule gate)",
    update: "update .vigilesrc.json (add the missing keys, keep yours)",
    unchanged: null,
  }[facts.config];
  return [
    // The config line comes from the planned write, not from the gap.
    ...fullSetupItems({ ...facts.gap, config: "has-preset" }, preset),
    ...workflowRewriteLine(facts.workflowRewrite),
    ...facts.compiled.creates.map((t) => `create ${t}, compiled from its spec`),
    ...facts.compiled.rewrites.map(
      (t) => `recompile ${t} from its spec (overwrites it)`,
    ),
    ...(facts.regenerated
      ? [
          "regenerate .vigiles/generated.d.ts and .vigiles/schema.json (overwrites them)",
        ]
      : []),
    ...(configLine === null ? [] : [configLine]),
    ...localDryRunItems(facts),
  ];
}

/** The preview line for the workflow rewrite `--force` makes, if any. */
function workflowRewriteLine(rewrite: WorkflowRewrite): readonly string[] {
  const rel = ".github/workflows/vigiles.yml";
  switch (rewrite.kind) {
    case "none":
      return [];
    case "subcommand":
      return [
        `rewrite ${rel} in place: vigiles ${rewrite.sub} → vigiles ${rewrite.replacement} (overwrites it)`,
      ];
    case "regenerate":
      return [
        `regenerate ${rel}: it runs a bare \`npx vigiles\` (overwrites it)`,
      ];
  }
}

/** The package step's preview lines. */
function packageStepItems(step: PackageStepPreview): readonly string[] {
  return [
    step.createPackageJson
      ? "create package.json (private, declaring vigiles as a devDependency)"
      : null,
    step.gitignore ? "add node_modules/ to .gitignore" : null,
    step.install === null ? null : `run \`${step.install}\`${addsNote(step)}`,
    step.lockfile === null ? null : `create ${step.lockfile} (by that install)`,
  ].filter((l): l is string => l !== null);
}

/** What an install that adds vigiles also writes. */
function addsNote(step: PackageStepPreview): string {
  return step.addsDependency ? " (it adds vigiles to package.json)" : "";
}

/** The writes even a minimal re-run makes: skill links, a missing devDependency, the baseline. */
function localDryRunItems(facts: SetupDryRunFacts): readonly string[] {
  return [
    ...packageStepItems(facts.packageStep),
    ...facts.hookFiles.map(
      (f) =>
        `write vigiles's hook rows into ${f} (once the install put dist/hook-entry.js on disk)`,
    ),
    ...facts.skillHomes.map(
      (h) => `link vigiles's shipped skills into ${h} (the missing ones)`,
    ),
    ...(facts.addDevDep === null
      ? []
      : [`add vigiles@${facts.addDevDep} to devDependencies in package.json`]),
    ...(facts.baseline === null
      ? []
      : [`record the always-loaded baseline in ${facts.baseline}`]),
  ];
}

/**
 * Resolve the final plan: defaults, then flags, then interactive answers (each
 * layer overrides the previous only where it has an opinion). `--target` pins a
 * bare lint-pillar spec (no harness scaffold).
 */
export function resolvePlan(
  parsed: ParsedSetupArgs,
  answers?: SetupAnswers,
): SetupPlan {
  const plan = defaultPlan(parsed.strict);
  applyPillarFlags(plan, parsed);
  if (parsed.gha === false) plan.gha = false;
  if (parsed.plugin === false) plan.plugin = false;
  if (parsed.force) plan.force = true;
  if (parsed.target) plan.test = false;
  // Specs track the lint pillar (created when the lint layer is set up); the wizard's
  // "gate" answer is the one thing that overrides this to false (a lint gate with no
  // spec). So `--no-lint` also stops the scaffold, and everything else is unchanged.
  plan.scaffoldSpecs = plan.lint;
  // `--ci-only`: the explicit CI-gate-only opt-in — the lint gate in CI, but no
  // package.json edit (#1162), no plugin, no spec scaffold, no test (the same
  // shape as the wizard's "gate" choice). Full stays the DEFAULT, so this never flips bare `init`'s behaviour;
  // it just lets a headless agent/CI request the non-invasive gate. Applied after
  // the pillar flags so it wins over `plan.scaffoldSpecs = plan.lint`.
  if (parsed.ciOnly) {
    plan.lint = true;
    plan.test = false;
    plan.plugin = false;
    plan.scaffoldSpecs = false;
    plan.strict = false;
  }
  if (answers) applyAnswers(plan, answers);
  return plan;
}
