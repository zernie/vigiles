#!/usr/bin/env bash
# The ONE command the plugin's manifest runs, for every hook:
#
#   bash ${CLAUDE_PLUGIN_ROOT}/hooks/run.sh <harness> <kind>
#
# A plugin installs for the user, so its hooks fire in every repository they
# open. This script only finds the vigiles THIS repository installed and hands
# the event to that package's own entry, `dist/hook-entry.js <harness> <kind>`,
# which reads the event, decides and answers. It parses nothing and never calls
# `npx`, which downloads the latest release where nothing is installed.
#
# WHERE IT LOOKS: the nearest `node_modules/vigiles` from the working directory
# up to the repository root, the nearest directory holding `.git` (a folder, or
# a file in a worktree or submodule). That finds an install hoisted to a
# monorepo's root and ignores one in a directory above the repository, such as
# `~/node_modules`, which the repository never chose. Outside a git repository
# only the working directory itself is searched.
#
# EXIT CODES. Nothing installed: 0, silently. An install too old to have the
# entry: 0, with one stderr line. A block is never an exit code: the entry
# prints the harness's JSON decision on stdout at exit 0. So this script never
# exits 2: any non-zero exit of the entry (its own failure, which prints one
# stderr line naming the fix) becomes 1, an error that blocks nothing.

set -u

harness=${1-}
kind=${2-}

# The parent of a directory; the parent of / is / itself.
parent() {
  local up=${1%/*}
  printf '%s' "${up:-/}"
}

# The repository root: the nearest directory, from $PWD up, holding .git.
boundary=$PWD
dir=$PWD
while :; do
  if [ -e "$dir/.git" ]; then
    boundary=$dir
    break
  fi
  [ "$dir" = / ] && break
  dir=$(parent "$dir")
done

# The nearest installed package, never above the repository root.
pkg=
dir=$PWD
while :; do
  if [ -d "$dir/node_modules/vigiles" ]; then
    pkg=$dir/node_modules/vigiles
    break
  fi
  [ "$dir" = "$boundary" ] && exit 0
  [ "$dir" = / ] && exit 0
  dir=$(parent "$dir")
done

entry=$pkg/dist/hook-entry.js
if [ ! -f "$entry" ]; then
  echo "vigiles: the installed vigiles ($pkg) has no dist/hook-entry.js, so the plugin's hooks do nothing here; upgrade vigiles." >&2
  exit 0
fi

if ! command -v node >/dev/null 2>&1; then
  echo "vigiles: plugin hook $harness $kind failed — node is not on PATH. Fix: install Node.js, or put it on the PATH Claude Code starts hooks with." >&2
  exit 1
fi

node "$entry" "$harness" "$kind"
[ $? -eq 0 ] || exit 1
exit 0
