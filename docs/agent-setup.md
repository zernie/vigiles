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

It sets up both layers, CI, the dependency, the skill links and the hook rows: [what `init` writes](install.md#what-init-writes).

Scope with flags: `--lint` / `--test` (one layer or both), `--harness=claude,codex`,
`--no-gha`, `--no-plugin`, `--strict`.

## Per-agent

### Claude Code

Instruction file: `CLAUDE.md`.

**Skills and hooks come with the repo.** `init` links vigiles's skills into `.claude/skills/` and writes three hook rows into `.claude/settings.json`: [the links](install.md#the-skill-links) and [the rows](install.md#claude-code). The rows are merged beside your own hooks and can never lock a session.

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
[minimal](install.md#re-running-init-on-a-repo-that-already-uses-vigiles)). Use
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

- [Markdown mode](verifying-instruction-files.md#markdown-mode--the-zero-setup-floor) — the no-spec on-ramp (inline `<!-- vigiles:enforce -->` comments).
- [CLI reference](cli.md) — every verb and flag.
- [Harnesses](harnesses.md) — how vigiles targets Claude Code, Codex, and beyond.
