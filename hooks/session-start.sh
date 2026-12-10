#!/usr/bin/env bash
# SessionStart hook — inject a one-line testbud lint summary into
# Claude's context at session start and after compaction.
#
# Uses `testbud lint --summary` which is designed for this: it
# silences all per-stage output and prints a single line like
#   testbud: 3 stale / 2 validation errors / 1 duplicate
# (or "testbud: clean") so the injection costs a handful of tokens. While the
# always-loaded context is over a harness limit with no baseline recorded, or
# an old baseline file still needs migrating, it adds one `testbud: note — …`
# line naming the command, so the agent runs it. When the last local
# `testbud audit` is more than 7 days old, or there has been none, it adds
#   testbud: last audit 9 days ago — run npx testbud audit
# (read from .testbud/last-audit.json, which a person's `audit` writes).
#
# Hook runs on the `startup` and `compact` matchers — the latter is
# effectively free on token budget because it fires every time
# context is compacted, so the agent re-notices drift without any
# manual command.

set -euo pipefail

# Only run in projects that actually use testbud — otherwise stay silent.
if [ ! -f "package.json" ]; then
  exit 0
fi
if ! grep -q '"testbud"' package.json 2>/dev/null; then
  exit 0
fi

# Prefer local install, fall back to npx.
if command -v npx &>/dev/null; then
  SUMMARY=$(npx --no-install testbud lint --summary 2>/dev/null || true)
else
  exit 0
fi

if [ -z "$SUMMARY" ]; then
  exit 0
fi

# Inject the summary line as hook output. Claude Code prepends hook
# stdout to the session context for SessionStart hooks.
echo "$SUMMARY"
