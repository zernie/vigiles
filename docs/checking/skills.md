# Checking skills

A skill is a `SKILL.md` the harness lists to the model by its `description`.
The model, not the harness, decides when to load it. That splits the checks in
two: whether the skill is **well-formed and loads** has a written answer (a
test), and whether it **fires** on the right prompts only a real model can tell
you (an eval). See [Test or eval?](../harness-testing.md#test-or-eval).

Cheapest first:

| step              | proves                                                                           | needs                                             |
| ----------------- | -------------------------------------------------------------------------------- | ------------------------------------------------- |
| 1. static         | the frontmatter parses, the description is present (20+ characters) and distinct | nothing                                           |
| 2. test           | the skill resolves in the real harness and stays inside its tools                | the `claude` CLI (no key); not available on Codex |
| 3a. eval, firing  | the description fires on the right prompts and not the wrong ones                | a real model                                      |
| 3b. eval, outcome | the skill changes or improves what the agent produces                            | a real model                                      |

## 1. Static: `vigiles lint` / `vigiles audit`

Reads the skill files. Nothing runs.

- [`skill-missing-fence`](../rules/skill-missing-fence.md) — `SKILL.md` opens with a `---` fence; without it the frontmatter loads as body and the skill never fires.
- [`frontmatter-valid`](../rules/frontmatter-valid.md) — the `---` block parses as YAML.
- [`skill-frontmatter`](../rules/skill-frontmatter.md) — an explicit `name` and `description`.
- [`description-overlap`](../rules/description-overlap.md) — no two model-invocable skills have near-identical descriptions, so the wrong one does not fire.
- [`skill-description-budget`](../rules/skill-description-budget.md) — the description is not so long the trigger is buried.
- [`context-creep`](../rules/context-creep.md) — the skill listing the harness loads at session start fits the harness's limit.
- [`lethal-trifecta`](../rules/lethal-trifecta.md) — no skill's tools hold all three legs of the lethal trifecta at once: reading private data, taking in untrusted content, and sending data out (the audit's Safety ring).
- [`untested-skill`](../rules/untested-skill.md) — the skill ships with a test or eval.
- Off by default: [`require-skill-spec`](../rules/require-skill-spec.md) (a `.spec.ts` behind each skill), and the experimental [`skill-resource-resolves`](../rules/skill-resource-resolves.md) and [`instruction-reference-resolves`](../rules/instruction-reference-resolves.md) (paths the skill names exist; never graded).

Static checks can say a description is _usable_ (present, and 20 characters or
longer; `audit` scores a shorter one as unable to trigger). They cannot say it _fires_:
that is decided by a model at run time, which is why step 3a exists.

## 2. Test: deterministic, no model

`runHarnessTest` loads the skill the way a real session does, against a
scripted model. `check.skill(id)` asserts the skill resolved without error.
`readSkillContract` reads the skill's own `allowed-tools:` and returns ready
checks, so the tools it claims are verified rather than restated.
→ [`runHarnessTest`](../harness-testing.md#test-the-assembled-machine-runharnesstest),
[Check a skill against its own `allowed-tools:`](../api/vigiles.md#check-a-skill-against-its-own-allowed-tools)

A skill of your own project, in `.claude/skills/<name>/`, is your own code: it
runs direct, with no sandbox. Run the test inside a git repository (the run
copies the project as git sees it):

```ts
import { readSkillContract, runHarnessTest, assertChecks } from "vigiles";
import { claudeCodeAdapter } from "vigiles/harness/claude-code";

const c = readSkillContract(".claude/skills/my-skill"); // c.id is "my-skill"
const trace = await runHarnessTest(claudeCodeAdapter, {
  project: { dir: "." },
  prompt: "/my-skill",
  allowedTools: [`Skill(${c.id})`, "Read"],
  model: [
    { tool: "Skill", input: { skill: c.id } },
    { tool: "Read", input: { file_path: "README.md" } },
    { text: "done" },
  ],
});
assertChecks(trace, [c.activation, ...c.surface]);
```

### No `claude` CLI? Skip instead of failing

`runHarnessTest` needs the `claude` CLI on `PATH`. Without it the run throws
(`WorkspaceRefusalError: … cannot read a version from claude-code --version`)
and `vigiles test` reports the file as **failed** (exit `1`). A machine that
should not run this tier, such as a CI job without `claude`, needs the test to
say so. Check first and call `skip(reason)` from `vigiles`:

```ts
import { spawnSync } from "node:child_process";
import { skip } from "vigiles";

if (spawnSync("claude", ["--version"]).error) skip("no claude CLI on PATH");
// ...then the runHarnessTest call above
```

The script exits `77` and `vigiles test` prints `⊘ … SKIPPED`, still exit `0`.
Add `--no-skip` in a CI job that must run this tier, so a skip fails it.

A skill shipped in a plugin is loaded as an extension, and an extension is
always treated as foreign code: its hooks run [confined](../safety.md#host-confinement-in-depth-whats-isolated-whats-recorded), and
with no sandbox installed the run refuses. Pass `sandbox: false` only for a
plugin you trust.

```ts
const c = readSkillContract("skills/my-skill"); // c.id is "<plugin>:my-skill"
const trace = await runHarnessTest(claudeCodeAdapter, {
  project: { files: {} },
  extensions: [{ kind: "plugin", dir: "." }],
  prompt: "/my-skill",
  allowedTools: [`Skill(${c.id})`, "Read"],
  model: [
    { tool: "Skill", input: { skill: c.id } },
    { tool: "Read", input: { file_path: "README.md" } },
    { text: "done" },
  ],
});
```

The scripted model loads the skill because the script says so. This proves
the wiring and the tool surface, never that a real model would pick it.

A skill with `vigiles:gate` markers has one more deterministic check. Its gate
ladder is the list of commands those markers name (for example `npm test`), run
in order and stopping at the first failure. Run it from a test with
`runScript("npx vigiles hook-runtime run-skill skills/my-skill/SKILL.md")` and
assert the exit code (0 passed, 2 blocked). It is the one
[runtime entrypoint](../cli.md#hook-runtime-kind--runtime-entrypoints-not-typed-by-hand)
meant to be called from a test.
→ [Testing a skill](../skills.md#testing-a-skill)

## 3. Eval: real model

**3a. Does it fire?** `measureTriggerRate` sends prompts that should reach the
skill (recall) and prompts that should not (precision) to a real model, and
reports the rate across trials. It stubs skill bodies by default, so it
measures selection only.
→ [Measure a skill fires](../harness-testing.md#eval-measure-a-skill-fires-measuretriggerrate),
[options](../api/eval.md#measuretriggerrate-options)

`vigiles audit`, run interactively, can measure every model-invocable skill at
once with generated prompts, after asking once for consent
([lint vs audit](../cli.md#lint-vs-audit--gate-vs-report)).

**3b. Does it help?** `runEval` scores the agent's output with the skill, or
compares with and without it.
→ [`runEval`](../harness-testing.md#eval-measure-a-change-moves-behaviour-runeval),
[one runner, two choices](../api/eval.md#runeval-one-runner-two-choices),
[Evals](../evals.md)

## On Codex

From [What works on Codex](../harnesses.md#what-works-on-codex):

- `lint` and the deterministic `audit` on `SKILL.md` work.
- Skill firing in `runHarnessTest` is **not observable** (`codex exec` runs
  without `--json`); the run says so instead of reporting a miss.
- `measureTriggerRate` is partial and experimental: firing is inferred from a
  `SKILL.md` read, so the number can be wrong in both directions.
- `runEval` does not run on Codex.

## See also

- [Skills](../skills.md) — authoring a skill, gates, companion files.
- Other surfaces: [hooks](hooks.md) · [subagents](subagents.md) · [instruction files](instruction-files.md) · [output styles](output-styles.md)
