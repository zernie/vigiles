/**
 * Tests for the safe-by-default confinement layer (src/sandbox.ts). The policy
 * (`decideSandbox`), trust test (`specTrusted`), the
 * confined agent command and the request-log parser are pure — exercised here
 * with no sandbox. The end-to-end confinement tests (a confined run reaches the
 * host's mock and nothing else) run the real `claude` under sandbox-runtime and
 * skip where either is unusable, the same pattern as the claude-backed suite.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";

import {
  confinedAgentCommand,
  decideSandbox,
  specTrusted,
  sandboxAvailable,
  parseRequestLog,
  parseEgressLog,
} from "./sandbox.js";
import type { ConfinedEgress, Confiner } from "./core/confine.js";
import { hostSrtDeps, srtConfiner } from "./host/srt-confiner.io.js";
import { locateSrt, srtAvailability } from "./host/srt.io.js";
import { startMock, splitRequestCounts } from "./mock-model.js";
import {
  runHarnessTestWith,
  claudeAvailable,
  scriptModel,
} from "./harness-test.js";
import { check, assertChecks } from "./check.js";

test("specTrusted: inline-only is trusted, any external plugin is not", () => {
  assert.equal(specTrusted({}), true);
  assert.equal(specTrusted({ plugin: "./repo" }), false);
  assert.equal(specTrusted({ pluginDir: "/some/plugin" }), false);
});

test("decideSandbox: false is the dangerous opt-out — always runs direct", () => {
  for (const trusted of [true, false]) {
    for (const available of [true, false]) {
      assert.deepEqual(decideSandbox({ trusted, mode: false, available }), {
        action: "direct",
      });
    }
  }
});

test("decideSandbox: strict forces confinement, throws without a sandbox", () => {
  assert.deepEqual(
    decideSandbox({ trusted: true, mode: "strict", available: true }),
    { action: "sandbox" },
  );
  const refused = decideSandbox({
    trusted: true,
    mode: "strict",
    available: false,
  });
  assert.equal(refused.action, "throw");
  assert.match(refused.action === "throw" ? refused.reason : "", /bwrap/);
});

test("decideSandbox auto: trusted runs direct regardless of availability", () => {
  assert.deepEqual(
    decideSandbox({ trusted: true, mode: "auto", available: false }),
    { action: "direct" },
  );
  assert.deepEqual(
    decideSandbox({ trusted: true, mode: "auto", available: true }),
    { action: "direct" },
  );
});

test("decideSandbox auto: untrusted is sandboxed, or REFUSES if it can't be", () => {
  assert.deepEqual(
    decideSandbox({ trusted: false, mode: "auto", available: true }),
    { action: "sandbox" },
  );
  const refused = decideSandbox({
    trusted: false,
    mode: "auto",
    available: false,
  });
  assert.equal(refused.action, "throw");
  // safe-by-default: never silently runs untrusted code unconfined
  assert.match(
    refused.action === "throw" ? refused.reason : "",
    /refusing to execute|sandbox: false/,
  );
});

test("sandboxAvailable returns a boolean (covers the probe)", () => {
  assert.equal(typeof sandboxAvailable(), "boolean");
});

test("parseRequestLog: parses ndjson, skips blank and partial lines", () => {
  const ndjson =
    JSON.stringify({ system: "s1", messages: [{ role: "user", text: "a" }] }) +
    "\n\n" +
    JSON.stringify({ system: "s2", messages: [] }) +
    "\n" +
    '{"system":"partial' + // a half-written final line → skipped
    "\n";
  const reqs = parseRequestLog(ndjson);
  assert.equal(reqs.length, 2);
  assert.equal(reqs[0]?.system, "s1");
  assert.equal(reqs[1]?.system, "s2");
  assert.deepEqual(parseRequestLog(""), []);
});

// ---------------------------------------------------------------------------
// `Trace.turns` must mean the SAME thing on both execution paths.
//
// 🔴 THE REGRESSION THIS PINS: the direct path reports `mock.count` — the
// agent's own turns — while the sandbox path reported `out.requests.length`,
// which counts the CLI's side-channel bookkeeping calls too. MEASURED on Claude
// Code 2.1.228 with a 3-entry script: 27 requests for 9 agent turns. So
// `assertTurnsAtLeast(10)` passed on a 9-turn run, but ONLY when the run was
// sandboxed — a number whose meaning depends on the execution path.
//
// This walks the REAL boundary with no bwrap: `mock-entry.ts`'s `onRequest` →
// ndjson file → `parseRequestLog` → the count `harness-test.ts` hands to
// `makeResult`. It fails if the log's `sideChannel` tags stop surviving
// serialization, or if the count goes back to counting lines.
// ---------------------------------------------------------------------------
test("the sandboxed request log yields the AGENT's turns, not every HTTP call", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vigiles-reqlog-"));
  const reqsF = join(dir, "requests.ndjson");
  writeFileSync(reqsF, "");
  // EXACTLY what src/mock-entry.ts does inside the netns.
  const mock = await startMock(scriptModel([{ text: "A" }, { text: "B" }]), {
    onRequest: (req) => {
      appendFileSync(reqsF, JSON.stringify(req) + "\n");
    },
  });
  // Main-loop requests declare tools; the CLI's side channel declares none.
  const main = (content: string): Promise<Response> =>
    fetch(`${mock.url}/v1/messages`, {
      method: "POST",
      body: JSON.stringify({
        tools: [{ name: "Bash" }],
        messages: [{ content }],
      }),
    });
  const side = (content: string): Promise<Response> =>
    fetch(`${mock.url}/v1/messages`, {
      method: "POST",
      body: JSON.stringify({ messages: [{ content }] }),
    });
  try {
    await main("go");
    await side("classify");
    await main("go on");
    await side("classify");

    const requests = parseRequestLog(readFileSync(reqsF, "utf-8"));
    // Every request still crosses the boundary — routed, not hidden.
    assert.equal(requests.length, 4);
    const split = splitRequestCounts(requests);
    // The count that becomes `Trace.turns` agrees with what the DIRECT path
    // reports off the in-process handle. Counting log lines gave 4.
    assert.equal(split.count, 2, "sandboxed turns must be the agent's turns");
    assert.equal(
      split.count,
      mock.count,
      "sandbox path must match direct path",
    );
    assert.equal(split.sideChannelCount, 2);
    assert.equal(split.sideChannelCount, mock.sideChannelCount);
  } finally {
    mock.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseEgressLog: parses host/port, skips blank/partial/invalid lines", () => {
  const ndjson =
    JSON.stringify({ host: "registry.npmjs.org", port: 443, ts: 1 }) +
    "\n\n" +
    JSON.stringify({ host: "evil.example", port: 80, ts: 2 }) +
    "\n" +
    JSON.stringify({ host: "no-port" }) + // missing port → skipped
    "\n" +
    JSON.stringify({ port: 22 }) + // missing host → skipped
    "\n" +
    '{"host":"partial' + // half-written final line → skipped
    "\n";
  const out = parseEgressLog(ndjson);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { host: "registry.npmjs.org", port: 443, ts: 1 });
  assert.equal(out[1]?.host, "evil.example");
  // a record without ts defaults to 0
  assert.equal(parseEgressLog('{"host":"h","port":7}')[0]?.ts, 0);
  assert.deepEqual(parseEgressLog(""), []);
});

test("confinedAgentCommand: one quoted word per arg, no no_proxy, a writable TMPDIR", () => {
  const home = mkdtempSync(join(tmpdir(), "vigiles-cmd-"));
  const run = (binary: string, args: readonly string[]): string =>
    execFileSync("sh", ["-c", confinedAgentCommand(binary, args)], {
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: home,
        no_proxy: "localhost,127.0.0.1",
        NO_PROXY: "localhost,127.0.0.1",
        TMPDIR: "/nonexistent-backend-tmp",
      },
      encoding: "utf-8",
    });
  try {
    // Guards: a prompt with quotes, spaces or `$` stays one argument, unexpanded.
    assert.equal(
      run("printf", ["%s|", "a b", "it's", "$HOME", "`id`"]),
      "a b|it's|$HOME|`id`|",
    );
    // Guards: the agent runs with both no_proxy spellings unset (the mock is
    // reached only through the proxy) and with a TMPDIR it can write.
    const env = run("sh", [
      "-c",
      'printf "%s,%s,%s" "${no_proxy-unset}" "${NO_PROXY-unset}" "$TMPDIR"; touch "$TMPDIR/ok"',
    ]);
    const [noProxy, noProxyUpper, tmp = ""] = env.split(",");
    assert.deepEqual([noProxy, noProxyUpper], ["unset", "unset"]);
    assert.equal(existsSync(join(tmp, "ok")), true);
    assert.equal(tmp.startsWith(home), true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// --- end-to-end confinement (needs a usable sandbox-runtime + claude) -------

/**
 * Whether sandbox-runtime can confine here: installed, and its OS backend
 * works (Seatbelt on macOS; bubblewrap with user namespaces on Linux, which
 * is what `sandboxAvailable` probes).
 */
function srtUsableHere(): boolean {
  if (locateSrt().kind !== "found") return false;
  return process.platform === "darwin"
    ? srtAvailability().kind === "usable"
    : sandboxAvailable();
}

const confinedRunnable = srtUsableHere() && claudeAvailable();

/**
 * A stand-in for vigiles's egress proxy: an in-process HTTP proxy on the host
 * that records every attempt and forwards only the hosts it was started with
 * (plain requests and CONNECT tunnels). Async runs only: it answers from this
 * process's event loop.
 */
async function forwardingProxy(): Promise<{
  readonly confiner: Confiner;
  readonly attempts: () => readonly ConfinedEgress[];
  readonly close: () => void;
}> {
  const state: { allow: readonly string[] } = { allow: [] };
  const seen: ConfinedEgress[] = [];
  const server = proxyServer((host, port) => {
    const allowed = state.allow.includes(`${host}:${String(port)}`);
    seen.push({ host, port, ts: Date.now(), allowed });
    return allowed;
  });
  const port = await new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(typeof addr === "object" && addr ? addr.port : 0);
    });
  });
  const where = locateSrt();
  const confiner = srtConfiner({
    ...hostSrtDeps(),
    cli: where.kind === "found" ? where.cli : "",
    harnessSecrets: [],
    startProxy: ({ allow }) => {
      state.allow = allow;
      return { port, attempts: () => seen, stop: () => undefined };
    },
  });
  return { confiner, attempts: () => seen, close: () => server.close() };
}

/** The proxy server: forwards a request or tunnel when `record` allows its host. */
function proxyServer(
  record: (host: string, port: number) => boolean,
): ReturnType<typeof createServer> {
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/");
    if (!record(u.hostname, Number(u.port || 80))) {
      res.writeHead(403).end();
      return;
    }
    const up = httpRequest(
      {
        host: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method: req.method,
        headers: req.headers,
      },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      },
    );
    up.on("error", () => res.writeHead(502).end());
    req.pipe(up);
  });
  server.on("connect", (req, sock, head) => {
    const u = new URL(`http://${req.url ?? ""}`);
    if (!record(u.hostname, Number(u.port))) {
      sock.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const up = connect(Number(u.port), u.hostname, () => {
      sock.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      up.write(head);
      up.pipe(sock);
      sock.pipe(up);
    });
    up.on("error", () => sock.destroy());
  });
  return server;
}

// The security property, proven through the real stack: a confined run's Bash
// can reach the host's mock (so turns are served and requests captured) but
// CANNOT reach the external network. A run that never reaches the mock throws
// inside runHarnessTestWith, so it fails here rather than skipping.
test.skipIf(!confinedRunnable)(
  "a confined run blocks network egress while the mock stays reachable",
  async () => {
    const probe =
      "node -e \"fetch('https://example.com',{signal:AbortSignal.timeout(4000)})" +
      ".then(r=>require('fs').writeFileSync('NET','open:'+r.status))" +
      ".catch(()=>require('fs').writeFileSync('NET','blocked'))\"";
    const proxy = await forwardingProxy();
    try {
      const r = await runHarnessTestWith(
        {
          sandbox: "strict", // force the confined path on a trusted inline spec
          allowedTools: ["Bash", "Write"],
          model: scriptModel([
            { tool: "Bash", input: { command: probe } },
            { text: "done" },
          ]),
          timeoutMs: 120000,
        },
        {},
        { home: "inherit", confiner: () => proxy.confiner },
      );
      try {
        assert.ok(r.turns >= 1, "expected the host's mock to serve a turn");
        // the real payoff: external egress was blocked
        assert.equal(r.file("NET"), "blocked");
        // Guards: nothing but the mock got through the proxy.
        const passed = proxy.attempts().filter((a) => a.allowed === true);
        assert.ok(passed.length >= 1);
        assert.ok(passed.every((a) => a.host === "127.0.0.1"));
      } finally {
        r.cleanup();
      }
    } finally {
      proxy.close();
    }
  },
  130000,
);

// trace.modelRequests proves injected context actually REACHES the model — a
// SessionStart hook (emitting Claude Code's nested form) under confinement, and
// we find its additionalContext in the model's request. "fired" AND "landed".
test.skipIf(!confinedRunnable)(
  "a SessionStart hook's injected context reaches the model (trace.modelRequests)",
  async () => {
    const marker = "VIGILES_CTX_MARKER_42";
    const hookCmd = `node -e "console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'SessionStart',additionalContext:'${marker}'}}))"`;
    const proxy = await forwardingProxy();
    try {
      const r = await runHarnessTestWith(
        {
          settings: {
            hooks: {
              SessionStart: [
                {
                  matcher: "startup",
                  hooks: [{ type: "command", command: hookCmd }],
                },
              ],
            },
          },
          sandbox: "strict", // force confinement even though this is trusted
          transcript: true,
          model: scriptModel([{ text: "ok" }]),
          timeoutMs: 120000,
        },
        {},
        { home: "inherit", confiner: () => proxy.confiner },
      );
      try {
        assertChecks(r, [
          check.hook("SessionStart"),
          check.received(marker), // the injected context landed in the model's request
        ]);
      } finally {
        r.cleanup();
      }
    } finally {
      proxy.close();
    }
  },
  130000,
);

// Dogfood — the execute-and-verify payoff on a REAL pinned third-party plugin:
// obra/superpowers' SessionStart hook is UNTRUSTED, so it runs CONFINED (no
// sandbox:false). We assert the real hook FIRED inside the sandbox and produced
// its genuine output. (It emits a *top-level* additionalContext, which Claude
// Code — reading the *nested* form — does NOT inject; so trace.modelRequests
// shows the context did NOT reach the model. That "fired ≠ landed" gap is exactly
// what modelRequests exists to surface, proven against real third-party code.)
test.skipIf(!confinedRunnable)(
  "dogfood: superpowers' SessionStart runs confined and its real output is captured",
  async () => {
    const superpowers = join(
      import.meta.dirname,
      "../test/dogfood/superpowers@6fd4507",
    );
    const proxy = await forwardingProxy();
    try {
      const r = await runHarnessTestWith(
        {
          plugin: superpowers, // external → untrusted → confined (no sandbox:false)
          transcript: true,
          model: scriptModel([{ text: "ok" }]),
          timeoutMs: 120000,
        },
        {},
        { home: "inherit", confiner: () => proxy.confiner },
      );
      try {
        assertChecks(r, [check.hook("SessionStart")]); // the real third-party hook ran, confined
        const ctx =
          r.hooks.find((h) => h.event === "SessionStart")?.output ?? "";
        assert.ok(
          ctx.includes("You have superpowers"),
          "expected superpowers' SessionStart to produce its real injected-context output",
        );
      } finally {
        r.cleanup();
      }
    } finally {
      proxy.close();
    }
  },
  130000,
);
