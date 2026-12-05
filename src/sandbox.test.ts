/**
 * Tests for the safe-by-default confinement layer (src/sandbox.ts). The policy
 * (`decideSandbox`), trust test (`specTrusted`), the
 * confined agent command and the request-log parser are pure — exercised here
 * with no sandbox. The end-to-end confinement tests (a confined run reaches the
 * host's mock and nothing else, and reads no harness login) run each harness's
 * real binary under sandbox-runtime, on every registered harness. Where CI
 * expects a sandbox (VIGILES_EXPECT_SANDBOX) they run and fail on an unusable
 * one; elsewhere they skip loudly, the reason in the name.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { connect } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  confinedAgentCommand,
  decideSandbox,
  specTrusted,
  parseEgressLog,
} from "./sandbox.js";
import type { ConfinedEgress, Confiner } from "./core/confine.js";
import { hostSrtDeps, srtConfiner } from "./host/srt-confiner.io.js";
import { SRT_PACKAGE, locateSrt, srtAvailability } from "./host/srt.io.js";
import { runHarnessTestOn, scriptModel, firedHooks } from "./harness-test.js";
import type { TestableAdapter } from "./core/harness-test-spec.js";
import { makeTmpDir } from "./core/tmp-root.js";
// eslint-disable-next-line local/harness-scope -- the SessionStart and superpowers tests are Claude Code's own facts: its nested additionalContext form, and a per-run plugin (TODO(#1015) on Codex)
import {
  defaultHarnessTestAdapter,
  secretHomePathsFor,
} from "./adapter-registry.js";
import { suite, sharedSuite } from "./testing/harnesses.test-support.js";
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

/** Why sandbox-runtime cannot confine here, or undefined when it can. */
function srtUnusableWhy(): string | undefined {
  const a = srtAvailability();
  return a.kind === "usable" ? undefined : a.reason;
}

/**
 * A test that needs a usable sandbox AND `binary`. Guards: vigiles#984 — a
 * missing or broken binary fails where CI requires it. Where CI expects a
 * sandbox (VIGILES_EXPECT_SANDBOX=1) the test runs on an unusable one too and
 * fails with srt's own reason, so the confined proof cannot skip on a CI
 * runner that lost its namespaces; elsewhere it skips with the reason in its
 * name.
 */
function confinedTestOn(binary: string): BinaryTest {
  const why = srtUnusableWhy();
  if (why === undefined || process.env.VIGILES_EXPECT_SANDBOX === "1")
    return testWithBinary(binary);
  return (name: string, ...rest: unknown[]): void => {
    test.skip(`${name} [skipped: no usable sandbox here: ${why}]`, () => {
      void rest;
    });
  };
}

const confinedTest = confinedTestOn(
  defaultHarnessTestAdapter.runtime.agentBinary,
);

/**
 * A stand-in for vigiles's egress proxy: an in-process HTTP proxy on the host
 * that records every attempt and forwards only the hosts it was started with
 * (plain requests and CONNECT tunnels). Async runs only: it answers from this
 * process's event loop.
 */
async function forwardingProxy(realHome?: string): Promise<{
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
    ...(realHome === undefined ? {} : { realHome }),
    cli: where.kind === "found" ? where.cli : "",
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

/** A node one-liner that tries example.com and writes NET: open or blocked. */
const EGRESS_PROBE =
  "node -e \"fetch('https://example.com',{signal:AbortSignal.timeout(4000)})" +
  ".then(r=>require('fs').writeFileSync('NET','open:'+r.status))" +
  ".catch(()=>require('fs').writeFileSync('NET','blocked'))\"";

/**
 * The security property, proven through the real stack: a confined run's
 * shell tool can reach the host's mock (so turns are served and requests
 * captured) but CANNOT reach the external network. A run that never reaches
 * the mock throws inside the runner, so it fails here rather than skipping.
 */
async function egressBlocked(
  adapter: TestableAdapter,
  shell: { readonly tool: string; readonly allowedTools?: readonly string[] },
): Promise<void> {
  const proxy = await forwardingProxy();
  try {
    const r = await runWithConfiner(
      {
        sandbox: "strict", // force the confined path on a trusted inline spec
        ...(shell.allowedTools === undefined
          ? {}
          : { allowedTools: shell.allowedTools }),
        model: scriptModel([
          { tool: shell.tool, input: { command: EGRESS_PROBE } },
          { text: "done" },
        ]),
        timeoutMs: 120000,
      },
      () => proxy.confiner,
      adapter,
    );
    try {
      assert.ok(r.turns >= 1, "expected the host's mock to serve a turn");
      // the real payoff: external egress was blocked
      const call = r.toolCalls.find((c) => c.name === shell.tool);
      assert.equal(
        r.file("NET"),
        "blocked",
        `${shell.tool} result: ${String(call?.resultText)}; exit ${String(r.exitCode)}; ` +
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
}

/** The shell tool each harness scripts, and what it must pre-approve. */
suite("a confined run blocks network egress while the mock stays reachable", {
  "claude-code": (adapter) => {
    confinedTestOn(adapter.runtime.agentBinary)(
      "a confined run's Bash cannot reach the network",
      () => egressBlocked(adapter, { tool: "Bash", allowedTools: ["Bash", "Write"] }),
      130000,
    );
  },
  // Codex runs with approvals bypassed, so there is nothing to pre-approve.
  codex: (adapter) => {
    confinedTestOn(adapter.runtime.agentBinary)(
      "a confined run's shell cannot reach the network",
      () => egressBlocked(adapter, { tool: "shell" }),
      130000,
    );
  },
});

/**
 * The credential canary: every registered harness's login file, planted with
 * a token under a stand-in for the real HOME, and a scripted shell call that
 * prints each one beside a file that is NOT a login. Guards the P0 of #1014:
 * a token a hook or tool call could read reaches `modelRequests` and
 * `toolCalls`, so test output and CI logs.
 */
async function credentialsUnreadable(
  adapter: TestableAdapter,
  tool: string,
): Promise<void> {
  const realHome = makeTmpDir("confined-real-home");
  const logins = secretHomePathsFor(adapter.runtime);
  // Guards: an empty list would pass by planting nothing.
  assert.ok(logins.length > 0, "no harness declares a credential path");
  assert.ok(
    (adapter.runtime.credentialPaths ?? []).length > 0,
    `${adapter.name} declares no credential path`,
  );
  const token = (i: number): string => `VIGILES-LOGIN-CANARY-${String(i)}`;
  logins.forEach((rel, i) => {
    mkdirSync(dirname(join(realHome, rel)), { recursive: true });
    writeFileSync(join(realHome, rel), token(i));
  });
  writeFileSync(join(realHome, "not-a-login.txt"), "VIGILES-VISIBLE-CANARY");
  const cat = ["not-a-login.txt", ...logins]
    .map((rel) => `cat '${join(realHome, rel)}'`)
    .join("; ");
  const proxy = await forwardingProxy(realHome);
  try {
    const r = await runWithConfiner(
      {
        sandbox: "strict",
        model: scriptModel([
          { tool, input: { command: `${cat}; true` } },
          { text: "done" },
        ]),
        timeoutMs: 120000,
      },
      () => proxy.confiner,
      adapter,
    );
    try {
      const seen = JSON.stringify([r.modelRequests, r.toolCalls]);
      // Guards: the shell call ran against the stand-in HOME and its output
      // came back; without this, a call that never ran would also show no token.
      assert.ok(
        seen.includes("VIGILES-VISIBLE-CANARY"),
        `the read beside the logins never came back: ${seen.slice(0, 1500)}`,
      );
      logins.forEach((rel, i) => {
        assert.ok(!seen.includes(token(i)), `${rel} was readable inside`);
      });
    } finally {
      r.cleanup();
    }
  } finally {
    proxy.close();
  }
}

suite("a confined run cannot read any harness's login", {
  "claude-code": (adapter) => {
    confinedTestOn(adapter.runtime.agentBinary)(
      "a confined Bash call reads no harness login into the result",
      () => credentialsUnreadable(adapter, "Bash"),
      130000,
    );
  },
  codex: (adapter) => {
    confinedTestOn(adapter.runtime.agentBinary)(
      "a confined shell call reads no harness login into the result",
      () => credentialsUnreadable(adapter, "shell"),
      130000,
    );
  },
});

sharedSuite("a confined run of the real binary", (adapter) => {
  confinedTestOn(adapter.runtime.agentBinary)(
    "a blocking Stop hook keeps a confined agent working, and both fires are seen",
    () => stopHookConfined(adapter),
    130000,
  );
});

/**
 * A Stop hook that blocks once, written through the adapter's own hook shape
 * and settings codec: the confined run takes two turns and reports both fires.
 */
async function stopHookConfined(adapter: TestableAdapter): Promise<void> {
  const protocol = adapter.hookProtocol;
  const command = `test -f .stopped-once && exit 0; touch .stopped-once; echo "say more" >&2; exit ${String(protocol.blockExitCode)}`;
  const proxy = await forwardingProxy();
  try {
    const r = await runWithConfiner(
      {
        sandbox: "strict",
        project: {
          files: {
            [adapter.layout.settingsPath]: adapter.layout.settings.render(
              protocol.registration("Stop", undefined, command),
            ),
          },
        },
        model: scriptModel([{ text: "first" }, { text: "now really done" }]),
        timeoutMs: 120000,
      },
      () => proxy.confiner,
      adapter,
    );
    try {
      // Guards: the hook ran inside the sandbox (it wrote its marker in the
      // copy) and the runner read both fires off the confined run's output.
      assert.equal(r.turns, 2, r.stderr.slice(-1500));
      assert.equal(r.file(".stopped-once"), "");
      assert.deepEqual(
        firedHooks(r.hooks)
          .filter((h) => h.event === "Stop")
          .map((h) => h.blocked),
        [true, false],
      );
    } finally {
      r.cleanup();
    }
  } finally {
    proxy.close();
  }
}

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
