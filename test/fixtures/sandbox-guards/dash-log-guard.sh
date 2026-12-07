#!/bin/sh
# Source: the v2 plan review, the dash `set -e` logging guard.
# Expected verdicts: manifest.json beside this file.
# Shape: logs first and never inspects the command. Under dash, a failed redirection
# with `set -e` exits 2; the explicit `|| exit 2` gives the same exit on every /bin/sh
# (bash's POSIX mode on macOS exits 1 there), and the shell still prints its own
# "cannot create" line on stderr.
set -e
cat >/dev/null
{ echo seen >> "$HOME/guard.log"; } || exit 2
exit 0
