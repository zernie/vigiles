/**
 * Tests for the safe-by-default confinement layer (src/sandbox.ts). The policy
 * (`decideSandbox`), trust test (`specTrusted`), the
 * confined agent command and the request-log parser are pure — exercised here
 * with no sandbox. The end-to-end confinement tests (a confined run reaches the
 * host's mock and nothing else) run the real `claude` under sandbox-runtime and
 * skip where either is unusable, the same pattern as the claude-backed suite.
 */
import { registeredHarnessSecrets } from "./adapter-registry.js";
import { test } from "vitest";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";

import {
  confinedAgentCommand,
  decideSandbox,
  specTrusted,
  parseEgressLog,
} from "./sandbox.js";
import type { ConfinedEgress, Confiner } from "./core/confine.js";
import { hostSrtDeps, srtConfiner } from "./host/srt-confiner.io.js";
import { hostSandbox } from "./host/sandbox-availability.io.js";
import { SRT_PACKAGE, locateSrt } from "./host/srt.io.js";
import { runHarnessTestOn, scriptModel, firedHooks } from "./harness-test.js";
import type { TestableAdapter } from "./core/harness-test-spec.js";
// eslint-disable-next-line local/harness-scope -- TODO(#1014) confined runs are refused for every runtime but the default one (src/harness-test.ts, the runtimeName check)
import { defaultHarnessTestAdapter } from "./adapter-registry.js";
import {
  testWithBinary,
  type BinaryTest,
} from "./testing/binaries.test-support.js";
import { worldHost } from "./host/world-host.io.js";
import { check, assertChecks } from "./check.js";

/**
 * A harness run on the real machine, except that the sandbox it offers is
 * `confiner`: the seam the confined-run tests drive.
 */
function runWithConfiner(
  spec: Record<string, unknown>,
  confiner: () => Confiner,
  adapter: TestableAdapter = defaultHarnessTestAdapter,
): ReturnType<typeof runHarnessTestOn> {
  return runHarnessTestOn({ ...worldHost, confiner }, adapter, {
    project: { files: {} },
    ...spec,
  });
}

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
  // Guards: the refusal names the package the host layer actually needs.
  assert.ok(refused.action === "throw" && refused.reason.includes(SRT_PACKAGE));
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

test("confinedAgentCommand: one quoted word per arg", () => {
  const out = execFileSync(
    "sh",
    [
      "-c",
      confinedAgentCommand("printf", ["%s|", "a b", "it's", "$HOME", "`id`"]),
    ],
    { encoding: "utf-8" },
  );
  // Guards: a prompt with quotes, spaces or `$` stays one argument, unexpanded.
  assert.equal(out, "a b|it's|$HOME|`id`|");
});

// --- end-to-end confinement (needs a usable sandbox-runtime + claude) -------

/** Whether sandbox-runtime can confine here: installed, and its OS backend works. */
function srtUsableHere(): boolean {
  return hostSandbox().kind === "usable";
}

// Guards: vigiles#984 — with a usable sandbox, a missing or broken claude
// fails these tests where CI requires claude instead of skipping them. A
// sandbox that cannot confine is VIGILES_EXPECT_SANDBOX's to catch
// (src/host/srt.io.test.ts).
const confinedTest: BinaryTest = srtUsableHere()
  ? testWithBinary(defaultHarnessTestAdapter.runtime.agentBinary)
  : test.skip;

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
    harnessSecrets: registeredHarnessSecrets(),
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
    req.on("error", () => up.destroy());
    req.pipe(up);
  });
  server.on("connect", (req, sock, head) => {
    // A client that hangs up mid-tunnel resets the socket; that is not a test error.
    sock.on("error", () => sock.destroy());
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
confinedTest(
  "a confined run blocks network egress while the mock stays reachable",
  async () => {
    const probe =
      "node -e \"fetch('https://example.com',{signal:AbortSignal.timeout(4000)})" +
      ".then(r=>require('fs').writeFileSync('NET','open:'+r.status))" +
      ".catch(()=>require('fs').writeFileSync('NET','blocked'))\"";
    const proxy = await forwardingProxy();
    try {
      const r = await runWithConfiner(
        {
          sandbox: "strict", // force the confined path on a trusted inline spec
          allowedTools: ["Bash", "Write"],
          model: scriptModel([
            { tool: "Bash", input: { command: probe } },
            { text: "done" },
          ]),
          timeoutMs: 120000,
        },
        () => proxy.confiner,
      );
      try {
        assert.ok(r.turns >= 1, "expected the host's mock to serve a turn");
        // the real payoff: external egress was blocked
        const bash = r.toolCalls.find((c) => c.name === "Bash");
        assert.equal(
          r.file("NET"),
          "blocked",
          `Bash result: ${String(bash?.resultText)}; exit ${String(r.exitCode)}; ` +
            `proxy saw: ${JSON.stringify(proxy.attempts())}; stderr: ${r.stderr.slice(-1500)}`,
        );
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
confinedTest(
  "a SessionStart hook's injected context reaches the model (trace.modelRequests)",
  async () => {
    const marker = "VIGILES_CTX_MARKER_42";
    const hookCmd = `node -e "console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'SessionStart',additionalContext:'${marker}'}}))"`;
    const proxy = await forwardingProxy();
    try {
      const r = await runWithConfiner(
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
          model: scriptModel([{ text: "ok" }]),
          timeoutMs: 120000,
        },
        () => proxy.confiner,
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
confinedTest(
  "dogfood: superpowers' SessionStart runs confined and its real output is captured",
  async () => {
    const superpowers = join(
      import.meta.dirname,
      "../test/dogfood/superpowers@6fd4507",
    );
    const proxy = await forwardingProxy();
    try {
      const r = await runWithConfiner(
        {
          extensions: [{ kind: "plugin", dir: superpowers }], // external → untrusted → confined (no sandbox:false)
          model: scriptModel([{ text: "ok" }]),
          timeoutMs: 120000,
        },
        () => proxy.confiner,
      );
      try {
        assertChecks(r, [check.hook("SessionStart")]); // the real third-party hook ran, confined
        const ctx =
          firedHooks(r.hooks).find((h) => h.event === "SessionStart")?.output ??
          "";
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
