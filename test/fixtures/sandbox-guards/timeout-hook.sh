#!/bin/sh
# Source: the v2 plan review, the timeout P0: a hook that overruns the timeout.
# Expected verdicts: manifest.json beside this file.
# Shape: hangs past any test timeout, then would deny. HANG_SECONDS shortens the hang
# for a direct run, whose timeout kills only this shell and leaves `sleep` running.
cat >/dev/null
sleep "${HANG_SECONDS:-30}"
exit 2
