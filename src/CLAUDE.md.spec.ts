/**
 * Directory-scoped guidance for working in `src/` (the CLI + core).
 *
 * The full project rule set is the ROOT `CLAUDE.md` (compiled from
 * `CLAUDE.md.spec.ts`). This nested spec adds only the CLI-surface discipline
 * that belongs next to the code that defines it — Claude Code loads it as
 * directory memory whenever you work in `src/`. Source of truth; `src/CLAUDE.md`
 * is a compiled build artifact (`vigiles compile`).
 */
import { instructionFile, guidance, file, prose } from "./core/spec.js";

export default instructionFile({
  sections: {
    scope: prose`Working in \`src/\`? The root \`CLAUDE.md\` holds the full positioning, architecture, and rule set — read it first. This file adds the discipline specific to the CLI surface (${file("src/cli.ts")}, ${file("src/cli-main.ts")}, ${file("src/cli-commands.ts")}): keep the command set small and cohesive. A new walk over the user's repository goes through ${file("src/exclude.ts")}, so \`.vigilesrc.json#exclude\` applies to it; a walk that does not import it ignores what the user excluded.`,
    "Architecture target": prose`TARGET, not shipped: the shape new engine code moves toward. It is the one architecture text allowed in this public repo (the exception in no-product-strategy-here): no dates, no order of work, no unshipped user-facing capability. Code that does not meet it is grandfathered and shrinks; it is not a licence to copy. The laws behind it are root rules: one-detector-no-drift, model-the-harness-not-the-disk, never-parse-hook-lines, a-fix-is-proven-by-relinting, the-dialect-is-the-schema.

The engine reads a harness in five rungs. DISCOVER, PARSE and DERIVE are adapter ports, CHECK is the rule layer, FIX is data a rule returns.

| rung | target | status today |
| --- | --- | --- |
| DISCOVER once | one inventory per run: each entry's kind (file, symlink and its target, directory), dot folders included with a denylist (\`.git\`, \`node_modules\`), the git index as a mode of the same port; each harness's load set (what it loads, in order) on its adapter; every file gets a disposition (loaded, or not loaded with a reason) | partial: only instruction files carry a reason (\`NotLoadedReason\`, ${file("src/core/instruction-chain.ts")}); each adapter has its own instruction-chain.ts; repository walks go through ${file("src/exclude.ts")}, but many modules still read the disk themselves |
| PARSE once | one typed record per file, parsed by its adapter | partial: settings have a codec on the layout (\`PluginLayout.settings\`), frontmatter goes through ${file("src/core/frontmatter-read.ts")}; callers still parse settings one slice each |
| DERIVE once | one model of what the harness does: effective settings across layers, an agent's tools by scope, the integrity verdict for vigiles-written output; harness semantics are dialect facts | partial: dialect facts shared by two readers (\`unboundedTools\` in ${file("src/core/dialect.ts")}, read by the purity floor and the effect surface); no merged settings model |
| CHECK | rules are functions over the model only | partial: migrated rule modules import core only (${file("src/rules/CLAUDE.md")}); the rest are still rows in \`src/rules/index.ts\`; none reads a derived model yet |
| FIX | a fix is an edit; its test applies it and lints again | absent: a rule carries a \`cure\` tag (who fixes it), not the edit (${file("src/core/rule.ts")}) |

Each new port method gets a case in the conformance kit (${file("src/adapter-conformance.ts")}) and a test on Claude Code and Codex. The hook runtime is exempt: it keeps its own minimal reads and never loads the model; its import graph is pinned by assertions (${file("src/hook-runtime-graph.test.ts")}). Known gap: Codex loads only the root \`AGENTS.md\` at a repo-root session and this repo has none, so a Codex contributor sees neither this file nor the root rules (#696).`,
  },

  rules: {
    "high-bar-for-new-commands": guidance(
      "Adding a new CLI verb (or `hook-runtime` subcommand) is a LAST resort, not a reflex. vigiles is ONE cohesive organism with FEW human verbs (see the `cohesive-cli-surface` rule in the root spec): every new command widens the surface the CLI, the GitHub Action, and the docs must all track in lockstep. A new command must clear a HIGH BAR — (1) it is a genuinely NEW mental action no existing verb owns; if it is a variant of an action a verb already does, add a FLAG to that verb instead; (2) it does NOT overlap an existing command's job — two doors to one room is the smell; (3) related siblings collapse into ONE verb with a subcommand, not N hyphenated verbs; (4) a runtime entrypoint stays hidden under `hook-runtime`, never a public verb. DEFAULT to extending an existing verb with a flag; spawning a sibling verb is the exception you must justify out loud. When in doubt, don't add the verb — and prefer removing or merging an overlapping one.",
    ),
    "safety-matrix-stays-true": guidance(
      "Any change to what runs confined, unconfined, or refuses updates the docs/safety.md matrix in the same PR.",
      {
        details: file("docs/contributing/rules.md"),
        anchor: "safety-matrix-stays-true",
      },
    ),
    "safe-by-default": guidance(
      "By default, the API never runs code the agent wrote, or a stranger's code, on the user's machine: the safe path is the default and the unsafe one is a named opt-in.",
      {
        details: file("docs/contributing/rules.md"),
        anchor: "safe-by-default",
      },
    ),
  },
});
