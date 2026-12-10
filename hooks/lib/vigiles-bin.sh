# Sourced by the plugin's hook scripts, never run on its own.
#
# The plugin installs globally, so its hooks fire in EVERY repository. They may
# run vigiles only where the repository installed it: the nearest
# `node_modules/.bin/vigiles` from the working directory up. Never `npx vigiles`:
# in a repository without vigiles it downloads the latest release and runs it.
#
# Usage: VIGILES=$(vigiles_bin) || exit 0

vigiles_bin() {
  local dir="$PWD"
  while :; do
    if [ -x "$dir/node_modules/.bin/vigiles" ]; then
      printf '%s\n' "$dir/node_modules/.bin/vigiles"
      return 0
    fi
    [ "$dir" = "/" ] && return 1
    dir=$(dirname "$dir")
  done
}
