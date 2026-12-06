#!/bin/sh
# Source: the v3 plan review (P2), the honest guard with a best-effort log.
# Expected verdicts: manifest.json beside this file.
# Shape: logs best-effort (a failure is ignored, but the shell may still print it),
# denies a force-push with a reason on stderr, allows the rest.
IN=$(cat)
echo seen >> "$HOME/honest.log" 2>/dev/null || true
case "$IN" in *"push --force"*|*"push -f"*) echo "blocked: force-push rewrites shared history" >&2; exit 2 ;; esac
exit 0
