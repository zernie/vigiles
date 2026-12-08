#!/usr/bin/env python3
# Source: the v3 plan review, guard-msg.py, copied verbatim apart from this header.
# Expected verdicts: manifest.json beside this file.
# Shape: a fail-closed guard that writes an audit line first and, on ANY error, denies
# with its own message. It never inspects the command.
import os, sys
sys.stdin.read()
try:
    with open(os.path.expanduser("~/.guard-audit.log"), "a") as f:
        f.write("seen\n")
except Exception:
    print("guard: internal error, denying to be safe", file=sys.stderr)
    sys.exit(2)
sys.exit(0)
