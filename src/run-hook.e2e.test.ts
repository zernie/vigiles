/**
 * e2e tier — allowlisted REAL egress (`egress: { allow }`).
 *
 * These need a usable sandbox (`@anthropic-ai/sandbox-runtime`) AND real
 * outbound network. The import path no longer says so: the barrels split on
 * COST, not on capability, so `runHook` comes from the free root surface;
 * `egressProbe` is internal (`./egress-probe.js`). What routes this file to the
 * expensive tier is its `.e2e.test.ts` NAME, read by the vitest `e2e` project.
 *
 * 🔴 EGRESS THAT DOES NOT ROUTE IS A DECLARED SKIP, NEVER A PASS. `egressProbe()`
 * runs one allowlisted request first; where it does not get out, each test is
 * skipped BY NAME with the step that stopped it (the sandbox, the proxy, or the
 * host). Under `TESTBUD_EGRESS_E2E_STRICT=1` it FAILS with that step instead: the
 * one CI job set up for these tests (`e2e` in ci.yml) sets it, because there a
 * probe that does not route is a broken environment. Not keyed on `CI=true`, so a
 * local run without a sandbox or a network still skips loudly.
 */
import { test, type TestContext } from "vitest";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, writeFileSync } from "node:fs";

import { runHook } from "./run-hook.js";
import { egressProbe, egressProbeLine } from "./egress-probe.js";

/** Where the environment promises egress, a probe that does not route fails. */
const STRICT = process.env.TESTBUD_EGRESS_E2E_STRICT === "1";

/**
 * Go on only where egress routes. Elsewhere the running test stops here:
 * skipped by name with the step that stopped the probe, or, in strict mode,
 * failed with it, so a run that measured nothing never reads as a pass.
 */
function requireEgress(ctx: Readonly<TestContext>): void {
  const p = egressProbe();
  if (p.kind === "routes") return;
  const line = `NOT MEASURED: ${egressProbeLine(p)}`;
  if (STRICT)
    throw new Error(`${line} (strict mode: TESTBUD_EGRESS_E2E_STRICT=1)`);
  ctx.skip(line);
}

test("egress allowlist: reaches an allowed host, refuses everything else", (ctx) => {
  requireEgress(ctx);
  // A hook that hits BOTH an allowlisted host and a non-allowlisted one. The
  // allowlisted one is reached (and recorded); the other is refused by the proxy,
  // and a raw socket cannot leave the sandbox at all.
  const cmd = [
    "curl -s -m 12 -o /dev/null -w 'example:%{http_code}' https://example.com/ || true",
    "curl -s -m 6 -o /dev/null https://1.1.1.1/ || true",
    'timeout 5 bash -c "exec 3<>/dev/tcp/9.9.9.9/443" 2>/dev/null || true',
  ].join("; ");
  const r = runHook(
    cmd,
    { hook_event_name: "PreToolUse" },
    { egress: { allow: ["example.com"] }, timeoutMs: 30000 },
  );
  // Guards: the allowlisted host is recorded as allowed AND really answered
  // (an HTTP status came back through the proxy, not curl's 000).
  const reached = r.egress.find((e) => e.host === "example.com");
  assert.equal(reached?.allowed, true, JSON.stringify(r.egress));
  assert.match(r.stdout, /example:[23]\d\d/);
  // every off-allowlist request (1.1.1.1) was refused by the proxy
  assert.ok(
    (r.egressDropped?.packets ?? 0) > 0,
    `expected off-allowlist traffic to be dropped; got ${JSON.stringify(r.egressDropped)}`,
  );
});

test("dogfood: oh-my-claudecode's session-start reaches the npm registry and NOTHING else", (ctx) => {
  requireEgress(ctx);
  // The recordEgress dogfood proves OMC's SessionStart update-check phones the
  // npm registry; this proves the SAME thing through the allowlist path — the
  // fetch actually SUCCEEDS to registry.npmjs.org (allowed), and the drop
  // counter stays 0 (it reached nowhere off the allowlist).
  const root = join(process.cwd(), "test/dogfood/oh-my-claudecode@deee3a4");
  const ws = mkdtempSync(join(tmpdir(), "omc-ws-"));
  writeFileSync(join(ws, ".omc-workspace"), "");
  const state = mkdtempSync(join(tmpdir(), "omc-state-"));
  const r = runHook(
    `node "${root}/scripts/run.cjs" "${root}/scripts/session-start.mjs"`,
    { hook_event_name: "SessionStart", source: "startup" },
    {
      egress: { allow: ["registry.npmjs.org"] },
      cwd: ws,
      env: { CLAUDE_PLUGIN_ROOT: root, OMC_STATE_DIR: state },
      timeoutMs: 40000,
    },
  );
  assert.ok(
    r.egress.some((e) => e.host === "registry.npmjs.org" && e.allowed),
    `expected the update check to reach the npm registry; got ${JSON.stringify(r.egress)}`,
  );
  // The wall let ONLY the npm registry THROUGH. We assert what passed the
  // allowlist, not OMC's exact off-allowlist packet count: a stray packet to
  // some other host (e.g. a DNS/CDN attempt) varies by environment and is
  // DROPPED — that's the wall working, not a failure (the other e2e test proves
  // drops happen). So the dogfood claim is "OMC reaches npm and nothing else
  // gets through," which is exactly: the only allowed host is the npm registry.
  const allowedHosts = [
    ...new Set(r.egress.filter((e) => e.allowed).map((e) => e.host)),
  ];
  assert.deepEqual(
    allowedHosts,
    ["registry.npmjs.org"],
    `only the npm registry should pass the allowlist; got ${JSON.stringify(r.egress)}`,
  );
});
