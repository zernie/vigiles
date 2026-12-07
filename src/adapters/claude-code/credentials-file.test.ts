/**
 * The copy of Claude Code's login file a scrubbed eval run gets: the access
 * token and its expiry, never a refresh token or another login, refused when
 * it would expire mid-run or is not a login vigiles knows; and, through the
 * real sandbox, a confined run reads that copy in its own HOME while the
 * original stays denied.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { registeredHarnessSecrets } from "../../adapter-registry.js";
import type { ConfineResult } from "../../core/confine.js";
import { makeTmpDir } from "../../core/tmp-root.js";
import { srtConfiner } from "../../host/srt-confiner.io.js";
import { locateSrt } from "../../host/srt.io.js";
import { sanitizeClaudeCredentials } from "./credentials-file.js";
import { CLAUDE_CREDENTIALS_FILE } from "./runtime.js";

const srt = locateSrt();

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

/** A confined run over `realHome` with every registered login denied. */
function confinedRun(
  realHome: string,
  home: string,
  command: string,
): ConfineResult {
  const c = srtConfiner({
    cli: srt.kind === "found" ? srt.cli : "",
    path: process.env.PATH ?? "",
    secretHomes: [realHome],
    harnessSecrets: registeredHarnessSecrets(),
    startProxy: () => {
      throw new Error("no proxy expected");
    },
  });
  if (c.kind !== "usable") throw new Error("expected a usable confiner");
  return c.runSync({
    command,
    stdin: "",
    env: {},
    home,
    network: { kind: "none" },
    timeoutMs: 30_000,
  });
}

/** Write `text` at the login file's path under `home`. */
function plantLogin(home: string, text: string): void {
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(join(home, CLAUDE_CREDENTIALS_FILE), text);
}

test.skipIf(srt.kind !== "found")(
  "a confined run reads the sanitised copy in its own HOME, never the original",
  () => {
    const realHome = makeTmpDir("cc-realhome");
    const home = makeTmpDir("cc-ownhome");
    const original = login({
      accessToken: "fake-access",
      refreshToken: "fake-refresh",
      expiresAt: Date.now() + 3_600_000,
    });
    plantLogin(realHome, original);
    const copy = sanitizeClaudeCredentials(original, {
      nowMs: Date.now(),
      budgetMs: 60_000,
    });
    if (copy.kind !== "copy") throw new Error(copy.why);
    plantLogin(home, copy.contents);
    const r = confinedRun(
      realHome,
      home,
      `cat "$HOME/${CLAUDE_CREDENTIALS_FILE}"; echo; cat "${realHome}/${CLAUDE_CREDENTIALS_FILE}" 2>/dev/null || echo denied`,
    );
    // Guards: denying the real login file leaves the eval's sanitised copy
    // readable, and the copy carries no refresh token.
    assert.deepEqual(r.launched ? r.stdout.split("\n") : r.stderr, [
      copy.contents,
      "denied",
      "",
    ]);
    assert.ok(!copy.contents.includes("fake-refresh"));
  },
);
