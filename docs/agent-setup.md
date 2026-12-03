# Agent setup & workflows

**One command is all you need.** `npx vigiles init` handles everything
non-interactively — the agent runs it, the installed skills and hooks take over
(auto-compiling specs, blocking stray edits, nudging when something needs
attention), and there are no manual chores afterward. This guide covers what
`init` does, the per-agent specifics, and the fallbacks.

→ Back to [README](../README.md)

## Contents

- [What `init` does](#what-init-does)
- [Per-agent](#per-agent) — [Claude Code](#claude-code) · [Codex / Copilot](#codex--github-copilot) · [Multi-agent](#multi-agent-claude--codex) · [Cursor / Windsurf](#cursor--windsurf--other-formats)
- [Non-interactive setup (agents & CI)](#non-interactive-setup-agents--ci)
- [CI pipeline](#ci-pipeline)
- [What the agent gets wrong](#what-the-agent-gets-wrong)
- [See also](#see-also)

## What `init` does

`vigiles init` scans your project, **auto-detects which agents you already use**,
and sets both layers up. No `--target` flag needed unless you want to override.

| Signal                                     | What it means                                     |
| ------------------------------------------ | ------------------------------------------------- |
| `CLAUDE.md` exists                         | Claude Code in use — suggest migration if no spec |
| `AGENTS.md` exists                         | Codex / GitHub Copilot in use                     |
| `.claude/` directory                       | Claude Code project config                        |
| `.cursorrules`                             | Cursor in use — suggest rule-porter               |
| `.github/copilot-instructions.md`          | GitHub Copilot custom instructions                |
| `.windsurfrules`                           | Windsurf in use                                   |
| `rule-porter` / `rulesync` in package.json | Sync tool already installed                       |

**What it sets up by default:**

- **Lint layer** — a typed `.spec.ts` + generated types
- **Test layer** — a starter `vigiles.harness.ts` (`vigiles.harness.mjs` on a Node that can't run TypeScript: an older Node 22 with no `tsx`)
- **CI** — a `zernie/vigiles@v1` workflow at `.github/workflows/vigiles.yml`
- **Dependency** — `vigiles` added to `devDependencies` if nothing declares it (an existing declaration is never edited)
- **Skills** — linked into the repo: one relative symlink per shipped skill, `.claude/skills/<name>` → `node_modules/vigiles/skills/<name>` (`.agents/skills/` for Codex), to commit
- **Hooks** — a few hook rows in your harness's settings (`.claude/settings.json`, `.codex/config.toml`), run from the installed package; nothing outside the repo ([how →](install.md#what-init-writes))

Scope with flags: `--lint` / `--test` (one layer or both), `--harness=claude,codex`,
`--no-gha`, `--no-plugin`, `--strict`.

### Re-running `init` on a repo that already uses vigiles

Run `npx vigiles init` again to pick up something a newer vigiles ships, such as
a new skill. On a repo that **already uses vigiles** (it has a `.vigilesrc.json`,
or a spec next to `CLAUDE.md` / `AGENTS.md`) the re-run is **minimal**:

- ✅ it links any shipped skill that is not linked yet;
- ✅ it writes the hook rows that are missing (and removes the plugin declaration an earlier version wrote);
- ✅ it adds `vigiles` to `devDependencies` only if nothing declares it;
- ❌ it does **not** add a CI workflow, change `.vigilesrc.json`, scaffold a
  harness test or schema, write specs for your hand-written files, change an
  existing version pin.

It then lists what a full setup would add in this repo, and the flag that does
it: **`npx vigiles init --full`**. A flag that asks for more (`--full`,
`--strict`, `--ci-only`, `--warn-only`, `--force`, `--target=`, `--lint`,
`--test`) runs the full setup as before. A brand-new repo always gets the full
setup.

To see what any of these would write first, add `--dry-run`: it prints the
planned files and writes nothing.

## Per-agent

### Claude Code

Instruction file: `CLAUDE.md`.

**Skills come with the repo.** npm puts vigiles's skills at
`node_modules/vigiles/skills/`, a directory Claude Code never scans. So `init`
links each one into `.claude/skills/` — a relative link,
`.claude/skills/test-harness -> ../../node_modules/vigiles/skills/test-harness`,
the layout Claude Code [documents for a symlinked skill folder](https://code.claude.com/docs/en/skills)
("Claude Code reads `SKILL.md` from the target"). Commit the links: a fresh clone
or container has them as soon as `npm install` has run, with no plugin and no
prompt. A session that started before the install may need `/reload-skills` or a
restart.

- **Idempotent.** Re-running `init` keeps every link and adds only missing ones
  ([a re-run is minimal](#re-running-init-on-a-repo-that-already-uses-vigiles))
  (for example a skill a newer vigiles ships). A link an earlier `init` made
  that now points elsewhere (the shape `node_modules/vigiles/skills/<same name>`)
  is rewritten to where the package is now.
- **Workspaces.** In a workspace member, `init` links to wherever the install
  actually put vigiles (the member's `node_modules` or the hoisted root). Before
  the install that place is not known yet, so `init` makes no links and says:
  run `npm install`, then `npx vigiles init`.
- **Your skills win.** An existing `.claude/skills/<name>` that is not vigiles's
  link — your own directory, a file, a link elsewhere — is never replaced; `init`
  names the skill you did not get.
- **Not graded as yours.** A skill linked in from `node_modules` is a
  dependency's, so `lint` never reports it as an untested surface, and the
  Safety ring leaves it to its package (named on one line, never dropped). A
  fresh `init` does not lower your grade.
- **No `package.json`?** `init` creates a private one that declares only
  vigiles, so the install has a place to land.
- **Windows:** creating a symlink needs Developer Mode (or an elevated shell), and
  checking one out needs `git config core.symlinks true`. `init` says which link
  it could not create.

`vigiles audit` says out loud when the skills do not reach the agent: links that
dangle (`npm install`), no links at all, or a skill an upgrade added that is not
linked yet —
each with the command that fixes it.

**Hooks come with the repo too.** `init` writes three hook rows into
`.claude/settings.json`, so the agent no longer has to remember to compile:

| Hook         | Trigger                                         | Action                                                        |
| ------------ | ----------------------------------------------- | ------------------------------------------------------------- |
| PreToolUse   | Agent tries to Edit/Write a compiled `.md` file | Blocks the edit, redirects to `.spec.ts`                      |
| PostToolUse  | Agent edits a file                              | Recompiles a spec, regenerates types, nudges on rule mentions |
| SessionStart | A session starts or compacts                    | Checks compiled files; says so if vigiles is not installed    |

They are merged beside your own hooks and can never lock a session: what the
rows do, why, and how to upgrade from the old Claude Code plugin is in
[Installing vigiles](install.md).

⚠️ **Without the rows** (`--no-plugin`), run `vigiles compile` manually after editing specs. CI still catches stale files.

### Codex / GitHub Copilot

Instruction file: `AGENTS.md`, read directly. `init` links the skills into
`.agents/skills/` and writes the post-edit hook row into `.codex/config.toml`
([install](install.md)). The enforcement path is:

```bash
npx vigiles init --harness=codex   # full setup: scaffolds AGENTS.md.spec.ts + types + CI + Codex skills
# 1. edit AGENTS.md.spec.ts (source of truth)
# 2. npx vigiles compile        → regenerates AGENTS.md
# 3. CI: npx vigiles lint && npx vigiles generate types --check
```

Use the full `init --harness=codex` (not `init --target=AGENTS.md`, which only
scaffolds the spec) — it's what generates `.vigiles/generated.d.ts` and the CI
config that step 3's `generate types --check` depends on. The authoring skills are
**linked** into `.agents/skills/` exactly as for Claude Code (Codex
["follows the symlink target"](https://learn.chatgpt.com/docs/build-skills)), so
they travel with the repo. Only when there is no `package.json` to link from does
`init` fall back to the global cross-agent `skills` CLI
(`npx skills add zernie/vigiles -a codex -s <skills> -g -y` → `~/.agents/skills/`) —
never both, because Codex lists two skills of the same name side by side. The
eval-lock and refs nudge hooks are wired into `.codex/config.toml`.

### Multi-agent (Claude + Codex)

Use a **single spec with multiple targets** — one source of truth, two outputs:

```typescript
export default instructionFile({
  target: ["CLAUDE.md", "AGENTS.md"],
  rules: { ... },
});
```

Both compile from the same spec with the same linter verification.

### Cursor / Windsurf / other formats

vigiles compiles to **markdown only** (CLAUDE.md, AGENTS.md). For non-markdown
formats (`.cursorrules`, `.github/copilot-instructions.md`, Windsurf), use a sync
tool to convert from the compiled markdown — [rule-porter](https://github.com/nichochar/rule-porter)
or [rulesync](https://github.com/dyoshikawa/rulesync). vigiles is the source-of-truth
compiler; sync tools handle the last mile.

## Non-interactive setup (agents & CI)

`init` **auto-detects a non-TTY** and runs without prompts — a prompt as simple as
_"set up vigiles in this repo"_ is enough:

```bash
npx vigiles init        # full: specs + skills/hooks + CI + devDep (the default)
npx vigiles init --ci-only # gate only: the CI integrity gate + devDep, nothing installed
```

**Which one?** Bare `init` on a new repo sets up the **full** layers (the
default; on a repo that already uses vigiles a bare re-run is
[minimal](#re-running-init-on-a-repo-that-already-uses-vigiles)). Use
**`--ci-only`** when the repo **already has its own harness** (its own hooks/skills, or
its own eval loop) or **isn't JS/Python** — you get the deterministic lint gate in CI
with **zero conflict**: no skills or hooks, no scaffolded spec, no test. It's the same choice
the interactive wizard's first question offers; an agent picks it with the flag. A
non-interactive full run **prints a one-line pointer to `--ci-only`** in its summary, so
the alternative is discoverable even when nobody saw the wizard. Either way the setup
stays non-destructive and invites the richer layers later — nothing is forced.

**Recommended agent prompt** — if you want an agent to set up vigiles:

```
Set up vigiles for this project:
1. Run `npx vigiles init` (adds vigiles to devDependencies, links its skills
   and writes its hook rows into the repo — nothing outside it).
   If this repo already has its own harness or isn't JS/Python, use
   `npx vigiles init --ci-only` for the CI integrity gate alone (nothing installed).
2. Read the generated .spec.ts, fill in the project's actual conventions
3. Run `npm install`, then `npx vigiles compile` to verify
4. Commit the .spec.ts, compiled .md, .vigiles/generated.d.ts, and package.json
```

## CI pipeline

All agents share the same CI step:

```yaml
- name: Verify specs
  run: npx vigiles lint && npx vigiles generate types --check
```

It catches hash mismatches (someone edited the compiled `.md`), missing specs
(`require-instructions-spec`), and stale generated types.

## What the agent gets wrong

- **Editing CLAUDE.md directly** — the PreToolUse hook prevents this if installed.
- **Wrong rule names** — `enforce("no-console")` instead of `enforce("eslint/no-console")`. The compiler catches it.
- **Forgetting to compile** — the PostToolUse hook handles it automatically.
- **Headers inside sections** — the compiler catches `#`/`##` headers in section content.

## See also

- [Markdown mode](markdown-mode.md) — the no-spec on-ramp (inline `<!-- vigiles:enforce -->` comments).
- [CLI reference](cli.md) — every verb and flag.
- [Harnesses](harnesses.md) — how vigiles targets Claude Code, Codex, and beyond.
