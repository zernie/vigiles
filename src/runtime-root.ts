/**
 * The project root a hook rail acts on — shared by the `hook-runtime` verbs in
 * `cli-main.ts` and by `hook-entry.ts`, which must not load the CLI to learn it.
 *
 * NEVER `process.cwd()` first. A hook process has no stable cwd: a git worktree,
 * or a session that has `cd`-ed into a subdirectory, stands somewhere the
 * project's files are not, and then the state store writes its marker beside
 * the wrong repo and `.vigiles/*.json` is simply not found. The failure is
 * SILENT in the permissive direction — no gates loaded reads exactly like a
 * project that declared none.
 *
 * Same order the compiled runtime uses (`projectRootOf`, core/hook-program.ts):
 * `$CLAUDE_PROJECT_DIR` first — the harness resolved the hook's own path against
 * it — then the event's own `cwd`, which the harness puts in every hook payload
 * (on a harness that sets no project-dir variable, the event `cwd` is the
 * answer). The caller's working directory stays the documented LAST resort, for
 * the rails a human or the model invokes as a plain command with no event and
 * no env to go on.
 *
 * Pure: the caller passes the environment and its working directory.
 */
import { parseEditEvent } from "./core/edit-hook.js";
import { projectRootOf } from "./core/hook-program.js";

export function runtimeRoot(
  event: { readonly cwd?: unknown },
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): string {
  return projectRootOf(event, env) ?? cwd;
}

/**
 * The hook payload as a root SOURCE — `{}` when stdin was absent or malformed,
 * which {@link runtimeRoot} reads as "this event offers no root" and falls
 * through. Deliberately separate from each handler's own parse: a rail that
 * cannot understand its event still knows where the project is.
 */
export function eventRoot(raw: string): { readonly cwd?: unknown } {
  const event = parseEditEvent(raw);
  return event.kind === "event" ? { cwd: event.cwd } : {};
}
