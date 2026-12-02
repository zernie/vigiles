#!/usr/bin/env bash
# SessionStart hook — inject a one-line vigiles lint summary into
# Claude's context at session start and after compaction.
#
# Uses `vigiles lint --summary` which is designed for this: it
# silences all per-stage output and prints a single line like
#   vigiles: 3 stale / 2 validation errors / 1 duplicate
# (or "vigiles: clean") so the injection costs a handful of tokens. While the
# always-loaded context is over a harness limit with no baseline recorded, or
# an old baseline file still needs migrating, it adds one `vigiles: note — …`
# line naming the command, so the agent runs it. When the last local
# `vigiles audit` is more than 7 days old, or there has been none, it adds
#   vigiles: last audit 9 days ago — run npx vigiles audit
# (read from .vigiles/last-audit.json, which a person's `audit` writes).
#
# Hook runs on the `startup` and `compact` matchers — the latter is
# effectively free on token budget because it fires every time
# context is compacted, so the agent re-notices drift without any
# manual command.

set -euo pipefail

# Only run in projects that have vigiles of their own — otherwise stay silent
# and never download it (#751).
command -v npx &>/dev/null || exit 0
. "$(dirname "${BASH_SOURCE[0]}")/lib/vigiles-local.sh" 2>/dev/null || exit 0
vigiles_local || exit 0

SUMMARY=$(npx --no-install vigiles lint --summary 2>/dev/null || true)

if [ -z "$SUMMARY" ]; then
  exit 0
fi

# Inject the summary line as hook output. Claude Code prepends hook
# stdout to the session context for SessionStart hooks.
echo "$SUMMARY"
