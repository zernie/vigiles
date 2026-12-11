/** Unit tests for the pure `testbud init` plan logic. */
import { test } from "vitest";
import assert from "node:assert/strict";

import {
  parseSetupArgs,
  defaultPlan,
  shouldPrompt,
  resolvePlan,
  planPluginInstall,
  shouldRunGlobalInstall,
  mergeProjectConfig as mergeWith,
  collectSetupAnswers,
  collectHarnessAnswer,
  gateOnlyInvitation,
  SHIPPED_SKILLS,
  adoptionState,
  projectConfigState,
  rerunScope,
  dryRunReport,
  missingTestbudDevDep,
  keptTestbudSpecNote,
  fullSetupFollowUps as followUpsFor,
  starterHarnessName,
  writesTestbudImport,
  STARTER_HARNESS_NAMES,
  type AskFn,
  type WorkflowRewrite,
  sandboxInitStep,
  type SandboxInitFacts,
} from "./setup-plan.js";
import type { SandboxAvailability } from "./core/confinement.js";
import { configFor } from "./core/config-schema.js";
import { initPolicyOf } from "./core/rule.js";
import { presetRulesOf } from "./core/presets.js";
import { RULES, RULE_GROUPS } from "./rules/index.js";

/** What `init` writes, derived from the shipped groups as the CLI derives it. */
const POLICY = initPolicyOf(RULES, RULE_GROUPS);
const CONFIG = configFor(RULES, RULE_GROUPS);
const parseTestbudConfig = (raw: unknown) => CONFIG.parse(raw);
const mergeProjectConfig = (
  existing: Readonly<Record<string, unknown>>,
  opts: Omit<Parameters<typeof mergeWith>[1], "policy">,
) => mergeWith(existing, { policy: POLICY, ...opts });
const fullSetupFollowUps = (gap: Parameters<typeof followUpsFor>[0]) =>
  followUpsFor(gap, POLICY.preset);
/** The rules the recommended preset raises, and `--strict`'s rules. */
const RECOMMENDED_RULES = POLICY.presetRules;
const WORKFLOW_RULES = POLICY.strictRules;
const EXPERIMENTAL_RULES = RULES.map((r) => r.id).filter(
  (id) => id in presetRulesOf(RULES, RULE_GROUPS)("testbud:experimental"),
);

test("defaults: both pillars, CI, plugin, non-strict", () => {
  assert.deepEqual(defaultPlan(), {
    lint: true,
    test: true,
    gha: true,
    plugin: true,
    scaffoldSpecs: true, // tracks the lint pillar; only the wizard "gate" turns it off
    strict: false,
    force: false,
  });
});

test("resolvePlan: scaffoldSpecs tracks the lint pillar (off when --no-lint)", () => {
  assert.equal(resolvePlan(parseSetupArgs([])).scaffoldSpecs, true);
  assert.equal(resolvePlan(parseSetupArgs(["--no-lint"])).scaffoldSpecs, false);
  // The wizard "gate" answer overrides it to false even with lint on.
  assert.equal(
    resolvePlan(parseSetupArgs([]), { lint: true, scaffoldSpecs: false })
      .scaffoldSpecs,
    false,
  );
});

test("parseSetupArgs reads --force; resolvePlan carries it", () => {
  assert.equal(parseSetupArgs(["--force"]).force, true);
  assert.equal(parseSetupArgs([]).force, false);
  assert.equal(resolvePlan(parseSetupArgs(["--force"])).force, true);
  assert.equal(resolvePlan(parseSetupArgs([])).force, false);
});

test("parseSetupArgs reads flags", () => {
  const p = parseSetupArgs([
    "--test",
    "--no-gha",
    "--no-plugin",
    "--strict",
    "-y",
  ]);
  assert.equal(p.test, true);
  assert.equal(p.lint, undefined);
  assert.equal(p.gha, false);
  assert.equal(p.plugin, false);
  assert.equal(p.strict, true);
  assert.equal(p.yes, true);
  assert.equal(p.warnOnly, false);
});

test("parseSetupArgs reads --warn-only and --dry-run", () => {
  assert.equal(parseSetupArgs(["--warn-only"]).warnOnly, true);
  assert.equal(parseSetupArgs([]).warnOnly, false);
  assert.equal(parseSetupArgs(["--dry-run"]).dryRun, true);
  assert.equal(parseSetupArgs([]).dryRun, false);
  // Guards: the old name selects nothing, so it cannot quietly mean either.
  const old = parseSetupArgs(["--report-only"]);
  assert.equal(old.warnOnly, false);
  assert.equal(old.dryRun, false);
});

test("rerunScope: --dry-run previews the run the other flags select, it widens nothing", () => {
  const adopted = { kind: "adopted", evidence: ".testbudrc.json" } as const;
  assert.equal(rerunScope(parseSetupArgs(["--dry-run"]), adopted), "minimal");
  assert.equal(
    rerunScope(parseSetupArgs(["--dry-run", "--full"]), adopted),
    "full",
  );
  assert.equal(
    rerunScope(parseSetupArgs(["--dry-run"]), { kind: "fresh" }),
    "full",
  );
});

const EMPTY_GAP = {
  workflow: false,
  config: "has-preset",
  harnessTest: null,
  unspecced: [],
  generated: false,
  installs: [],
} as const;

const DRY_FACTS = {
  kind: "setup",
  scope: "full",
  evidence: null,
  gap: EMPTY_GAP,
  config: "unchanged",
  compiled: { creates: [], rewrites: [] },
  regenerated: false,
  workflowRewrite: { kind: "none" },
  addDevDep: null,
  skillHomes: [],
  baseline: null,
  packageStep: {
    createPackageJson: false,
    gitignore: false,
    install: null,
    addsDependency: false,
    lockfile: null,
  },
  hookFiles: [],
} as const;

test("dryRunReport: a full run lists every write and ends by saying nothing was written", () => {
  const lines = dryRunReport(
    {
      ...DRY_FACTS,
      gap: { ...EMPTY_GAP, workflow: true, unspecced: ["CLAUDE.md"] },
      config: "create",
      compiled: { creates: ["CLAUDE.md"], rewrites: ["AGENTS.md"] },
      regenerated: true,
      addDevDep: "^60",
      skillHomes: ["agent/skills"],
    },
    "testbud:recommended",
  ).join("\n");
  // Guards: each planned write is named by its path.
  for (const path of [
    ".github/workflows/testbud.yml",
    "CLAUDE.md",
    "AGENTS.md",
    ".testbud/schema.json",
    ".testbudrc.json",
    "package.json",
    "agent/skills",
  ])
    assert.ok(lines.includes(path), path);
  assert.match(lines, /nothing was written/);
});

test("dryRunReport: a minimal run lists only its local writes, then what --full would add", () => {
  const lines = dryRunReport(
    {
      ...DRY_FACTS,
      scope: "minimal",
      evidence: ".testbudrc.json",
      gap: { ...EMPTY_GAP, workflow: true },
      config: "create",
      compiled: { creates: ["CLAUDE.md"], rewrites: ["AGENTS.md"] },
      regenerated: true,
    },
    "testbud:recommended",
  );
  const head = lines.slice(0, lines.indexOf(""));
  // Guards: the full setup's writes are never presented as this run's.
  assert.ok(
    !head.some((l) => l.includes(".testbudrc.json (")),
    head.join("\n"),
  );
  assert.ok(!head.some((l) => /compile|regenerate/.test(l)), head.join("\n"));
  assert.ok(lines.some((l) => l.includes("--full")));
});

test("dryRunReport: the package step lists every file it creates and the install it runs (#751)", () => {
  const lines = dryRunReport(
    {
      ...DRY_FACTS,
      packageStep: {
        createPackageJson: true,
        gitignore: true,
        install: "pnpm install",
        addsDependency: false,
        lockfile: "pnpm-lock.yaml",
      },
      hookFiles: [".codex/config.toml"],
    },
    "testbud:recommended",
  ).join("\n");
  // Guards: a dry run that hides a write, the install command or the lockfile it creates.
  for (const named of [
    "package.json",
    ".gitignore",
    "`pnpm install`",
    "pnpm-lock.yaml",
    ".codex/config.toml",
  ])
    assert.ok(lines.includes(named), named);
});

test("dryRunReport: an install that adds testbud says it writes package.json (#751)", () => {
  const preview = (addsDependency: boolean) =>
    dryRunReport(
      {
        ...DRY_FACTS,
        packageStep: {
          ...DRY_FACTS.packageStep,
          install: "npm install --save-dev testbud@^1",
          addsDependency,
        },
      },
      "testbud:recommended",
    ).join("\n");
  // Guards: a preview that hides the package.json edit the add makes.
  assert.ok(preview(true).includes("package.json"));
  assert.ok(!preview(false).includes("package.json"));
});

test("parseSetupArgs: --no-install turns the package install off", () => {
  // Guards: the offline escape hatch silently ignored.
  assert.equal(parseSetupArgs(["--no-install"]).install, false);
  assert.equal(parseSetupArgs([]).install, true);
});

test("dryRunReport: a forced workflow rewrite is listed as an overwrite (#797)", () => {
  const lines = (workflowRewrite: WorkflowRewrite) =>
    dryRunReport({ ...DRY_FACTS, workflowRewrite }, "testbud:recommended")
      .filter((l) => l.includes(".github/workflows/testbud.yml"))
      .join("\n");
  // Guards: each rewrite names the file and says it is overwritten.
  const swap = lines({ kind: "subcommand", sub: "old", replacement: "new" });
  assert.match(swap, /testbud old → testbud new/);
  assert.match(swap, /overwrites it/);
  assert.match(lines({ kind: "regenerate" }), /overwrites it/);
  assert.equal(lines({ kind: "none" }), "");
});

test("dryRunReport: --target previews the one spec it scaffolds", () => {
  const lines = dryRunReport(
    { kind: "spec", spec: "AGENTS.md.spec.ts" },
    "testbud:recommended",
  ).join("\n");
  assert.ok(lines.includes("AGENTS.md.spec.ts"));
  assert.match(lines, /nothing was written/);
});

test("dryRunReport: nothing to do says so", () => {
  const lines = dryRunReport(DRY_FACTS, "testbud:recommended");
  assert.match(lines[0] ?? "", /write nothing/);
});

test("parseSetupArgs reads --lint / --no-test / --harness", () => {
  const p = parseSetupArgs(["--lint", "--no-test", "--harness=claude,codex"]);
  assert.equal(p.lint, true);
  assert.equal(p.test, false);
  assert.equal(p.harness, "claude,codex");
  assert.equal(parseSetupArgs([]).lint, undefined);
  assert.equal(parseSetupArgs([]).test, undefined);
});

test("--ci-only: the explicit gate-only opt-in (no plugin, no spec, no test)", () => {
  assert.equal(parseSetupArgs(["--ci-only"]).ciOnly, true);
  assert.equal(parseSetupArgs([]).ciOnly, false);

  const plan = resolvePlan(parseSetupArgs(["--ci-only"]));
  assert.equal(plan.lint, true, "gate keeps the lint GATE");
  assert.equal(plan.test, false);
  assert.equal(plan.plugin, false);
  assert.equal(plan.scaffoldSpecs, false, "gate scaffolds no spec");
  assert.equal(plan.strict, false);
  // The gate-only invitation fires (it's a pure lint gate → invite to full later).
  assert.ok(gateOnlyInvitation(plan));

  // --ci-only wins over a conflicting default-strict: still minimal.
  assert.equal(
    resolvePlan(parseSetupArgs(["--ci-only", "--strict"])).strict,
    false,
  );

  // Bare `init` is UNCHANGED — full stays the default (gate is opt-in, no flip).
  assert.equal(resolvePlan(parseSetupArgs([])).scaffoldSpecs, true);

  // --ci-only settles the fork → never prompt over it (even at a TTY).
  assert.equal(shouldPrompt(parseSetupArgs(["--ci-only"]), true), false);
});

test("writesTestbudImport: the CI-only gate writes no file that imports testbud (#1162)", async () => {
  // Guards: --ci-only and the wizard's "gate" leave package.json and the
  // lockfile alone, because nothing they write imports testbud.
  assert.equal(
    writesTestbudImport(resolvePlan(parseSetupArgs(["--ci-only"]))),
    false,
  );
  const { ask } = fakeAsk({ "Setup mode": "gate" });
  const gate = { ...defaultPlan(false), ...(await collectSetupAnswers(ask)) };
  assert.equal(writesTestbudImport(gate), false);
  // Guards: a run that writes a spec or a starter test still declares testbud.
  assert.equal(writesTestbudImport(resolvePlan(parseSetupArgs([]))), true);
  assert.equal(
    writesTestbudImport(resolvePlan(parseSetupArgs(["--test"]))),
    true,
  );
  assert.equal(
    writesTestbudImport(resolvePlan(parseSetupArgs(["--lint"]))),
    true,
  );
});

test("parseSetupArgs: the old --verify/--testing/--pillars flags are gone", () => {
  // Clean break — they no longer select a pillar (treated as unknown flags).
  const p = parseSetupArgs(["--verify", "--testing"]);
  assert.equal(p.lint, undefined);
  assert.equal(p.test, undefined);
  const q = parseSetupArgs(["--pillars=test"]);
  assert.equal(q.lint, undefined);
  assert.equal(q.test, undefined);
});

test("resolvePlan: a positive pillar flag selects exactly that pillar", () => {
  assert.deepEqual(resolvePlan(parseSetupArgs(["--lint"])), {
    lint: true,
    test: false,
    gha: true,
    plugin: true,
    scaffoldSpecs: true,
    strict: false,
    force: false,
  });
  const t = resolvePlan(parseSetupArgs(["--test"]));
  assert.equal(t.lint, false);
  assert.equal(t.test, true);
  // both named → both on
  const both = resolvePlan(parseSetupArgs(["--lint", "--test"]));
  assert.equal(both.lint, true);
  assert.equal(both.test, true);
  // --no-* drops one from the default-both
  const noTest = resolvePlan(parseSetupArgs(["--no-test"]));
  assert.equal(noTest.lint, true);
  assert.equal(noTest.test, false);
});

test("resolvePlan: --no-gha / --no-plugin / --strict / --target", () => {
  const p = resolvePlan(
    parseSetupArgs(["--no-gha", "--no-plugin", "--strict"]),
  );
  assert.equal(p.gha, false);
  assert.equal(p.plugin, false);
  assert.equal(p.strict, true);
  // --target pins a bare lint-pillar spec → no harness scaffold
  assert.equal(resolvePlan(parseSetupArgs(["--target=AGENTS.md"])).test, false);
});

test("resolvePlan: interactive answers override flags/defaults", () => {
  const p = resolvePlan(parseSetupArgs([]), { test: false, plugin: false });
  assert.equal(p.test, false);
  assert.equal(p.plugin, false);
  assert.equal(p.lint, true); // untouched
});

test("resolvePlan: an interactive 'yes' to strict opts into the workflow tier", () => {
  // The recommended-default opt-out: a TTY human says yes → strict; a bare
  // non-interactive run (no answers) stays non-strict (structural-only floor).
  assert.equal(resolvePlan(parseSetupArgs([]), { strict: true }).strict, true);
  assert.equal(
    resolvePlan(parseSetupArgs([]), { strict: false }).strict,
    false,
  );
  assert.equal(resolvePlan(parseSetupArgs([])).strict, false); // no human asked
});

test("planPluginInstall: codex installs skills GLOBALLY (-g)", () => {
  const [codex] = planPluginInstall(["codex"]);
  assert.equal(codex.harness, "codex");
  // The cross-agent skills CLI with -g → ~/.agents/skills/, not the repo.
  assert.ok(codex.commands.some((c) => /skills add .* -a codex .* -g/.test(c)));
  // #dogfood-I2 + PR #114 CI: MUST scope with `-s <shipped>` so it doesn't leak
  // the repo's contributor-only .claude/skills/ into the user's global store —
  // AND the real `skills` CLI parses `-s` SPACE-separated (it consumes
  // consecutive non-dash args); a COMMA list is read as one literal skill name,
  // matches nothing, and the install exits 1. Parse the flag the SAME way the CLI
  // does and assert the tokens are EXACTLY the shipped skills, so a comma
  // regression or a bad name fails HERE (no network) rather than only in the e2e
  // tier that needs it.
  const cmd = codex.commands.find((c) => c.includes("skills add"));
  assert.ok(cmd, "codex plan includes a skills-add command");
  // Tokens start with a word char (a flag like `-g` starts with `-`), so the
  // capture stops at the next flag — otherwise `[\w-]` would swallow `-g`.
  const scoped = /-s ((?:[\w][\w-]* )*[\w][\w-]*) -/.exec(cmd);
  assert.ok(
    scoped,
    `-s must be a SPACE-separated skill list (comma is parsed as one bad name), got: ${cmd}`,
  );
  assert.deepEqual(
    scoped[1].split(" "),
    [...SHIPPED_SKILLS],
    "the -s list must be exactly the shipped skills",
  );
});

// eslint-disable-next-line local/no-harness-names -- planPluginInstall is keyed by init's harness names; these tests name the two it links for
const [LINK_CC, LINK_CX] = ["claude", "codex"] as const;

test("planPluginInstall: both shipped harnesses link the skills into the repo; a harness with no documented symlink support does not", () => {
  const plans = planPluginInstall([LINK_CC, LINK_CX, "some-other-harness"]);
  // Both vendors document that a symlinked skill folder is followed; a fresh
  // clone then has the skills as soon as `npm install` has run.
  assert.deepEqual(
    plans.map((p) => p.linkSkills),
    [true, true, false],
  );
});

test("planPluginInstall: no harness gets a global install that carries hooks (#751)", () => {
  const [plan] = planPluginInstall([LINK_CC]);
  // Guards: the hooks live in the repo's own settings now; a global plugin
  // install beside them would run every hook twice.
  assert.deepEqual(plan.commands, []);
  assert.equal(shouldRunGlobalInstall(plan, false), false);
});

test("shouldRunGlobalInstall: a global install that carries only skills is replaced by linked skills", () => {
  const [plan] = planPluginInstall([LINK_CX]);
  // Guards: the same skill twice (repo link + global copy) — Codex lists both.
  assert.equal(shouldRunGlobalInstall(plan, true), false);
  // Not linked (no package.json to install into) → the global store is the only way.
  assert.equal(shouldRunGlobalInstall(plan, false), true);
});

test("shouldPrompt: only a TTY human with unpinned choices", () => {
  const bare = parseSetupArgs([]);
  assert.equal(shouldPrompt(bare, true), true); // human, nothing pinned → ask
  assert.equal(shouldPrompt(bare, false), false); // agent/CI/pipe → never
  assert.equal(shouldPrompt(parseSetupArgs(["-y"]), true), false); // --yes
  assert.equal(
    shouldPrompt(parseSetupArgs(["--target=CLAUDE.md"]), true),
    false,
  ); // explicit target
  // every choice pinned via flags → nothing to ask
  assert.equal(
    shouldPrompt(
      parseSetupArgs(["--lint", "--test", "--no-gha", "--no-plugin"]),
      true,
    ),
    false,
  );
});

// --- mergeProjectConfig: what `testbud init` writes to .testbudrc.json ---

const RECOMMENDED = { extends: "testbud:recommended" } as const;

test("mergeProjectConfig: default init extends the recommended preset instead of writing rules", () => {
  const out = mergeProjectConfig(
    {},
    { harnesses: ["claude-code"], strict: false },
  );
  // No per-rule lines: the preset is read at load time, so a rule testbud adds
  // to it later reaches this repo on upgrade (#338).
  assert.deepEqual(out, { harnesses: { "claude-code": {} }, ...RECOMMENDED });
});

test("mergeProjectConfig: default does NOT gate require-instructions-spec (stays opt-in)", () => {
  const out = mergeProjectConfig({}, { harnesses: [], strict: false });
  assert.equal((out as { rules?: unknown }).rules, undefined);
});

test("mergeProjectConfig: --warn-only writes the structural rules at warn and no preset", () => {
  // Report-only promises nothing fails CI. Extending the preset would break that
  // promise the day a rule joins it, so the observe mode stays explicit.
  const out = mergeProjectConfig(
    {},
    { harnesses: ["claude-code"], strict: false, warnOnly: true },
  );
  const expected = Object.fromEntries(
    RECOMMENDED_RULES.map((r) => [r, "warn"]),
  );
  assert.deepEqual(out, { harnesses: { "claude-code": {} }, rules: expected });
});

test("mergeProjectConfig: --warn-only composes with --strict (workflow tier at warn)", () => {
  const out = mergeProjectConfig(
    {},
    { harnesses: ["claude-code"], strict: true, warnOnly: true },
  );
  const expected = Object.fromEntries(
    [...RECOMMENDED_RULES, ...WORKFLOW_RULES].map((r) => [r, "warn"]),
  );
  assert.deepEqual(out, { harnesses: { "claude-code": {} }, rules: expected });
});

test("mergeProjectConfig: test-only (lint:false) records harness but writes NO lint rules", () => {
  const out = mergeProjectConfig(
    {},
    { harnesses: ["claude-code"], strict: false, lint: false },
  );
  // Honors the positive-flag contract: `init --test` selects only the test
  // pillar, so neither the preset nor a rule is written.
  assert.deepEqual(out, { harnesses: { "claude-code": {} } });
});

test("mergeProjectConfig: lint:false with --strict still writes no rules", () => {
  const out = mergeProjectConfig(
    {},
    { harnesses: ["codex"], strict: true, lint: false },
  );
  assert.deepEqual(out, { harnesses: { codex: {} } });
});

test("mergeProjectConfig: array harness is recorded as-is", () => {
  const out = mergeProjectConfig(
    {},
    { harnesses: ["claude-code", "codex"], strict: false },
  );
  assert.deepEqual(Object.keys((out as { harnesses: object }).harnesses), [
    "claude-code",
    "codex",
  ]);
});

test("mergeProjectConfig: never clobbers an existing harness key", () => {
  // harness already set, but the preset is still added → writes.
  const out = mergeProjectConfig(
    { harnesses: { codex: {} } },
    { harnesses: ["claude-code"], strict: false },
  );
  assert.deepEqual(
    Object.keys((out as { harnesses: object }).harnesses),
    ["codex"],
    "kept",
  );
});

test("mergeProjectConfig: preserves other existing keys", () => {
  const out = mergeProjectConfig(
    { maxRules: 50 },
    { harnesses: ["codex"], strict: false },
  );
  assert.equal((out as { maxRules: number }).maxRules, 50);
  assert.deepEqual(Object.keys((out as { harnesses: object }).harnesses), [
    "codex",
  ]);
});

test("mergeProjectConfig: --strict adds the workflow-forcing tier on top of the preset", () => {
  const out = mergeProjectConfig(
    {},
    { harnesses: ["claude-code"], strict: true },
  );
  const expected = Object.fromEntries(WORKFLOW_RULES.map((r) => [r, "error"]));
  assert.deepEqual(out, {
    harnesses: { "claude-code": {} },
    ...RECOMMENDED,
    rules: expected,
  });
});

test("WORKFLOW_RULES is untested-*; nudge rules are NOT gated", () => {
  // A spec per instruction file moved to the preset (`testbud:recommended`):
  // one group owns each rule, so `--strict` does not write it a second time.
  assert.ok(!new Set<string>(WORKFLOW_RULES).has("require-instructions-spec"));
  assert.ok(WORKFLOW_RULES.includes("untested-skill"));
  // frontmatter-valid / skill-frontmatter are nudge-group — never gated, even --strict.
  assert.ok(
    !(WORKFLOW_RULES as readonly string[]).includes("frontmatter-valid"),
  );
  assert.ok(
    !(WORKFLOW_RULES as readonly string[]).includes("skill-frontmatter"),
  );
});

// The experimental group: `init` never writes it, in any mode — not even
// `--strict`, which is the reliable `workflow` group and must not drag checks
// measured as unreliable into CI. One group owns each rule.
test("no init mode turns the experimental group on", () => {
  for (const mode of [
    { strict: false },
    { strict: true },
    { strict: true, warnOnly: true },
    { strict: false, warnOnly: true },
  ]) {
    const out = mergeProjectConfig({}, { harnesses: ["h"], ...mode });
    const parsed = parseTestbudConfig(out);
    assert.ok(parsed.success);
    for (const r of EXPERIMENTAL_RULES)
      assert.equal(
        parsed.data.rules[r],
        false,
        `${r} stays off after init ${JSON.stringify(mode)}`,
      );
  }
});

test("mergeProjectConfig: a repo extending only testbud:experimental gets recommended first", () => {
  const out = mergeProjectConfig(
    { extends: "testbud:experimental" },
    { harnesses: ["h"], strict: false },
  );
  assert.deepEqual(out?.extends, [
    "testbud:recommended",
    "testbud:experimental",
  ]);
  // Already extending both (in any form): nothing to add.
  assert.equal(
    mergeProjectConfig(
      {
        harnesses: { h: {} },
        extends: ["testbud:experimental", "testbud:recommended"],
      },
      { harnesses: ["h"], strict: false },
    ),
    null,
  );
});

test("mergeProjectConfig: a setup that scaffolds no spec turns require-instructions-spec off", () => {
  // The gate-only choice (`--ci-only`, the wizard's "gate") declines specs; with
  // the preset's `error` its first `lint` would fail on every hand-written
  // instruction file. Declining is recorded, not re-asked.
  const gate = mergeProjectConfig(
    {},
    { harnesses: [], strict: false, specs: false },
  );
  assert.deepEqual(gate?.rules, { "require-instructions-spec": "off" });
  const kept = mergeProjectConfig(
    { rules: { "require-instructions-spec": "error" } },
    { harnesses: [], strict: false, specs: false },
  );
  assert.deepEqual(kept?.rules, { "require-instructions-spec": "error" });
  const full = mergeProjectConfig({}, { harnesses: [], strict: false });
  assert.equal(full?.rules, undefined);
});

test("mergeProjectConfig: never clobbers a user-set severity or an existing extends", () => {
  const out = mergeProjectConfig(
    {
      harnesses: { codex: {} },
      rules: { "subagent-tool-contract": "warn" },
    },
    { harnesses: ["codex"], strict: false },
  );
  assert.deepEqual(out, {
    harnesses: { codex: {} },
    rules: { "subagent-tool-contract": "warn" },
    ...RECOMMENDED,
  });
});

test("mergeProjectConfig: fully-satisfied config returns null (no write)", () => {
  const rules = Object.fromEntries(WORKFLOW_RULES.map((r) => [r, "error"]));
  assert.equal(
    mergeProjectConfig(
      { harnesses: { codex: {} }, ...RECOMMENDED, rules },
      { harnesses: ["codex"], strict: true },
    ),
    null,
  );
});

// --- collectSetupAnswers: the interactive Q&A, unit-tested via a fake ask ---

/** A fake `ask` that returns the scripted answer per matched question substring,
 *  else the default (simulating the user hitting Enter). Records the prompts. */
function fakeAsk(scripted: Record<string, string>): {
  ask: AskFn;
  asked: string[];
} {
  const asked: string[] = [];
  const ask: AskFn = (q, def) => {
    asked.push(q);
    const hit = Object.keys(scripted).find((k) => q.includes(k));
    return Promise.resolve(hit ? scripted[hit] : def);
  };
  return { ask, asked };
}

test("collectSetupAnswers: all defaults (user hits Enter) → full mode, both pillars, all on, strict", async () => {
  const { ask, asked } = fakeAsk({});
  assert.deepEqual(await collectSetupAnswers(ask), {
    lint: true,
    test: true,
    gha: true,
    plugin: true,
    strict: true,
    scaffoldSpecs: true, // "full" + strict scaffolds the invited spec
  });
  assert.equal(asked.length, 5, "asks mode, pillars, CI, plugin, strict");
});

test("gateOnlyInvitation: fires only for a pure gate (no plugin, no specs)", () => {
  // A pure gate (the wizard "gate" choice) → the one-line invitation to graduate.
  const gate = { ...defaultPlan(false), plugin: false, scaffoldSpecs: false };
  assert.match(gateOnlyInvitation(gate) ?? "", /choose 'full'/);
  // Plugin installed → not a pure gate → no invitation.
  assert.equal(gateOnlyInvitation(defaultPlan(false)), null);
  // Specs scaffolded but no plugin → still not a pure gate → no invitation.
  assert.equal(
    gateOnlyInvitation({ ...defaultPlan(false), plugin: false }),
    null,
  );
});

test("collectSetupAnswers: 'gate' mode → lint-only gate, nothing installed, one question", async () => {
  const { ask, asked } = fakeAsk({ "Setup mode": "gate" });
  assert.deepEqual(await collectSetupAnswers(ask), {
    lint: true,
    test: false,
    plugin: false,
    scaffoldSpecs: false,
    strict: false,
  });
  // Gate short-circuits: only the mode question is asked (no pillar/plugin/strict).
  assert.equal(asked.length, 1, "gate mode asks nothing further");
});

test("collectSetupAnswers: 'full' + declining strict → plugin + specs on, gate rules off", async () => {
  const { ask } = fakeAsk({ "Setup mode": "full", "a test per surface": "n" });
  const a = await collectSetupAnswers(ask);
  assert.equal(a.plugin, true);
  assert.equal(a.strict, false, "the workflow RULES are opt-out");
  // strict is a separate axis from whether a spec is scaffolded — full mode always
  // creates the spec (that's the full setup); strict only gates the workflow rules.
  assert.equal(a.scaffoldSpecs, true);
});

test("collectSetupAnswers: 'lint' pillar → test off", async () => {
  const { ask } = fakeAsk({ "which pillars": "lint" });
  const a = await collectSetupAnswers(ask);
  assert.equal(a.lint, true);
  assert.equal(a.test, false);
});

test("collectSetupAnswers: 'test' pillar → lint off", async () => {
  const { ask } = fakeAsk({ "which pillars": "test" });
  const a = await collectSetupAnswers(ask);
  assert.equal(a.lint, false);
  assert.equal(a.test, true);
});

test("collectSetupAnswers: declining CI / plugin / strict is honored", async () => {
  const { ask } = fakeAsk({
    "Wire CI": "n",
    "skills + hooks": "n",
    "a test per surface": "n",
  });
  const a = await collectSetupAnswers(ask);
  assert.equal(a.gha, false);
  assert.equal(a.plugin, false);
  assert.equal(a.strict, false, "opts OUT of the workflow tier");
  assert.equal(a.lint, true, "structural gating still set up");
});

// --- re-running init on an adopted repo (#338) ---

test("adoptionState: a set-up .testbudrc.json or a spec beside an instruction file means adopted", () => {
  const absent = projectConfigState(null);
  assert.deepEqual(adoptionState({ config: absent, specs: [] }), {
    kind: "fresh",
  });
  assert.deepEqual(
    adoptionState({
      config: projectConfigState('{"maxRules":200}'),
      specs: [],
    }),
    { kind: "adopted", evidence: ".testbudrc.json" },
  );
  assert.deepEqual(
    adoptionState({ config: absent, specs: ["CLAUDE.md.spec.ts"] }),
    { kind: "adopted", evidence: "CLAUDE.md.spec.ts" },
  );
});

test("adoptionState: a .testbudrc.json of remembered answers only is not a setup (#1159)", () => {
  // Guards: #1159 audit's remembered no (`audit.measure: false`) turning init minimal.
  for (const text of [
    '{"audit":{"measure":false}}',
    '{"nudge":"dismissed"}',
    '{"$schema":"x","audit":{"measure":false},"nudge":"dismissed"}',
    "{}",
  ]) {
    const config = projectConfigState(text);
    assert.deepEqual(config, { kind: "answers-only" }, text);
    assert.deepEqual(adoptionState({ config, specs: [] }), { kind: "fresh" });
  }
  // A spec still decides, whatever the config holds.
  assert.deepEqual(
    adoptionState({
      config: projectConfigState('{"audit":{"measure":false}}'),
      specs: ["CLAUDE.md.spec.ts"],
    }),
    { kind: "adopted", evidence: "CLAUDE.md.spec.ts" },
  );
});

test("projectConfigState: any other key is a setup; a file that is not a JSON object is unreadable and adopted", () => {
  assert.deepEqual(
    projectConfigState(
      '{"audit":{"measure":false},"extends":"testbud:recommended"}',
    ),
    { kind: "set-up" },
  );
  for (const text of ["", "{", "[]", "null", '"x"']) {
    const config = projectConfigState(text);
    assert.deepEqual(config, { kind: "unreadable" }, text);
    // Guards: a malformed user config read as fresh, so init's full path would rewrite it.
    assert.deepEqual(adoptionState({ config, specs: [] }), {
      kind: "adopted",
      evidence: ".testbudrc.json",
    });
  }
});

test("rerunScope: a fresh repo is always the full setup", () => {
  assert.equal(rerunScope(parseSetupArgs([]), { kind: "fresh" }), "full");
});

test("rerunScope: an adopted repo is minimal unless a flag asks for more", () => {
  const adopted = { kind: "adopted", evidence: ".testbudrc.json" } as const;
  for (const narrowing of [[], ["--yes"], ["--no-gha"], ["--harness=other"]]) {
    assert.equal(
      rerunScope(parseSetupArgs(narrowing), adopted),
      "minimal",
      narrowing.join(" "),
    );
  }
  for (const widening of [
    ["--full"],
    ["--strict"],
    ["--ci-only"],
    ["--warn-only"],
    ["--force"],
    ["--target=AGENTS.md"],
    ["--lint"],
    ["--test"],
  ]) {
    assert.equal(
      rerunScope(parseSetupArgs(widening), adopted),
      "full",
      widening.join(" "),
    );
  }
});

test("missingTestbudDevDep: adds only when no field declares testbud, never edits a pin", () => {
  assert.deepEqual(
    missingTestbudDevDep({ devDependencies: { eslint: "^9" } }, "^34"),
    { eslint: "^9", testbud: "^34" },
  );
  assert.equal(
    missingTestbudDevDep({ devDependencies: { testbud: "^33.3.0" } }, "^34"),
    null,
  );
  assert.equal(
    missingTestbudDevDep({ dependencies: { testbud: "github:x/y" } }, "^34"),
    null,
  );
});

test("keptTestbudSpecNote: names the upgrade only when the kept spec differs (#750)", () => {
  // Guards: a declaration that differs gets an upgrade hint, never a rewrite.
  assert.match(
    keptTestbudSpecNote({ devDependencies: { testbud: "^33.3.0" } }, "^34") ??
      "",
    /testbud@\^33\.3\.0.*npm install -D testbud@\^34/,
  );
  assert.match(
    keptTestbudSpecNote({ dependencies: { testbud: "github:x/y" } }, "^34") ??
      "",
    /testbud@github:x\/y/,
  );
  // Guards: nothing to say when it already matches, is absent, or is testbud itself.
  assert.equal(
    keptTestbudSpecNote({ devDependencies: { testbud: "^34" } }, "^34"),
    null,
  );
  assert.equal(keptTestbudSpecNote({}, "^34"), null);
  assert.equal(
    keptTestbudSpecNote(
      { name: "testbud", devDependencies: { testbud: "^1" } },
      "^34",
    ),
    null,
  );
});

const NO_GAP = {
  workflow: false,
  config: "has-preset",
  harnessTest: null,
  unspecced: [],
  generated: false,
  installs: [],
} as const;

test("fullSetupFollowUps: nothing missing prints nothing", () => {
  assert.deepEqual(fullSetupFollowUps(NO_GAP), []);
});

test("fullSetupFollowUps: names each missing piece, then the flag", () => {
  const lines = fullSetupFollowUps({
    ...NO_GAP,
    workflow: true,
    config: "no-preset",
    unspecced: ["CLAUDE.md"],
  });
  assert.equal(lines[0], "A full setup would also:");
  assert.ok(lines.some((l) => l.includes(".github/workflows/testbud.yml")));
  assert.ok(lines.some((l) => l.includes('"extends": "testbud:recommended"')));
  assert.ok(lines.some((l) => l.includes("1 hand-written file(s): CLAUDE.md")));
  assert.match(lines.at(-1) ?? "", /npx testbud init --full/);
});

test("starterHarnessName: TypeScript whenever something can run it, else JavaScript", () => {
  assert.equal(starterHarnessName(true, undefined), "testbud.harness.ts");
  assert.equal(starterHarnessName(true, "{}"), "testbud.harness.ts");
  assert.equal(
    starterHarnessName(true, '{"type":"module"}'),
    "testbud.harness.ts",
  );
  assert.equal(starterHarnessName(false, undefined), "testbud.harness.mjs");
  assert.deepEqual(STARTER_HARNESS_NAMES, [
    "testbud.harness.ts",
    "testbud.harness.mts",
    "testbud.harness.mjs",
  ]);
});

test("starterHarnessName: an explicit CommonJS package gets .mts, which Node runs as ESM", () => {
  // Node reads `.ts` in a `"type": "commonjs"` package as CommonJS, and the
  // starter's `import` then throws; `.mts` is ESM whatever the package says.
  assert.equal(
    starterHarnessName(true, '{"type":"commonjs"}'),
    "testbud.harness.mts",
  );
  // With nothing able to run TypeScript the answer stays JavaScript.
  assert.equal(
    starterHarnessName(false, '{"type":"commonjs"}'),
    "testbud.harness.mjs",
  );
});

test("fullSetupFollowUps: names the starter file it would scaffold", () => {
  const lines = fullSetupFollowUps({
    ...NO_GAP,
    harnessTest: "testbud.harness.ts",
  });
  assert.ok(
    lines.some((l) => l.includes("scaffold testbud.harness.ts")),
    lines.join("\n"),
  );
});

// init's harness question at a terminal (#1025): pre-selected from the repo's
// own files, Enter accepts it, and an answer naming no harness chooses nothing.
const KNOWN = ["alpha", "beta"] as const;
const lower = (s: string): string => s.trim().toLowerCase();

/** An AskFn that answers `reply` (Enter = the default) and records the question. */
function replying(reply: string): AskFn & { readonly asked: string[] } {
  const asked: string[] = [];
  const fn = (q: string, def: string): Promise<string> => {
    asked.push(q);
    return Promise.resolve(reply === "" ? def : reply);
  };
  return Object.assign(fn, { asked });
}

test("collectHarnessAnswer: Enter accepts the harness the repo's own files point at", async () => {
  const ask = replying("");
  const names = await collectHarnessAnswer(ask, {
    known: KNOWN,
    defaults: ["beta"],
    normalize: lower,
  });
  // Guards: the pre-selection is the evidence, never the registry's first harness.
  assert.deepEqual(names, ["beta"]);
  assert.equal(ask.asked.length, 1);
});

test("collectHarnessAnswer: a typed list is normalized and de-duplicated", async () => {
  const names = await collectHarnessAnswer(replying(" Alpha, beta,alpha "), {
    known: KNOWN,
    defaults: [],
    normalize: lower,
  });
  assert.deepEqual(names, ["alpha", "beta"]);
});

test("collectHarnessAnswer: no own files and Enter, or an unknown name, chooses nothing", async () => {
  for (const [reply, defaults] of [
    ["", []],
    ["gamma", ["alpha"]],
    ["alpha,gamma", []],
  ] as const) {
    const names = await collectHarnessAnswer(replying(reply), {
      known: KNOWN,
      defaults,
      normalize: lower,
    });
    // Guards: init writes nothing rather than guess (#1025 P0).
    assert.equal(names, undefined, `${reply} / ${defaults.join(",")}`);
  }
});

// ── init's sandbox step ────────────────────────────────────────────────────

const NO_PACKAGES: SandboxAvailability = {
  kind: "unusable",
  missing: [{ kind: "packages", names: ["bwrap", "socat"] }],
};

function initFacts(
  over: Partial<SandboxInitFacts> & { availability?: SandboxAvailability },
): SandboxInitFacts {
  const availability = over.availability ?? NO_PACKAGES;
  return {
    release: { os: "linux", distro: "ubuntu", root: false },
    prompted: true,
    probe: () => availability,
    ...over,
  };
}

test("sandboxInitStep: headless never asks, it prints the cure", () => {
  const step = sandboxInitStep(initFacts({ prompted: false }));
  // Guards: smooth adoption — an agent, CI or piped init never hangs on a question.
  assert.equal(step.kind, "print");
  if (step.kind !== "print") return;
  assert.ok(step.lines.some((l) => l.includes("apt-get install")));
});

test("sandboxInitStep: at a terminal, missing packages are one question", () => {
  const step = sandboxInitStep(initFacts({}));
  assert.equal(step.kind, "ask");
  if (step.kind !== "ask") return;
  // Guards: a yes runs exactly the distro's package command, nothing else.
  assert.deepEqual(step.commands, ["sudo apt-get install -y bubblewrap socat"]);
  assert.deepEqual(step.printed, []);
});

test("sandboxInitStep: machine-wide AppArmor and sysctl changes are only printed", () => {
  const step = sandboxInitStep(
    initFacts({
      availability: {
        kind: "unusable",
        missing: [
          { kind: "packages", names: ["socat"] },
          { kind: "userns-apparmor" },
          { kind: "userns-sysctl", knob: "user.max_user_namespaces" },
        ],
      },
    }),
  );
  assert.equal(step.kind, "ask");
  if (step.kind !== "ask") return;
  // Guards: only package installs are ever run for the user.
  assert.ok(step.commands.every((c) => c.includes("apt-get install")));
  assert.ok(step.printed.some((l) => l.includes("apparmor")));
  assert.ok(step.printed.some((l) => l.includes("sysctl")));
});

test("sandboxInitStep: nothing runnable means no question, even at a terminal", () => {
  // Guards: an unknown distro has no package command to run, so init only prints.
  assert.equal(
    sandboxInitStep(
      initFacts({ release: { os: "linux", distro: "unknown", root: false } }),
    ).kind,
    "print",
  );
  assert.equal(
    sandboxInitStep(
      initFacts({
        availability: {
          kind: "unusable",
          missing: [{ kind: "userns-apparmor" }],
        },
      }),
    ).kind,
    "print",
  );
});

test("sandboxInitStep: usable, or macOS without a probe, is one ready line", () => {
  assert.equal(
    sandboxInitStep(initFacts({ availability: { kind: "usable" } })).kind,
    "ready",
  );
  const probes: number[] = [];
  const mac = sandboxInitStep({
    release: { os: "darwin" },
    prompted: true,
    probe: () => {
      probes.push(1);
      return NO_PACKAGES;
    },
  });
  assert.equal(mac.kind, "ready");
  // Guards: macOS always has Seatbelt, so init does not start a probe there.
  assert.equal(probes.length, 0);
});
