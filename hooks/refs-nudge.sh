#!/usr/bin/env bash
# PostToolUse hook — nudge the agent to express references in instruction files
# (CLAUDE.md / AGENTS.md / SKILL.md) as vigiles marks, so `vigiles lint` can
# actually verify them. Non-blocking by default; set the `unmarked-refs` rule to
# "error" in .vigilesrc.json to turn the nudge into a hard block, or to false to
# disable it. Runs as its OWN PostToolUse entry so its stdout stays clean JSON.

set -uo pipefail

INPUT=$(cat)

. "$(dirname "$0")/lib/vigiles-bin.sh"
# This repository did not install vigiles → nothing to do, never disrupt the edit.
VIGILES=$(vigiles_bin) || exit 0

printf '%s' "$INPUT" | "$VIGILES" hook-runtime refs
status=${PIPESTATUS[1]}

# Propagate ONLY an explicit block (exit 2). Swallow tool/setup errors so a
# missing dep or transient failure never blocks the agent's edit.
if [ "$status" -eq 2 ]; then
  exit 2
fi
exit 0
