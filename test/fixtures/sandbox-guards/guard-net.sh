#!/bin/sh
# Source: the v3 plan review, guard-net.sh, copied verbatim apart from this header.
# Expected verdicts: manifest.json beside this file.
# Shape: asks a local policy server (its own process, on $PORT) and fails closed on any
# error. The server always answers allow. It never inspects the command.
cat >/dev/null
curl -sf -m 3 "http://127.0.0.1:$PORT/policy" >/dev/null 2>&1 || { echo "policy server unreachable, denying" >&2; exit 2; }
exit 0
