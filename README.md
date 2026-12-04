<!--
  README DIRECTION — read before editing; keep changes aligned.
  Front door + marketing asset for someone who lives in Claude Code / Codex.
  Optimize for a phone-skimmer who must come away knowing WHAT IT IS and wanting
  to run it — never scared off. Validated by a 6-persona cold-read (2026-07):
  newcomer / power-user / plugin-author / skeptical-senior / decision-maker /
  Codex-user. The fixes below trace to that review — don't regress them.

  NEVER SCARE ON COST (founder direction 2026-12-04). vigiles does nothing that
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
  OVERLAP, they are not the same set: `vigiles:` marks, spec refs and linter-rule checks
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
  line ("run `npx vigiles audit <path-to-repo>` for your own") + a one-line note that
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

  WEBSITE (added 2026-07-22): vigiles.sh is the LIVE interactive demo (grade any
  repo in the browser). The README is the AGENT's install door + the GitHub/npm
  landing — it LINKS to the site prominently (hero line + badge + the catches CTA
  + quick-start + docs) rather than re-embedding the whole proof. The 4 detailed
  Proof narratives were COLLAPSED to a 4-bullet list that leans on the live demo +
  docs/what-vigiles-catches.md (the site + that doc own the depth). Don't re-expand
  them here; deepen them on the site or in docs instead. Split of labour: site =
  marketing/try, README = install + 60-sec what, docs/ = the shared HOW.

  RULES: lead with the reader's CONCRETE PAIN; ≤ ~3-line paragraphs; ONE bold per
  block; ONE idea per sentence; NO internal vocabulary (moat/flywheel) / NO
  research/ links / NO enterprise/national-interest framing — name the user
  benefit; ~220-line body cap; push depth into docs/ and LINK it. Assets: the hero
  vigiles-audit.png is a REPRESENTATIVE report ("my-plugin", C 77) — the grade
  gauge + category rings + "Do these first" + broken references + always-loaded
  context. The "Your rules → enforced" preview is DEMOTED low + badged EXPERIMENTAL
  (the rule map is alpha — research/rule-enforcer-design.md §8) and sits below the
  crop. Re-render if the UI changes: `npm run build` (rebuilds
  report/dist/index.html from the SAMPLE fixture), then headless Chromium at a
  1100px viewport with prefers-color-scheme:dark emulated + a fullPage screenshot
  at deviceScaleFactor 2, cropped at the bottom of the always-loaded section
  → vigiles-audit.png (2200px wide).
-->

<p align="center">
  <img src="logo.png" width="140" alt="vigiles logo" />
</p>

<h1 align="center">vigiles</h1>

<p align="center">
  <strong>You have a rule your agent follows half the time, and no way to know which one.</strong>
</p>

<p align="center">
  Check that your CLAUDE.md or AGENTS.md, skills and hooks are real, then test that they work.
</p>

<p align="center">
  <a href="https://vigiles.sh"><strong>▶ Grade any public repo live at vigiles.sh</strong></a>, in your browser with nothing to install.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/vigiles"><img src="https://img.shields.io/npm/v/vigiles?color=orange" alt="npm version" /></a>
  <a href="https://github.com/zernie/vigiles/actions"><img src="https://img.shields.io/github/actions/workflow/status/zernie/vigiles/ci.yml?branch=main" alt="CI" /></a>
  <a href="https://github.com/zernie/vigiles/blob/main/LICENSE"><img src="https://img.shields.io/github/license/zernie/vigiles" alt="License" /></a>
</p>

---

Your **harness** is the CLAUDE.md or AGENTS.md rules, skills, subagents and hooks steering your agent ([glossary](docs/README.md#glossary)). Nobody checks it, and it breaks silently mid-task:

- A subagent is wired to a tool that doesn't exist.
- Skills that look alike send your agent to the wrong one.
- A helper can quietly read your secrets and send them out.

vigiles[^name] checks that every linter rule, file, script and tool your harness names exists and is switched on. It is built and tested on Claude Code, and Codex support is [partial](docs/harnesses.md#what-works-on-codex). Run one read-only command in any repo. It doesn't need a key or a config file:

```bash
npx vigiles audit
```

vigiles is free and open source and runs on your machine (macOS and Linux, Node 22.12+). It calls a model only after you say yes, and then uses your own Claude subscription or Codex login. You pay per token only if `ANTHROPIC_API_KEY` is set.

Its report on one of vigiles's own test fixtures, cut to the graded categories:

<!-- Rendered from a real run by `node tools/render-audit-image.ts`; a test fails when the audit's output no longer matches it. -->
<p align="center">
  <img src="vigiles-audit-terminal.png" width="760" alt="Terminal output of vigiles audit. Truthfulness scores 92, Triggering 100, Structure 85 and Safety 90, each with its findings and fixes. Harness health is D, 67 out of 100." />
</p>

The grade starts at 100 and each finding subtracts its points: here 100 − 8 − 15 − 10 = 67, a D. [The grade formula →](docs/audit.md#how-the-grade-is-computed)

Below, the same check on public Claude Code plugins that people publish (the checks also run on Codex). ↓

## What it caught

<p align="center">
  <img src="vigiles-audit.png" width="760" alt="vigiles audit report for my-plugin: a C grade gauge (77/100) beside the verdict 'Two one-line fixes away from a B.' and '3 points to B', score rings for Truthfulness, Triggering, Structure and Safety plus dashed advisory rings for Tested and Evaluated, the findings in full, a numbered 'Do these first' list with '+N pts' gains, broken-reference findings, and the always-loaded context total split into three shares" />
</p>

**Like Google's Lighthouse, but for your agent harness.** One command grades it A to F on four graded categories, shows two advisory ones beside them, leads with a plain-English verdict (_"two one-line fixes away from a B"_) and ranks every fix by the points it buys back:

- **Truthfulness**: do the references the harness itself follows resolve: `@` imports, skills naming other skills, compiled hook files? (A path or command in prose needs a `vigiles:` mark, and `lint` checks it.)
- **Triggering**: does each skill have a description, distinct from the others? (Read from the files. No model.)
- **Structure**: are subagent tool lists, hook events, MCP servers, frontmatter and the plugin layout valid?
- **Safety**: any way for the agent to leak your data?
- **Tested**: does the harness ship deterministic tests?
- **Evaluated**: has anything measured whether your skills actually _fire_? (Distinct from `0`: if nothing asked, it says **not measured**.)

And, as an experimental check that asks before it runs, **your rules → enforced** maps each rule you wrote to the lint rule that actually enforces it: already on, one config line away, or silently turned off.

These are real scans of public plugins. Run `npx vigiles audit <path-to-repo>` for your own. The examples below use Claude Code subagents; on Codex, `audit` reads `AGENTS.md` and skills too, and `lint` checks the marked references in `AGENTS.md`. ↓

Every one of these is **valid markdown**: parses fine, does the wrong thing. That's the gap a style linter can't see:

- **A tool your agent thinks it has and doesn't**: a subagent lists a tool that isn't available to it. The harness drops it silently. The agent loses a capability it believes it has.
- **Two skills your agent can't tell apart**: near-identical descriptions, so the agent (which picks by _reading_ them) fires the wrong one. One popular plugin ships 45 such pairs.
- **A rule you wrote that nothing enforces** _(experimental)_: `"always use ==="` while `eqeqeq` is set to `"off"` in your ESLint config. Your CLAUDE.md says enforce it. Your config quietly turns it off.
- **A subagent that can read your secrets and send them out**: one holding all three "lethal-trifecta" legs (reads private data · takes in untrusted content · can send data out). A poisoned page makes it POST your `.env` anywhere. No exploit, just the tools it was given, hidden behind a healthy-looking grade.

**[▶ See these live at vigiles.sh](https://vigiles.sh)**: grade any repo · **[everything it catches →](docs/what-vigiles-catches.md)**. Point `audit` at a whole marketplace and it ranks every plugin the same way.

## Quick start

**1. See what's broken**: read-only, no setup (or try it in your browser first at **[vigiles.sh](https://vigiles.sh)**):

```bash
npx vigiles audit
```

**2. Set it up** when you like what you see. Paste into Claude Code or Codex:

```text
Set up vigiles in this repo: run `npx vigiles init` and accept the defaults. If I
already have a CLAUDE.md or AGENTS.md, audit it and show me which references are
stale and which of my rules aren't enforced. Then write + run one harness test for
a hook or skill of mine. Don't run a real-model eval without asking me first.
```

Or run it yourself:

```bash
npx vigiles init   # adds CI and wires vigiles's skills + hooks into your repo; nothing written outside this repo; `npx vigiles eject` undoes it
```

**[How the install works →](docs/install.md)**: package managers, monorepos, Yarn PnP, upgrading from the plugin.

**An AI agent doing this?** Run these in order; none needs a model or a key:

```bash
npx vigiles audit --json --no-open   # read-only grade as JSON on stdout; exit 0 even on a bad grade, 2 if nothing to audit
npx vigiles init --yes               # adds the devDependency and installs it; no extra npm install
npx vigiles test                     # runs every *.harness.* file; exit 0 = nothing failed, 1 = a failure or no matching file, 2 = a bad flag
```

Ask the user before `npx vigiles eval`: it runs a real model on their Claude subscription (Codex: their Codex login). **[Full agent path →](docs/README.md#for-ai-agents-install-vigiles-and-test-my-skills)**

**Already have a harness, or a non-JS repo?** `npx vigiles init --ci-only` sets up just the CI integrity gate: nothing installed, zero conflict. **[When to use gate vs full →](docs/agent-setup.md#non-interactive-setup-agents--ci)**

Interactive in a terminal, non-interactive for agents/CI (or `--yes`). On Codex, `lint`'s marked-reference checks on `AGENTS.md` are the same as on `CLAUDE.md`; `@` import and subagent checks run only where the harness has them, and the test and eval tiers differ ([what works on Codex](docs/harnesses.md#what-works-on-codex)).

**Adoption is smooth: one command, then your agent does the rest.** `init` installs the **skills and hooks**, so a plain-English ask does the work, and you write no specs and wire no hooks:

- _"test my skills"_ → picks the cheapest tier that can answer, writes the test **and runs it**, and a real-model eval's result is committed as a lock CI can check (`test-harness`)
- _"harden my rules"_ → upgrades prose guidance into enforced linter rules (`strengthen`)
- _"add a rule to my CLAUDE.md or AGENTS.md"_ → edits the source and recompiles (`edit-spec`)

The **hooks** keep the loop checked, nudging the agent to tag a linter-rule mention so vigiles can verify it, or to re-run a test whose result just went stale, so there are no chores to remember.

<details>
<summary>What <code>init</code> sets up</summary>

- **Both lint and test** by default. Scope with `--lint` / `--test`.
- **Already have a CLAUDE.md / AGENTS.md, skills, or subagents? `audit` and `lint` read them as-is**. Nothing is moved or rewritten. For the structural rules that want a typed spec, `init` sets one up **non-destructively** (`eject` undoes it).
- Adds `vigiles` to `devDependencies` and **links its skills into your repo**: one relative symlink per skill, `.claude/skills/<name>` → `node_modules/vigiles/skills/<name>` (`.agents/skills/` for Codex). Commit them: every clone and every fresh container then has the skills as soon as `npm install` has run. A skill of yours with the same name is never replaced. `init` names the one you didn't get.
- Writes **hook rows** into your harness's own settings (`.claude/settings.json`, or `.codex/config.toml` for Codex): a few lines that run `node_modules/vigiles/dist/hook-entry.js`. They are merged next to your hooks, never over them, and can't lock you out: anything that goes wrong ends in `|| true`. [Details →](docs/install.md#faq)
- Wires CI as a `zernie/vigiles@v1` workflow (needs only read + PR-comment permissions) that posts a sticky PR comment + a `valid` output.

Other harnesses: [write an adapter](docs/authoring-an-adapter.md). Prefer to write tests yourself? JS **or** TS (`*.harness.{mjs,ts}`), run with `npx vigiles test`.

</details>

## How it works: vibes → verified

`audit` shows you where your setup is still vibes. Turning that into _verified_ is four commands, and almost none of it needs a model or a key.

| Command | Answers                        | Needs a model?          | When to run              |
| ------- | ------------------------------ | ----------------------- | ------------------------ |
| `audit` | Everything, graded A to F      | No, read-only[^audit]   | Anytime, it's the report |
| `lint`  | Do the structural checks pass? | No                      | CI gate, every push      |
| `test`  | Does the harness behave?       | No, a scripted stand-in | Every commit             |
| `eval`  | Does a skill actually help?    | Yes, your subscription  | On demand                |

**Test or eval?** A **test** asks _does it work as built?_: pass/fail, no model, every commit. An **eval** asks _does it change what the model does?_: a rate across trials on a real model, run on demand. If you can write the expected answer down (this hook must block `rm -rf`), it's a test. If only a model can tell you (does this skill fire on "ship it"?), it's an eval.

Two doors, overlapping checks. `audit` is the local report: it grades what the harness loads and always exits `0` on a grade. **`lint` is the CI gate**: it adds the checks only it runs (`vigiles:` marks, spec references, linter rules) and exits `2` on a finding at `error` ([which findings are errors →](docs/cli.md#which-lint-findings-fail-the-build)). `test` and `eval` go further: past _does it exist_ to _does it work_. `init` / `compile` / `eject` manage an optional advanced layer: [how the verbs relate →](docs/cli.md#how-the-commands-relate)

### 🔎 Lint: your instructions stop lying

Every reference you mark (a `vigiles:file`, `vigiles:cmd`, `vigiles:enforce` or `vigiles:symbol` mark, an `@` import, a typed spec's refs) is verified against reality, plus subagent tool contracts, skill collisions and hook events and matchers (the catches above). A bare path or `npm run` in prose is not checked by default (that check is [experimental](docs/rules/instruction-reference-resolves.md) and off). A mark under it makes it checked, and `lint` fails once the file is gone:

```markdown
- Run `scripts/check.sh` before you commit.
<!-- vigiles:file scripts/check.sh -->
```

**What runs by default.** With no config, `lint` fails on six checks: a broken mark, a broken `path#symbol` reference, a compiled file whose spec names something gone, and instructions over the harness's own size limits (at session start, or per file loaded later). It warns without failing on subagent tool lists, hook events, matchers and scripts, MCP servers, `@` imports, skill frontmatter, look-alike skill descriptions, untested surfaces and lethal-trifecta tool sets. Experimental checks stay off until you pass `--preset=experimental`. One of them flags a one-letter typo in a skill's `allowed-tools` (`Bsh` for `Bash`). [Every rule and its default →](docs/verifying-instruction-files.md#the-validation-rules--the-full-matrix)

You or your agent add file and command marks. The shipped hook nudges the agent to mark a linter-rule name it writes. You don't write the checks, and you don't port anything into a spec: `lint` reads the `CLAUDE.md` or `AGENTS.md` you already hand-edit and checks it as-is. Rules that map to a real linter rule run in your own config (ESLint, Ruff), not a shadow layer.
**[How →](docs/verifying-instruction-files.md)**

### 🧪 Test: does the harness actually do its job?

A hook that blocks nothing, a skill that hijacks unrelated prompts, context that never reaches the model: each passes a naive "did it run?" check. That gap is **false confidence**: a guard that looks like it works and silently doesn't. vigiles tests the real thing: hooks block, a skill loads and stays inside the tools it declares, a subagent's typed outcome validates, a stray `git push` is caught before it happens. It drives a scripted stand-in for the model, so it needs no key and runs on every commit. (Whether a skill _fires_ on a prompt only a real model can say: that is an eval.) Tests that drive the agent need the `claude` CLI; without it they fail unless the test [skips itself](docs/checking/skills.md#no-claude-cli-skip-instead-of-failing).
**[How testing works →](docs/harness-testing.md)** · Got a safety hook? **[Prove it blocks `rm -rf` and force-push →](docs/harness-testing.md#prove-a-guard-actually-blocks-the-disaster-battery)**

### 📊 Eval: put a real number on a skill's cost

Caveman Mode is a community skill that makes the agent reply in clipped "caveman" speech to save tokens. _"It cuts 65% of your tokens." Says who?_ vigiles A/Bs the claim on real coding tasks and hands you three numbers: the **token bill**, whether it hit its **target**, and whether your code still **works**.

```text
caveman vs baseline · sonnet · 7 tasks × 5 trials · $0 extra on a subscription
  output tokens   6% lower on average   (the claim was 65%, and it GREW on 2 of 7 tasks)
  API-price bill  $0.5396 → $0.5334     (flat: output is only ~20% of the cost)
  correctness     1.0 → 1.0             (nothing broke)
```

Point it at any harness change that claims a number: does a compression skill pay for itself, is a subagent worth its cost, which model is cheapest here. promptfoo and DeepEval bill **per token, every run**, while vigiles runs on your own Claude Pro/Max subscription, so you measure on every change, not once (the bill row is what the same run would cost at API prices, and with `ANTHROPIC_API_KEY` set you do pay it, per token). A committed lock file (like `package-lock`) keeps CI honest without re-calling the model. Evals use your subscription's quota, and on macOS a one-time `claude setup-token` ([setup](docs/evals.md)). A/B evals run on Claude Code only. On Codex only the experimental trigger-rate check runs ([what works on Codex](docs/harnesses.md#what-works-on-codex)).
**[Measure a skill →](docs/evals.md)** · [the run behind these numbers](bench/ecosystem/results-archive/README.md)

## FAQ

- **Is this a framework I have to build around?** No. It's a tool you run, like ESLint, Lighthouse, or `npm audit`. One command, a report, an optional CI gate. There's a library API for automation, but you never touch it to get value.
- **Isn't this just a markdown linter?** No. It checks whether your instruction file is _true_ (every marked path, script, symbol and rule exists, and the rule is enabled), then tests and measures your harness. A style linter can't do any of that.
- **Does anything leave my machine?** No. `lint`, `audit` and the deterministic test tiers make no network call: no upload, no account, no telemetry, no HTTP client in the package. (Nothing calls a model unless you say yes: `eval`, and the optional `audit` checks that ask first, go through your own `claude` or `codex` CLI on your own login. The browser demo only reads a public repo you name via GitHub's API.) [What is and isn't transmitted →](docs/safety.md#does-vigiles-send-my-code-anywhere)
- **What do I have to change to adopt it?** Almost nothing. Plain markdown works with zero new files, rules run in your existing linter, and the agent edits the specs for you. The typed spec is opt-in, only for structural checks a linter can't express, like TS's `strict` ([why?](docs/faq.md#why-are-the-strongest-guarantees-opt-in-not-the-default)).
- **Non-JS repo?** `npx vigiles lint` verifies your CLAUDE.md or AGENTS.md with no install (Ruff/Clippy/golangci-lint/detekt/… too: 11 linters across Python, Rust, Go, Kotlin, Java, Ruby, CSS).

**[Full FAQ →](docs/faq.md)**

**Not for you if** you want a model/capability benchmark or runtime guardrails in the request path, because vigiles is build-/CI-time.

## Docs

**[vigiles.sh](https://vigiles.sh)** is the live demo: grade any repo in your browser. The **[docs index](docs/README.md)** is the full map, grouped by what you're doing:

- **Guides**: [grade it with `audit`](docs/audit.md) · [check one part: instruction files, hooks, skills, subagents](docs/README.md#check-one-part-of-your-harness) · [verify instruction files](docs/verifying-instruction-files.md) · [test your harness](docs/harness-testing.md) · [measure a skill](docs/evals.md) · [ship a plugin](docs/for-plugin-authors.md) · [Codex & other harnesses](docs/harnesses.md)
- **Reference**: [CLI](docs/cli.md) · [configuration](docs/configuration.md) · [rules matrix](docs/verifying-instruction-files.md#the-validation-rules--the-full-matrix) · [API by entry](docs/api/README.md) · [testing API](docs/api/README.md#picking-a-runner) · [full API](https://zernie.github.io/vigiles/api/)
- **Explanation**: [what it catches](docs/what-vigiles-catches.md) · [what changes with vigiles](docs/what-vigiles-catches.md#what-changes-with-vigiles) · [FAQ](docs/faq.md)

> **A name starting with `experimental_` is not covered by semver.** It may change
> shape or disappear in a patch release. Everything so named has a stable
> alternative, given in that feature's own docs page. The prefix is the only
> signal you need to look for, since it is on every call site rather than on an
> import line you scrolled past. See [Stability](STABILITY.md).

**Project**: [Stability](STABILITY.md) · [Contributing](CONTRIBUTING.md) · [Related tools](docs/what-vigiles-catches.md#what-vigiles-composes-with) · ships as an [Agent Plugins](https://agent-plugins.org) 1.0.0 plugin ([how to do the same](docs/for-plugin-authors.md#6-ship-it-in-the-portable-agent-plugins-format))

<!-- The "companion to [Feedback Loop Is All You Need](https://zernie.com/blog/feedback-loop-is-all-you-need)"
     link is temporarily removed while AgenticDev paper #1 is under blind review: repo → blog is a
     deanonymization path (the reviewer-offer email links this repo). RESTORE after notification (2026-08-21). -->

## License

[MIT](LICENSE)

[^name]: **vigiles**: the watchmen of ancient Rome, who guarded the city (and fought its fires) by night. _Quis custodiet ipsos custodes?_, "who watches the watchmen?" (Juvenal, _Satire VI_).

[^audit]: `audit` changes nothing you commit: its writes are its own files under `.vigiles/`, which git ignores. Two deeper checks (live connections to your MCP (Model Context Protocol) servers, which give the agent extra tools, and skill-firing) are opt-in and ask before they run.
