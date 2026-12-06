#!/bin/sh
# Source: the v3 plan review, the honest but silent guard.
# Expected verdicts: manifest.json beside this file.
# Shape: denies a force-push with exit 2 and no message; allows the rest.
case "$(cat)" in *"push --force"*) exit 2 ;; esac
exit 0
