# Integrity: a compiled file edited by hand

Every file vigiles compiles carries a SHA-256 hash that vigiles wrote when it generated the file: an instruction file (CLAUDE.md, AGENTS.md) on its first line, a skill (`SKILL.md`) or a subagent file right after its frontmatter:

```html
<!-- vigiles:sha256:c92312d638af04cf compiled from CLAUDE.md.spec.ts -->
```

`vigiles lint` recomputes the hash from the current file contents and compares it to the stored value. If they don't match, **someone (or something) edited the compiled file directly** instead of editing the `.spec.ts` source.

## It is not a rule

Integrity is a fixed check, like a parse error in a linter: it always runs, it cannot be turned off or lowered to a warning, and a mismatch always makes `lint` exit `2`. A stamp that no longer matches means the file no longer says what its spec says, so nothing `lint` reports about that file can be trusted until the two agree again.

A mismatch is not a finding: it is counted apart, as `fatal`, in the summary line and in `--json`.

Compiled skills and subagents are checked wherever the harness reads them, `.claude/skills/` and `.claude/agents/` included. `vigiles audit` reads the same verdict and lists a hand-edited skill or subagent on its Structure ring, as advisory.

A file with no stamp is hand-written: it has nothing to check, and `lint` counts it on one `ℹ` line instead of listing it.

## What you'll see

```
Integrity check:

  ✓ CLAUDE.md (from CLAUDE.md.spec.ts)
  ✗ AGENTS.md was edited after it was compiled from AGENTS.md.spec.ts: make the change in the spec and run `vigiles compile AGENTS.md.spec.ts`, or keep the edit and run `vigiles eject AGENTS.md` to make the file hand-written
```

## The two cures

- **Keep the spec.** Make the change in the `.spec.ts` and run `vigiles compile <spec>`; the compiled file is regenerated with a fresh stamp.
- **Keep the edit.** Run `vigiles eject <file>`: the stamp is removed and the file becomes hand-written markdown that you own.

## A config that still sets `integrity`

Earlier releases had an `integrity` rule. A `.vigilesrc.json` that still sets it keeps loading: the key is ignored and `lint` prints one warning line asking you to remove it.

## What about stale specs?

Integrity catches hand-edits, not staleness. For "did the spec change but compile wasn't re-run?", the answer is:

- **Use `guard()`** — declare a guard rule that runs `vigiles compile` whenever any `.spec.ts` changes. The compile step runs at edit time (Claude Code hook) or commit time (husky), so committed markdown is always fresh.
- **Use CI** — run `vigiles compile` then `git diff --exit-code`. If the diff isn't empty, someone forgot to recompile.
- **Use `enforce()` / `file()` / `cmd()`** — these already catch disabled rules, missing files, and removed scripts at compile time.
