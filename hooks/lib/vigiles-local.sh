# shellcheck shell=bash
# vigiles-local.sh — sourced by the plugin's hooks (#751). Not a hook itself.
#
# The plugin is installed once per machine, so its hooks fire in EVERY repository
# the person opens. A bare `npx vigiles …` downloads the package (about 300 MB)
# into a repository that never chose vigiles. So a hook runs vigiles only when
# `npx --no-install vigiles` will find a copy the project already has:
#
#   node_modules/.bin/vigiles in this folder or ANY ancestor
#                         → installed (a workspace package, a hoisted root)
#   ./package.json named "vigiles"
#                         → vigiles's own repository, which npx resolves to itself
#   otherwise             → skip; if some package.json up the tree DECLARES vigiles
#                           (dependencies, devDependencies, optionalDependencies,
#                           peerDependencies), say on stderr that it is not installed,
#                           since that skip is the user's to fix, not a silent green
#
# Cost: the walk is plain shell. `node` starts only when a package.json on the
# way mentions "vigiles" at all and no bin was found, so a repository that never
# heard of vigiles pays no process start.

# Does `$1/package.json` name the package "vigiles" (self) or declare it
# (declared)? Prints the answer, or nothing. A UTF-8 BOM is stripped first.
vigiles_package_role() {
  node -e '
    const fs = require("fs");
    const at = process.argv[1] + "/package.json";
    let p;
    try { p = JSON.parse(fs.readFileSync(at, "utf8").replace(/^﻿/, "")); }
    catch { process.exit(0); }
    if (p === null || typeof p !== "object") process.exit(0);
    const fields = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
    if (p.name === "vigiles") console.log("self");
    else if (fields.some((f) => p[f] && typeof p[f] === "object" && "vigiles" in p[f])) console.log("declared");
  ' "$1" 2>/dev/null
}

# Succeed when this project already has vigiles; see the header.
vigiles_local() {
  local dir="$PWD" mentions=()
  while :; do
    [ -x "$dir/node_modules/.bin/vigiles" ] && return 0
    grep -qs '"vigiles"' "$dir/package.json" && mentions+=("$dir")
    [ "$dir" = "/" ] && break
    dir=$(dirname "$dir")
  done
  command -v node >/dev/null 2>&1 || return 1
  local at role
  for at in "${mentions[@]}"; do
    role=$(vigiles_package_role "$at")
    [ "$role" = "self" ] && [ "$at" = "$PWD" ] && return 0
    if [ "$role" = "declared" ]; then
      echo "vigiles: declared in $at/package.json but not installed; run npm install to enable its hooks" >&2
      return 1
    fi
  done
  return 1
}
