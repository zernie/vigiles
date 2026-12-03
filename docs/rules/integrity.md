# integrity

## What is "integrity"?

Every file vigiles compiles carries a SHA-256 hash that vigiles wrote when it generated the file: an instruction file (CLAUDE.md, AGENTS.md) on its first line, a skill (`SKILL.md`) or a subagent file right after its frontmatter:

```html
<!-- vigiles:sha256:c92312d638af04cf compiled from CLAUDE.md.spec.ts -->
```

The `integrity` rule recomputes the hash from the current file contents and compares it to the stored value. If they don't match, **someone (or something) edited the compiled file directly** instead of editing the `.spec.ts` source. The rule flags this so the change can be undone and re-expressed in the spec.

Compiled skills and subagents are checked wherever the harness reads them, `.claude/skills/` and `.claude/agents/` included. `vigiles audit` reads the same verdict and lists a hand-edited skill or subagent on its Structure ring, as advisory.

This is a tamper-detection check, nothing more. It does NOT recompile and diff (that's what `vigiles compile` does), it does NOT track linter config changes (that's what `enforce()` rules catch at compile time), and it does NOT need configuration beyond severity.

## What you'll see

```
Integrity check:

  ✓ CLAUDE.md (from CLAUDE.md.spec.ts)
  ✗ AGENTS.md — Compiled file was modified directly — edit the .spec.ts source and recompile
```

## Configuration

```json
{
  "rules": {
    "integrity": "error"
  }
}
```

### Severity

| Value               | Behavior                                 |
| ------------------- | ---------------------------------------- |
| `"error"` (default) | `vigiles lint` exits non-zero (CI fails) |
| `"warn"`            | Prints warning, exits 0                  |
| `false`             | Skip integrity checks entirely           |

The level is the whole verdict: a hand edit is reported once, by this rule, so `"warn"` really lets `lint` pass and `false` really silences it.

## What about stale specs?

Integrity catches hand-edits, not staleness. For "did the spec change but compile wasn't re-run?", the answer is:

- **Use `guard()`** — declare a guard rule that runs `vigiles compile` whenever any `.spec.ts` changes. The compile step runs at edit time (Claude Code hook) or commit time (husky), so committed markdown is always fresh.
- **Use CI** — run `vigiles compile` then `git diff --exit-code`. If the diff isn't empty, someone forgot to recompile.
- **Use `enforce()` / `file()` / `cmd()`** — these already catch disabled rules, missing files, and removed scripts at compile time.

The old `freshness` rule with `strict` and `input-hash` modes was reframed because every problem it caught is better handled by one of the above. Keep the rule narrow: it does one thing, and it does it for free.
