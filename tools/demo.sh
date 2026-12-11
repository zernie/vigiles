#!/usr/bin/env bash
# testbud demo — a self-contained, zero-dependency script for recording an
# asciinema cast / GIF of the Lint layer catching stale references.
#
#   asciinema rec --command "bash tools/demo.sh" testbud.cast
#   # then: agg testbud.cast testbud.gif   (or upload the cast to asciinema.org)
#
# It builds a throwaway repo whose CLAUDE.md points at a file that moved and a
# script that was renamed, then runs `testbud lint` to show the ✗/✓. Uses inline
# marks so there's nothing to install. Override the CLI with TESTBUD=... (defaults
# to `npx --yes testbud`); set TESTBUD="node dist/cli.js" to run against a build.
set -euo pipefail

TESTBUD="${TESTBUD:-npx --yes testbud}"
demo="$(mktemp -d)"
trap 'rm -rf "$demo"' EXIT
cd "$demo"

cat > package.json <<'JSON'
{ "name": "my-app", "scripts": { "build": "tsc -b", "test": "vitest", "check:types": "tsc --noEmit" } }
JSON

cat > CLAUDE.md <<'MD'
<!-- testbud-disable require-instructions-spec -->

# CLAUDE.md

## Key files

The auth entry point is at <!-- testbud:file src/auth/login.ts --> `src/auth/login.ts`.
The build config lives in <!-- testbud:file package.json --> `package.json`.

## Commands

Typecheck before pushing: <!-- testbud:cmd "npm run check" --> `npm run check`.
MD

# (the file the CLAUDE.md claims exists never got created — it "moved")

echo "$ testbud lint CLAUDE.md"
echo
$TESTBUD lint CLAUDE.md || true
