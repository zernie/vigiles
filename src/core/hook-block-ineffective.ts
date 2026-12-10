/**
 * Hook-block-ineffective detector — the #1 verified hook pain ("false confidence").
 *
 * A safety hook that LOOKS like it blocks but SILENTLY DOESN'T. Two shapes:
 *
 * 1. **wrong-event** — the script tries to block (contains `exit 2`, a legacy
 *    `"decision":"block"` JSON, or a `"permissionDecision":"deny"`) but is
 *    registered on an event where a block is SILENTLY IGNORED ENTIRELY —
 *    SessionStart / SessionEnd / Notification / PreCompact, where exit 2 writes
 *    stderr only to the user (no veto, no model feedback). The author believes a
 *    gate is in place; nothing happens. (#19009 names the class.) NB `PostToolUse`
 *    is deliberately NOT flagged: there exit 2 feeds stderr back to the model — a
 *    legitimate FEEDBACK channel (a nudge/lint hook), not a failed block, and the
 *    block-vs-feedback intent isn't deterministically separable.
 *
 * 2. **wrong-field** — the hook IS on a permission-gated event (e.g. PreToolUse)
 *    but emits the LEGACY top-level `"decision":"block"` field instead of the
 *    required `hookSpecificOutput.permissionDecision:"deny"`. A copied template
 *    (PostToolUse style → PreToolUse registration) is the usual cause; the deny
 *    is silently discarded, nothing is blocked.
 *
 * Both shapes cause identical user-visible behaviour: the hook "works" (exits,
 * no crash) but never actually stops anything. The only signal is "why did this
 * run anyway?" after an incident.
 *
 * FP-SAFETY — conservative literal patterns only, `warn` severity by default:
 *   - `exit 2` is matched by a shell-context regex that requires surrounding
 *     whitespace/control chars to avoid false-positives on `exit 200` or a
 *     `git status --exit-code 2` argument.
 *   - JSON decision patterns are matched literally (no partial JSON walking).
 *   - Nothing is flagged on an unknown event (we only know which events CAN
 *     block because the caller injected that set).
 *
 * HARNESS-NEUTRAL — the sets of blocking events and permission-decision events
 * are INJECTED from the dialect (never hard-coded here). The caller supplies the
 * Claude Code sets; a Codex adapter supplies its own. This is the same
 * dependency-injection pattern used by `verifyHookEvents` and `verifyToolContract`
 * (core ⊄ adapter — one-detector-no-drift).
 *
 * ONE detector reused by scan + the `hook-block-ineffective` lint rule (two
 * callers, no drift). See `research/hook-pain-points.md` for the verified corpus
 * and `docs/compiled-hooks.md` for the authoritative fix (compiled hooks make
 * this whole class unrepresentable).
 *
 * Node-free: the `readFileSync` IO is REQUIRED (injected by the caller — the disk
 * scan passes `node:fs`, the browser engine a map-backed read), so this module
 * never statically imports `node:fs` and bundles clean in a browser.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The two "looks like it blocks but doesn't" failure shapes. */
export type HookBlockKind = "wrong-event" | "wrong-field";

/** One false-confidence finding: a hook that appears to block but silently won't. */
export interface HookBlockFinding {
  readonly event: string;
  readonly kind: HookBlockKind;
  /** The hook script that was inspected (path if resolved from a script file, else null = inline command). */
  readonly scriptPath: string | null;
  readonly message: string;
}

/** A single hook registration to inspect. */
export interface HookScriptEntry {
  readonly event: string;
  readonly matcher?: string;
  /** The hook command line as registered. */
  readonly command: string;
  /** Resolved path to the script file the command runs, if known (else null → inspect `command`). */
  readonly scriptPath?: string | null;
}

/** Options for {@link hookBlockIssues}. All fields are injectable for testability. */
export interface HookBlockOptions {
  /**
   * Events on this harness where a block decision (`exit 2` / a deny field) is
   * SILENTLY IGNORED ENTIRELY — no veto AND no feedback to the model (Claude
   * Code's `SessionStart`/`SessionEnd`/`Notification`/`PreCompact`: exit 2 there
   * only writes stderr to the user). These are the ONLY events the "wrong-event"
   * check fires on, so it stays FP-safe.
   *
   * Deliberately EXCLUDES `PostToolUse`: a `PostToolUse` exit 2 feeds stderr back
   * to the model — a legitimate FEEDBACK channel, NOT a failed block — so flagging
   * it would cry wolf on every nudge/lint hook (the dogfood lesson: testbud's own
   * `refs-nudge.sh` is exactly that shape). A hook that exits 2 on `PostToolUse`
   * intending to BLOCK is misguided, but that intent is not deterministically
   * distinguishable from feedback, so we don't flag it.
   */
  readonly noEffectEvents: ReadonlySet<string>;
  /**
   * Events that require the structured `permissionDecision` field for a deny
   * (e.g. `PreToolUse`). On these events the legacy top-level `"decision":"block"`
   * field is ignored; only `hookSpecificOutput.permissionDecision:"deny"` works.
   */
  readonly permissionDecisionEvents: ReadonlySet<string>;
  /**
   * REQUIRED file read (the disk caller injects `node:fs`
   * `readFileSync(p, "utf8")`; the browser engine a map-backed read). Should
   * return `""` on any error so a missing / unreadable script doesn't crash the
   * detector — it simply produces no findings for that entry.
   */
  readonly readFileSync: (p: string) => string;
}

// ---------------------------------------------------------------------------
// Block-mechanism patterns (conservative / FP-safe)
// ---------------------------------------------------------------------------

/**
 * An `exit 2` statement.
 *
 * Requires a shell-context separator before `exit` (start-of-line, whitespace,
 * `;`, `&`, `|`) and word-boundary / separator after `2` — so `exit 200` and
 * `--exit-code 2` are NOT matched.
 */
const EXIT_2 = /(^|[\s;&|])exit\s+2(\s|;|$|['")])/m;

/**
 * A status-2 exit in a NON-shell hook script (a hook file may be `.js`/`.mjs`/
 * `.py`/`.rb`): `process.exit(2)` (Node), `sys.exit(2)` / `exit(2)` (Python),
 * `Process.exit(2)` / `exit(2)` (Ruby), `os._exit(2)`. So a guard written in
 * Node/Python on a no-effect event isn't shown clean.
 */
const EXIT_2_CODE =
  /\b(?:process\.exit|sys\.exit|os\._exit|Process\.exit|exit)\s*\(\s*2\s*\)/;

/**
 * A legacy top-level `"decision":"block"` or `"decision":"deny"` JSON field.
 * This is the OLD Claude Code hook output format. On permission-gated events
 * (PreToolUse) it is ignored; on non-blocking events it never had any effect.
 */
const DECISION_BLOCK = /"decision"\s*:\s*"(block|deny)"/;

/**
 * The CORRECT structured deny for permission-gated events:
 * `"permissionDecision":"deny"` or `"permissionDecision":"ask"`.
 * (Both require a structured response, as opposed to the legacy field.)
 */
const PERMISSION_DENY = /"permissionDecision"\s*:\s*"(deny|ask)"/;

/**
 * A `"continue": false` halt — the OTHER documented way a Claude Code hook stops
 * an action (it ends the turn and returns `stopReason` to the agent).
 *
 * Read ONLY as a SUPPRESSOR of `wrong-field`, never as a block ATTEMPT, and the
 * asymmetry is the whole point. #174 proposed adding it alongside the three
 * mechanisms above; doing that would have made `wrong-event` fire on a hook that
 * works, because a halt is NOT event-scoped — it stops the turn from
 * `SessionStart` just as it does from `PreToolUse`, which is precisely the set
 * `wrong-event` flags. For a rule that can be wired at `error`, a false positive
 * costs more than a miss: it fails a correct build, and a rule that fails
 * correct builds gets switched off rather than fixed.
 *
 * What it legitimately fixes is the reverse: a hook on a permission-gated event
 * that pairs a legacy `"decision":"block"` with a real halt was told "nothing is
 * blocked" while it blocked.
 */
const CONTINUE_FALSE = /"continue"\s*:\s*false/;

// ---------------------------------------------------------------------------
// Detector
// ---------------------------------------------------------------------------

/**
 * Detect false-confidence "blocks" across a set of hook entries.
 *
 * Returns one {@link HookBlockFinding} per entry (at most one per entry —
 * `wrong-event` takes precedence over `wrong-field`). Identical
 * (event, kind, scriptPath) pairs are de-duped.
 *
 * @param entries - The hook registrations to inspect (event + command/script).
 * @param opts    - Injected sets of blocking/permission events, and the required
 *                  `readFileSync` (disk caller: node:fs; browser: map-backed).
 */
/**
 * Drop FULL-LINE comments (a line whose first non-whitespace char is `#` — shell /
 * Python / Ruby — or `//` — JS) before scanning for block mechanisms, so an
 * `exit 2` merely MENTIONED in a comment/shebang isn't read as a real block
 * attempt (dogfood D2). Deliberately full-line only: a real `exit 2` statement
 * never starts with `#`, and stripping inline `# …` would risk removing a `#`
 * inside a quoted string (under-detecting a genuine block).
 */
function stripFullLineComments(text: string): string {
  return text
    .split("\n")
    .filter((line) => {
      const t = line.trimStart();
      return !t.startsWith("#") && !t.startsWith("//");
    })
    .join("\n");
}

export function hookBlockIssues(
  entries: readonly HookScriptEntry[],
  opts: HookBlockOptions,
): HookBlockFinding[] {
  const { noEffectEvents, permissionDecisionEvents } = opts;
  const readFile = opts.readFileSync;
  const findings: HookBlockFinding[] = [];
  const seen = new Set<string>();

  for (const entry of entries) {
    // Determine the script text and the canonical "path" label for findings.
    const scriptPath = entry.scriptPath ?? null;
    const rawText =
      scriptPath !== null ? readFile(scriptPath) : (entry.command ?? "");

    // Detect block mechanisms on the code with full-line comments removed, so an
    // `exit 2` only talked about in a comment/shebang isn't a false "block".
    const text = stripFullLineComments(rawText);
    const hasExit2 = EXIT_2.test(text) || EXIT_2_CODE.test(text);
    const hasDecisionBlock = DECISION_BLOCK.test(text);
    const hasPermissionDeny = PERMISSION_DENY.test(text);
    const hasContinueFalse = CONTINUE_FALSE.test(text);

    // Deliberately NOT `|| hasContinueFalse` — see CONTINUE_FALSE.
    const triesBlock = hasExit2 || hasDecisionBlock || hasPermissionDeny;
    if (!triesBlock) continue;

    let kind: HookBlockKind | null = null;
    let message = "";

    if (noEffectEvents.has(entry.event)) {
      // wrong-event: a block on an event where it's silently ignored entirely
      // (no veto AND no feedback — stderr goes to the user, not the model).
      kind = "wrong-event";
      message =
        `This hook tries to block (exit 2 / "decision" / "permissionDecision") ` +
        `but on "${entry.event}" a block decision is silently ignored — it can ` +
        `neither veto nor feed the model back (stderr goes only to the user). ` +
        `Nothing is prevented. Move the gate to a blocking event (e.g. PreToolUse) ` +
        `so the deny fires BEFORE the action.`;
    } else if (
      permissionDecisionEvents.has(entry.event) &&
      hasDecisionBlock &&
      !hasPermissionDeny &&
      // A halt alongside the legacy field DOES stop the action, so the legacy
      // field being ignored costs nothing. Flagging it would be a false alarm.
      !hasContinueFalse
    ) {
      // wrong-field: on a permission-gated event, uses the legacy field.
      kind = "wrong-field";
      message =
        `On "${entry.event}" a deny must use ` +
        `\`hookSpecificOutput.permissionDecision:"deny"\`; this script uses the ` +
        `legacy top-level \`"decision"\` field, which is ignored on this event, ` +
        `so nothing is blocked. Update the JSON output to the structured form: ` +
        `\`{"hookSpecificOutput":{"permissionDecision":"deny"}}\`.`;
    }

    if (kind === null) continue;

    // De-dupe identical (event, kind, scriptPath) triples.
    const dedupeKey = `${entry.event}:${kind}:${scriptPath ?? ""}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    findings.push({ event: entry.event, kind, scriptPath, message });
  }

  return findings;
}
