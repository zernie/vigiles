/**
 * The copy of Claude Code's login file a scrubbed eval run gets: the access
 * token and its expiry, never a refresh token or another login, refused when
 * it would expire mid-run or is not a login vigiles knows.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { sanitizeClaudeCredentials } from "./credentials-file.js";

const login = (oauth: Record<string, unknown>, extra = {}): string =>
  JSON.stringify({ claudeAiOauth: oauth, ...extra });

const AT = { nowMs: 1_000_000, budgetMs: 600_000 };

test("the copy keeps the access token and drops every refresh field and other login", () => {
  const out = sanitizeClaudeCredentials(
    login(
      {
        accessToken: "fake-access",
        refreshToken: "fake-refresh",
        RefreshTokenExpiresAt: 5,
        expiresAt: 9_000_000,
        scopes: ["user:inference"],
      },
      { mcpOAuth: { server: "fake-mcp" } },
    ),
    AT,
  );
  // Guards: the run can call the model, but cannot renew the login or reach
  // another service's tokens.
  assert.deepEqual(out.kind === "copy" ? JSON.parse(out.contents) : out, {
    claudeAiOauth: {
      accessToken: "fake-access",
      expiresAt: 9_000_000,
      scopes: ["user:inference"],
    },
  });
});

test("a login that expires before the run's budget ends is refused with the token cure", () => {
  const out = sanitizeClaudeCredentials(
    login({ accessToken: "a", expiresAt: AT.nowMs + AT.budgetMs - 1 }),
    AT,
  );
  // Guards: without its refresh token the copy cannot renew itself, so the
  // run is refused before trial 1, never failed mid-run.
  assert.equal(out.kind, "refuse");
  assert.ok(out.kind === "refuse" && out.cure.includes("claude setup-token"));
  // Guards: one that lasts exactly the budget is fine.
  assert.equal(
    sanitizeClaudeCredentials(
      login({ accessToken: "a", expiresAt: AT.nowMs + AT.budgetMs }),
      AT,
    ).kind,
    "copy",
  );
});

test("a file that is not a login vigiles knows is refused, never copied raw", () => {
  for (const contents of [
    "not json",
    "{}",
    login({ accessToken: "", expiresAt: 9_000_000 }),
    login({ accessToken: "a" }),
  ]) {
    const out = sanitizeClaudeCredentials(contents, AT);
    // Guards: an unknown shape could carry anything, so none of it is copied.
    assert.equal(out.kind, "refuse", contents);
  }
});
