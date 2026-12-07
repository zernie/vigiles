/**
 * The copy of Claude Code's login file (`~/.claude/.credentials.json`) that a
 * scrubbed eval run's throwaway HOME gets. Pure.
 *
 * The run is model-driven, so it holds only what it needs to call the model
 * for the length of the run: the access token and its expiry. The refresh
 * token is dropped, because it outlives the run and renews a login the user
 * never handed over. Other entries of the file (an MCP server's OAuth tokens,
 * for one) go too. Without the refresh token the copy cannot renew itself, so
 * a login that expires before the run's budget ends is refused before trial 1,
 * with the cure, rather than failing mid-run.
 *
 * The file's shape is Claude Code's, not a published schema: an entry it does
 * not recognise is refused with the cure, never copied raw.
 *
 * The runtime loads this module on first use (`claudeCodeRuntime.runEnv`), never
 * at the top: zod is a per-call cost on a compiled hook's path.
 */
import { z } from "zod";

import type { HomeFileSanitizer } from "../../entries/harness/kit.js";
import { CLAUDE_CREDENTIALS_FILE } from "./runtime.js";

const OAuth = z
  .object({
    accessToken: z.string().min(1),
    /** ms since the epoch. */
    expiresAt: z.number(),
  })
  .loose();

const CredentialsFile = z.object({ claudeAiOauth: OAuth }).loose();

const CURE =
  "Run `claude setup-token` and export CLAUDE_CODE_OAUTH_TOKEN with the token it prints";

/** The OAuth entry without any refresh field. */
function withoutRefresh(
  oauth: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(oauth).filter(([k]) => !k.toLowerCase().includes("refresh")),
  );
}

const minutes = (ms: number): string =>
  String(Math.max(0, Math.floor(ms / 60_000)));

function parsed(
  contents: string,
): Readonly<z.infer<typeof CredentialsFile>> | undefined {
  try {
    const r = CredentialsFile.safeParse(JSON.parse(contents));
    return r.success ? r.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The copy of the login file a run may hold, or why the run cannot use it.
 */
export const sanitizeClaudeCredentials: HomeFileSanitizer = (contents, at) => {
  const file = parsed(contents);
  if (file === undefined)
    return {
      kind: "refuse",
      why: `~/${CLAUDE_CREDENTIALS_FILE} is not a Claude Code login vigiles knows (no claudeAiOauth with accessToken and expiresAt), so a run's copy of it would not log in`,
      cure: CURE,
    };
  const left = file.claudeAiOauth.expiresAt - at.nowMs;
  if (left < at.budgetMs)
    return {
      kind: "refuse",
      why:
        `the Claude Code login in ~/${CLAUDE_CREDENTIALS_FILE} expires in ${minutes(left)} min, ` +
        `before this run's budget of ${minutes(at.budgetMs)} min ends, and a run's copy cannot renew it`,
      cure: `${CURE}, or log in again right before the run`,
    };
  return {
    kind: "copy",
    contents: JSON.stringify({
      claudeAiOauth: withoutRefresh(file.claudeAiOauth),
    }),
  };
};
