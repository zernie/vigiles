/**
 * The hook row `vigiles init` writes into `.codex/config.toml` (#751), as pure
 * data: the protocol spreads it in, and the layout carries it, so the scan
 * recognises a row where the protocol (which merges settings files) cannot be
 * loaded.
 */
import { INIT_NUDGE_COMMANDS } from "../../core/hook-command.js";
import type { InitRowFacts } from "../../core/hook-protocol.js";

export const codexInitRows: InitRowFacts = {
  // The post-edit dispatcher with the refs and test-reminder checks only. Codex
  // edits through `apply_patch`, so there is no pre-edit gate and no
  // compile-on-edit here.
  initHooks: [
    { event: "PostToolUse", matcher: "^apply_patch$", kind: "post-edit" },
  ],
  // Codex runs a hook in the session cwd, which may be a subdirectory, and sets
  // no project-dir variable; its hooks page resolves repo-local hooks from the
  // git root ("prefer resolving from the git root instead of using a relative
  // path"). The entry itself takes its root from the event's `cwd`.
  projectDirExpr: '"$(git rev-parse --show-toplevel)"',
  projectDirBase: "git-root",
  // What `init` wrote before the rows: the two nudges through npx, and the bare
  // refs form older setups used. Matched by equality only.
  legacyInitHooks: [
    INIT_NUDGE_COMMANDS.evalLock,
    INIT_NUDGE_COMMANDS.refs,
    "npx vigiles hook-runtime refs",
  ],
};
