#!/usr/bin/env bash
# PostToolUse hook — keep generated types and compiled specs fresh.
#
# Reads stdin JSON from Claude Code to determine which file was edited,
# then conditionally runs generate-types or compile.

set -euo pipefail
. "$(dirname "$0")/lib/vigiles-bin.sh"

INPUT=$(cat)

# This repository did not install vigiles → nothing to do.
VIGILES=$(vigiles_bin) || exit 0
FILE=$(echo "$INPUT" | jq -r '.tool_input.file_path // empty' 2>/dev/null)

if [ -z "$FILE" ]; then
  exit 0
fi

BASENAME=$(basename "$FILE")

# Linter config or package.json changed → regenerate types
case "$BASENAME" in
  eslint.config.*|.eslintrc*|.stylelintrc*|.rubocop.yml|pyproject.toml|Cargo.toml|package.json)
    "$VIGILES" generate types 2>&1 || true
    ;;
esac

# Spec file changed → recompile
case "$FILE" in
  *.spec.ts)
    "$VIGILES" compile 2>&1 || true
    ;;
esac
