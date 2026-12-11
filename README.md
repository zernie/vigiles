<!--
  README DIRECTION — read before editing; keep changes aligned.
  Front door + marketing asset for someone who lives in Claude Code / Codex.
  Optimize for a phone-skimmer who must come away knowing WHAT IT IS and wanting
  to run it — never scared off. Validated by a 6-persona cold-read (2026-07):
  newcomer / power-user / plugin-author / skeptical-senior / decision-maker /
  Codex-user. The fixes below trace to that review — don't regress them.

  NEVER SCARE ON COST (founder direction 2026-12-04). testbud does nothing that
  should worry anyone: audit, lint, test and init use no model and cost nothing.
  A model is used only by OPTIONAL features the reader starts (eval, and the
  skill-firing check `audit` asks about first), and by default it runs on their
  own Claude subscription or Codex login. So the README says plainly that model
  use is optional, never leads with money or warnings, and never names
  ANTHROPIC_API_KEY or per-token billing: that detail lives in docs/evals.md
  ("The billed-to line"), where someone running an eval reads it.

  HOOK = FELT PAIN, then breadth (founder direction 2026-07). Bold tagline is a
  specific second-person pain: "You have a rule your agent follows half the time
  — and no way to know which one." It's rhetorical (the reader's own uncertainty),
  NOT an ecosystem stat — do NOT reintroduce a bare "%"/number in the tagline (the
  doc mocks uncited stats: "'65% fewer tokens.' Says who?", so a fake stat up top
  reads as hypocrisy). Dev-native CRAFT bait, NOT enterprise fear (OSS dev tool,
  not a security product). The report-card + 5 rings RIGHT BELOW show the breadth
  so the specific hook doesn't read as narrow.

  DEFINE "HARNESS" on first use (the load-bearing noun, used ~15×) — gloss it as
  "the CLAUDE.md/AGENTS.md rules, skills, subagents, and hooks steering your
  agent." 4 of 6 personas bounced on it being undefined. Keep the gloss.

  INSTRUCTION-NEUTRAL NOUNS (Codex was the lowest score): body copy says CLAUDE.md
  OR AGENTS.md, never CLAUDE.md alone. The tagline may keep punch, but Codex must
  appear within the first sentence or two (the harness gloss names AGENTS.md), and
  every "adopts your CLAUDE.md"/"verifies your CLAUDE.md" gets "or AGENTS.md".

  CATEGORY = A TOOL YOU RUN (ESLint/Lighthouse/npm audit class), NOT a framework,
  NOT a lib-collection. The FAQ says this outright — it's the #1 thing that scares
  people off. The library/subpath exports are the automation door for the 5%.

  AUDIT vs LINT — ONE CONSISTENT, ACCURATE STORY (a persona caught 3 conflicting
  answers): `lint` = the CI gate on the deterministic checks; a finding at `error` fails
  the build, and `init` raises the structural group to `error` (Proofs 1 & 2). The two
  OVERLAP, they are not the same set: `testbud:` marks, spec refs and linter-rule checks
  are lint-only; `audit` grades the harness-loaded surfaces in rings, plus two opt-in
  LIVE checks (MCP connects? skills fire?). Never write "lint runs the same checks as audit". Do NOT claim lint gates the lethal-trifecta Safety flag
  (it's an audit ring, not a default gating rule) and do NOT say lint is
  refs-only. The table row, the reconciliation line, and the Lint subsection must
  all agree.

  SPINE = proof/demo-led. Real, screenshotable catches on shipped plugins, THEN
  mechanism. Every proof traces to a real dogfood run (research/audit-captures/) — NEVER
  fabricate one. Order = most-RELATABLE first (broken tool ref → skill collision →
  rules-not-enforced → secrets-exfil gotcha LAST as the bite). The intro triplet
  maps to the three "vibes break silently" proofs (1, 2, 4); Proof 3 (your rules →
  enforced) pays off the TAGLINE's rule-follows-half-the-time pain. Security is ONE
  dev-native GOTCHA proof, never the brand. Add a repro
  line ("run `npx testbud audit <path-to-repo>` for your own") + a one-line note that
  examples use CC subagents but the checks run on Codex too. FALSE CONFIDENCE is
  the coined term (a guard that looks like it works and silently doesn't), defined
  once in the Test section.

  FUNNEL: "How it works" opens with the audit/lint/test/eval verb-map table — the
  load-bearing "one tool, not four" fix. Frame it vibes → verified. Name that
  init/compile/eject manage the spec layer (personas noticed the verb-count gap).

  DON'T SHAME OSS: catches are ANONYMIZED (no obra/superpowers, madappgang,
  claude-flow by name) — real names live only in research/audit-captures/.
  Guard/compiled-hooks stay PARKED FOR LAUNCH as a hero section; the 2/7→7/7 finding is
  surfaced as ONE supporting, receipts-linked evidence line under Proof 4 (→
  docs/compiled-hooks.md §disler battery + src/hook-dogfood.test.ts) — reachable
  evidence under the Lighthouse umbrella, not the hero, not the brand.

  WEBSITE (added 2026-07-22): testbud.dev is the LIVE interactive demo (grade any
  repo in the browser). The README is the AGENT's install door + the GitHub/npm
  landing — it LINKS to the site prominently (hero line + badge + the catches CTA
  + quick-start + docs) rather than re-embedding the whole proof. The 4 detailed
  Proof narratives were COLLAPSED to a 4-bullet list that leans on the live demo +
  docs/what-testbud-catches.md (the site + that doc own the depth). Don't re-expand
  them here; deepen them on the site or in docs instead. Split of labour: site =
  marketing/try, README = install + 60-sec what, docs/ = the shared HOW.

  RULES: lead with the reader's CONCRETE PAIN; ≤ ~3-line paragraphs; ONE bold per
  block; ONE idea per sentence; NO internal vocabulary (moat/flywheel) / NO
  research/ links / NO enterprise/national-interest framing — name the user
  benefit; ~220-line body cap; push depth into docs/ and LINK it.

  ONE PICTURE, READABLE ON A PHONE (2026-12-04). The only report picture is
  testbud-audit-terminal.png, rendered from a real audit run by
  tools/render-audit-image.ts and cut to the score rows (under 50 columns, nothing wrapped) so its text is
  ~11px on a 390px phone. Never add a second picture of the same report, and never a wide
  one: GitHub shrinks it to fit and the reader has to open it in a new tab.
-->

<p align="center">
  <img src="logo.png" width="140" alt="testbud logo" />
</p>

<h1 align="center">testbud</h1>

<p align="center">
  <strong>You have a rule your agent follows half the time, and no way to know which one.</strong>
</p>

<p align="center">
  Check that your CLAUDE.md or AGENTS.md, skills and hooks are real, then test that they work.
</p>

<p align="center">
  <a href="https://testbud.dev"><strong>▶ Grade any public repo live at testbud.dev</strong></a>, in your browser with nothing to install.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/testbud"><img src="https://img.shields.io/npm/v/testbud?color=orange" alt="npm version" /></a>
  <a href="https://github.com/zernie/testbud/actions"><img src="https://img.shields.io/github/actions/workflow/status/zernie/testbud/ci.yml?branch=main" alt="CI" /></a>
  <a href="https://github.com/zernie/testbud/blob/main/LICENSE"><img src="https://img.shields.io/github/license/zernie/testbud" alt="License" /></a>
</p>

---

Your **harness** is the CLAUDE.md or AGENTS.md rules, skills, subagents and hooks steering your agent ([glossary](docs/README.md#glossary)). Nobody checks it, and it breaks silently mid-task:

- A subagent is wired to a tool that doesn't exist.
- Skills that look alike send your agent to the wrong one.
- A helper can quietly read your secrets and send them out.

testbud[^name] checks that every linter rule, file, script and tool your harness names exists and is switched on. It is built and tested on Claude Code, and Codex support is [WIP (work in progress)](docs/harnesses.md#what-works-on-codex). Run one read-only command in any repo. It doesn't need a key or a config file:

```bash
npx testbud audit
```

**It's free, and AI is optional.** `audit` only reads your files on your machine (macOS or Linux, Node 22.12+). No AI, no tokens. If you want, testbud can also use AI to test your skills: `testbud eval`, or a check of whether your skills fire, which `audit` asks about first. That runs on the Claude or Codex subscription you already have.

Here's the score it gives one of testbud's own test projects ([how the grade works](docs/audit.md#how-the-grade-is-computed)):

<!-- Rendered from a real run by `node tools/render-audit-image.ts`; a test fails when the audit's output no longer matches it. -->
<p align="center">
  <img src="testbud-audit-terminal.png" width="432" alt="Terminal output of testbud audit. Truthfulness scores 92, Triggering 100, Structure 85 and Safety 90. Harness health is D, 67 out of 100: 100 minus 8 for Truthfulness, 15 for Structure and 10 for Safety." />
</p>

## What it caught

Real problems in public Claude Code plugins. Every file was valid markdown. It just did the wrong thing.

### A tool your agent doesn't have

A subagent lists a tool that isn't available to it. Claude Code drops it without a word, and the agent works without it.

### Two skills that look the same

Two skill descriptions say nearly the same thing, so the agent picks the wrong one. One popular plugin has 45 such pairs.

### A rule nothing enforces _(experimental)_

Your CLAUDE.md says "always use `eqeqeq`". Your ESLint config has it turned off.

### A helper that can leak your secrets

A subagent can read your files, read web pages, and send data out. One poisoned page is enough to make it post your `.env` somewhere.

---

**[▶ Try it on any repo at testbud.dev](https://testbud.dev)** · **[Everything it checks →](docs/what-testbud-catches.md)** · the six report categories are in **[the audit guide](docs/audit.md#the-six-rings)**.

## Quick start

**1. See what's wrong.** This only reads your files and needs no setup. You can also try it in your browser at **[testbud.dev](https://testbud.dev)**.

```bash
npx testbud audit
```

**2. Set it up** once you like what you see. Paste this into Claude Code:

```text
Set up testbud in this repo: run `npx testbud init` and accept the defaults. If I
already have a CLAUDE.md or AGENTS.md, audit it and show me which references are
stale and which of my rules aren't enforced. Then write + run one harness test for
a hook or skill of mine. Don't run a real-model eval without asking me first.
```

Or run it yourself:

```bash
npx testbud init
```

It adds a CI check and testbud's skills and hooks as plain files you commit, so `git revert` undoes them. If it turned your CLAUDE.md into a spec, `npx testbud eject` hands the file back as you wrote it, plus one marker line.

**Tests run in a sandbox.** macOS has one built in; on Linux, install `bubblewrap` and `socat` first, or `npx testbud test` refuses your hook tests and prints the command. **[Set up the sandbox →](docs/safety.md#set-up-the-sandbox)**

`init` asks questions in a terminal and never asks in CI or when an agent runs it (or pass `--yes`). Package managers, monorepos and Yarn PnP: **[how the install works →](docs/install.md)**.

**Set up with vigiles, testbud's former name?** Run `npx testbud migrate` once. **[What it changes →](docs/cli.md#migrate-moving-a-repo-from-vigiles-to-testbud)**

**Only want the CI check?** For a repo that already has its own setup, or isn't JavaScript: `npx testbud init --ci-only` adds the check and installs nothing. **[Which one to pick →](docs/install.md#non-interactive-setup-agents--ci)**

**An AI agent doing this?** Run these in order. None of them uses a model:

```bash
npx testbud audit --json --no-open   # the grade as JSON; exit 0 even on a bad grade, 2 if there is nothing to audit
npx testbud init --yes               # adds the package to devDependencies and installs it
npx testbud test                     # runs every *.harness.* file; exit 0 = all passed, 1 = a failure, no test found, or no sandbox (it prints the fix), 2 = a bad flag
```

Ask the user before `npx testbud eval`: it runs a real model on their Claude subscription (or their Codex login). **[The full agent path →](docs/README.md#for-ai-agents-install-testbud-and-test-my-skills)**

On Codex, the checks on `AGENTS.md` are the same as on `CLAUDE.md`. Checks for things Codex doesn't have (`@` imports, subagents) don't run, testing works differently, and a few gaps are silent (the edit-hook nudges, for one). **[What works on Codex →](docs/harnesses.md#what-works-on-codex)**

### After `init`, your agent does the work

`init` installs **skills and hooks**, so you ask in plain English and the agent does it. You don't write specs or wire hooks:

- _"test my skills"_ picks the cheapest kind of test that can answer, writes it **and runs it** (`test-harness`). A real-model result is saved to a file CI can check.
- _"harden my rules"_ turns rules written in prose into real linter rules (`strengthen`).
- _"add a rule to my CLAUDE.md"_ edits the file and recompiles it (`edit-spec`).

The **hooks** remind the agent as it works: mark a linter rule it mentions so testbud can check it, or rerun a test whose result went stale.

<details>
<summary>What <code>init</code> sets up</summary>

- **Checks and tests** by default. Pick one with `--lint` or `--test`.
- **Your existing CLAUDE.md, AGENTS.md, skills and subagents stay as they are.** `audit` and `lint` read them as they are. The few checks that need a typed spec get one set up next to your files. `compile` writes your CLAUDE.md back with one header line added, and `eject` hands back the file you wrote.
- Adds `testbud` to `devDependencies` and **links its skills into your repo**: one symlink per skill, from `.claude/skills/<name>` to `node_modules/testbud/skills/<name>` (`.agents/skills/` for Codex). Commit them, so every clone has the skills after `npm install`. A skill of yours with the same name is never replaced, and `init` tells you which one you didn't get.
- Adds **hook lines** to your harness's settings (`.claude/settings.json`, or `.codex/config.toml` for Codex, where Codex does not run them yet: [#1040](https://github.com/zernie/testbud/issues/1040)). They sit next to your own hooks, never over them, and can't lock you out: if one fails, the command still ends with `|| true`. [Details →](docs/install.md#faq)
- Adds a CI workflow (`zernie/testbud@v1`). It needs read and PR-comment permissions, and posts one comment on each PR that it keeps up to date.

Using another harness? [Write an adapter](docs/authoring-an-adapter.md). Prefer writing tests yourself? Write them in JS or TS (`*.harness.{mjs,ts}`) and run `npx testbud test`.

</details>

## The four commands

| Command | What it answers                   | Uses AI?                  |
| ------- | --------------------------------- | ------------------------- |
| `audit` | How healthy is my setup? (A to F) | No, it only reads[^audit] |
| `lint`  | Is everything my files name real? | No                        |
| `test`  | Do my hooks and skills work?      | No                        |
| `eval`  | Does a skill actually help?       | Yes, your subscription    |

Run `audit` any time, `lint` in CI on every push, `test` on every commit, and `eval` when you want a number.

**`audit` or `lint`?** `audit` is the report you read: it always exits `0`. `lint` is the CI check: it exits `2` when a check set to `error` finds something ([which checks fail the build →](docs/cli.md#which-lint-findings-fail-the-build)). `lint` also runs a few checks `audit` doesn't, like linter rules your file names.

**`test` or `eval`?** If you can write the right answer down ("this hook must block `rm -rf`"), it's a **test**: pass or fail, no AI, on every commit. If only a model can tell you ("does this skill get used when I say _ship it_?"), it's an **eval**: a rate over several runs, on a real model, when you ask.

`init`, `compile` and `eject` manage the optional typed spec. [How the commands fit together →](docs/cli.md#how-the-commands-relate)

### 🔎 `lint`: your instructions stay true

You mark a file, a command or a linter rule in your CLAUDE.md, and `lint` fails once it's gone or switched off:

```markdown
- Run `scripts/check.sh` before you commit.
<!-- testbud:file scripts/check.sh -->
```

A path you mention without a mark isn't checked by default (that check is [experimental](docs/rules/instruction-reference-resolves.md)). You don't have to add marks by hand: your agent adds them, and the shipped hook reminds it to mark a linter rule it names. `lint` reads the CLAUDE.md or AGENTS.md you already edit, as it is. Rules that match a real linter rule run in your own ESLint or Ruff config.

**What runs by default.** With no config, `lint` **fails** on:

- a mark that points at nothing;
- a `path#symbol` reference to a missing symbol;
- a compiled file whose spec names something that's gone;
- instructions over the harness's size limits.

It **warns** about subagent tool lists, hook events, matchers and scripts, MCP servers, `@` imports, skill frontmatter, a one-letter typo in a skill's `allowed-tools` (`Bsh` for `Bash`), look-alike skill descriptions, untested parts and risky tool sets. Experimental checks stay off until you pass `--preset=experimental`. **[Every check and its default →](docs/verifying-instruction-files.md#the-validation-rules-the-full-matrix)**

### 🧪 `test`: do your hooks and skills work?

A hook can run and still block nothing. A skill can load and still use tools it didn't declare. A plain "did it run?" check passes both. testbud checks what they actually do: the hook blocks, the skill stays inside its tools, a subagent returns what it promised, a stray `git push` is caught. It uses a scripted stand-in for the model, so it costs nothing and runs on every commit. Tests that drive the agent need the `claude` CLI installed. Without it they fail, unless the test [skips itself](docs/checking/skills.md#no-claude-cli-skip-instead-of-failing).

**[How testing works →](docs/harness-testing.md)** · Have a safety hook? **[Prove it blocks `rm -rf` and force-push →](docs/harness-testing.md#prove-a-guard-actually-blocks-the-disaster-battery)**

### 📊 `eval`: does a skill do what it claims?

Caveman Mode is a community skill that makes the agent talk in short "caveman" sentences to save tokens. It claims to cut 65% of them. testbud ran it against no skill on real coding tasks:

```text
caveman vs baseline · sonnet · 7 tasks × 5 trials · $0 extra on a subscription
  output tokens   6% lower on average   (the claim was 65%, and it GREW on 2 of 7 tasks)
  API-price bill  $0.5396 → $0.5334     (flat: output is only ~20% of the cost)
  correctness     1.0 → 1.0             (nothing broke)
```

Ask the same of any change that claims a number: is this subagent worth it, which model is cheapest here. Evals run on the Claude subscription you already have. The bill row only shows what the same run would cost at API prices. The result is saved to a lock file, so CI can check it without calling the model again. A/B evals run on Claude Code. On Codex, only the experimental check of whether a skill fires runs.

**[Measure a skill →](docs/evals.md)** · [the run behind these numbers](bench/ecosystem/results-archive/README.md)

## FAQ

- **Do I have to build around it?** No. You run it like ESLint or `npm audit`: one command, a report, and a CI check if you want one.
- **Isn't this just a markdown linter?** No. A markdown linter checks style. testbud checks that what your file says is true (every marked path, script and linter rule exists and is switched on), then tests your hooks and skills.
- **Does anything leave my machine?** No. `audit`, `lint` and `test` make no network calls: no upload, no account, no telemetry. AI only runs when you say yes (`eval`, and the two optional `audit` checks that ask first), through your own `claude` or `codex` CLI. The browser demo reads only the public repo you name. [What is and isn't sent →](docs/safety.md#does-testbud-send-my-code-anywhere)
- **What do I have to change?** Almost nothing. Your markdown works as it is, and your rules run in the linter you already have. The typed spec is optional, like TypeScript's `strict` ([why →](docs/faq.md#why-are-the-strongest-guarantees-opt-in-not-the-default)).
- **Not a JavaScript repo?** `npx testbud lint` checks your CLAUDE.md or AGENTS.md with no install. It knows 11 linters across Python, Rust, Go, Kotlin, Java, Ruby and CSS (Ruff, Clippy, golangci-lint, detekt and more).
- **Who is it not for?** If you want a model benchmark, or guardrails that run on each live request, look elsewhere: testbud runs while you build and in CI.

**[Full FAQ →](docs/faq.md)**

## Docs

Start with the **[docs index](docs/README.md)**, grouped by what you're doing:

- **Guides**: [grade it with `audit`](docs/audit.md) · [check one part: instruction files, hooks, skills, subagents](docs/README.md#check-one-part-of-your-harness) · [check instruction files](docs/verifying-instruction-files.md) · [test your harness](docs/harness-testing.md) · [measure a skill](docs/evals.md) · [ship a plugin](docs/for-plugin-authors.md) · [Codex and other harnesses](docs/harnesses.md)
- **Reference**: [CLI](docs/cli.md) · [configuration](docs/configuration.md) · [every check](docs/verifying-instruction-files.md#the-validation-rules-the-full-matrix) · [API by entry](docs/api/README.md) · [testing API](docs/api/README.md#picking-a-runner) · [full API](https://zernie.github.io/testbud/api/)
- **Background**: [what it catches](docs/what-testbud-catches.md) · [what changes with testbud](docs/what-testbud-catches.md#what-changes-with-testbud) · [FAQ](docs/faq.md)

> **A name that starts with `experimental_` can change in any release**, even a patch. Each one has a stable alternative, named on its docs page. See [Stability](STABILITY.md).

**Project**: [Stability](STABILITY.md) · [Contributing](CONTRIBUTING.md) · [Related tools](docs/what-testbud-catches.md#what-testbud-composes-with) · ships as an [Agent Plugins](https://agent-plugins.org) 1.0.0 plugin ([do the same](docs/for-plugin-authors.md#6-ship-it-in-the-portable-agent-plugins-format))

<!-- The "companion to [Feedback Loop Is All You Need](https://zernie.com/blog/feedback-loop-is-all-you-need)"
     link is temporarily removed while AgenticDev paper #1 is under blind review: repo → blog is a
     deanonymization path (the reviewer-offer email links this repo). RESTORE after notification (2026-08-21). -->

## License

[MIT](LICENSE)

[^name]: **testbud**: the watchmen of ancient Rome, who guarded the city (and fought its fires) by night. _Quis custodiet ipsos custodes?_, "who watches the watchmen?" (Juvenal, _Satire VI_).

[^audit]: `audit` changes none of your files: it writes its report under `.testbud/`, which git ignores. Two deeper checks are optional and ask before they run: whether your MCP servers (which give the agent extra tools) really have the tools your files name, and whether your skills fire. A no is remembered in `.testbudrc.json` (`"audit": { "measure": false }`), the one file `audit` may add for you to commit. `init` then still runs the full setup.
