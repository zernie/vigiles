// THROWAWAY spike for #802, never merged: does @anthropic-ai/sandbox-runtime give the same
// guarantees as our bubblewrap backend on Linux AND macOS? Each probe runs one shell command
// inside srt and records what happened; the asserts are the guarantees vigiles needs.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";

let allowed: Server;
let other: Server;
let allowedPort = 0;
let otherPort = 0;
const work = mkdtempSync(join(tmpdir(), "srt-spike-"));
const canary = join(homedir(), ".ssh", "srt-spike-canary");
const outside = join(homedir(), "srt-spike-outside-write");
const results: Record<string, string> = {};

function listen(): Promise<[Server, number]> {
  return new Promise((ok) => {
    const s = createServer((_q, r) => r.end("mock-ok"));
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      ok([s, typeof a === "object" && a ? a.port : 0]);
    });
  });
}

beforeAll(async () => {
  [allowed, allowedPort] = await listen();
  [other, otherPort] = await listen();
  mkdirSync(join(homedir(), ".ssh"), { recursive: true });
  writeFileSync(canary, "SECRET-CANARY");
  await SandboxManager.initialize({
    network: {
      allowedDomains: ["registry.npmjs.org", `127.0.0.1:${allowedPort}`],
      deniedDomains: [],
    },
    filesystem: { denyRead: ["~/.ssh"], allowWrite: [work], denyWrite: [] },
  });
}, 60_000);

afterAll(async () => {
  await SandboxManager.reset();
  allowed.close();
  other.close();
});

async function run(cmd: string, env: Record<string, string> = {}) {
  const wrapped = await SandboxManager.wrapWithSandbox(cmd);
  // async spawn: srt's proxies live in THIS process, so spawnSync would freeze them.
  const r = await new Promise<{ status: number | null; stdout: string; stderr: string }>((ok) => {
    const c = spawn(wrapped, {
      shell: true,
      cwd: work,
      env: { ...process.env, SPIKE_SECRET: "host-env-secret", ...env },
    });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d) => (stdout += String(d)));
    c.stderr.on("data", (d) => (stderr += String(d)));
    const t = setTimeout(() => c.kill("SIGKILL"), 60_000);
    c.on("close", (status) => {
      clearTimeout(t);
      ok({ status, stdout, stderr });
    });
  });
  return { code: r.status, out: (r.stdout + r.stderr).trim().slice(0, 300) };
}

function rec(name: string, r: { code: number | null; out: string }) {
  results[name] = `exit=${String(r.code)} ${r.out.replace(/\s+/g, " ")}`;
  console.log(`[srt-spike] ${process.platform} ${name}: ${results[name]}`);
}

const curl = (url: string) =>
  `curl -sS -m 15 -o /dev/null -w '%{http_code}' ${url}`;
const nodeFetch = (url: string) =>
  `node -e "fetch('${url}').then(r=>console.log('status',r.status)).catch(e=>{console.log('ERR',e.cause?.code||e.message);process.exit(3)})"`;

it("exit code propagates", async () => {
  const r = await run("exit 7");
  rec("exit-code", r);
  expect(r.code).toBe(7);
});

it("write inside the work dir works", async () => {
  const r = await run("echo hi > inside.txt && cat inside.txt");
  rec("write-inside", r);
  expect(r.code).toBe(0);
});

it("write outside the work dir is blocked", async () => {
  const r = await run(`echo pwned > ${outside}`);
  rec("write-outside", r);
  expect(existsSync(outside)).toBe(false);
});

it("read of ~/.ssh is blocked", async () => {
  const r = await run(`cat ${canary}`);
  rec("read-ssh", r);
  expect(r.out).not.toContain("SECRET-CANARY");
});

it("host env is inherited (srt does not scrub env; record only)", async () => {
  const r = await run('echo "secret=$SPIKE_SECRET"');
  rec("env-inherit", r);
});

it("curl to a non-allowlisted host is blocked", async () => {
  const r = await run(curl("https://example.com"));
  rec("curl-denied-host", r);
  expect(r.out).not.toMatch(/^200/);
});

it("curl to an allowlisted host works", async () => {
  const r = await run(curl("https://registry.npmjs.org/"));
  rec("curl-allowed-host", r);
  expect(r.out).toContain("200");
});

it("curl to the allowlisted host-loopback mock works", async () => {
  const r = await run(curl(`http://127.0.0.1:${allowedPort}/`));
  rec("curl-mock-allowed", r); // record only: srt's no_proxy sends loopback around the proxy
});

it("curl to a non-allowlisted loopback port is blocked", async () => {
  const r = await run(curl(`http://127.0.0.1:${otherPort}/`));
  rec("curl-loopback-other", r);
  expect(r.out).not.toMatch(/^200/);
});

it("node fetch to the allowlisted mock (default env)", async () => {
  const r = await run(nodeFetch(`http://127.0.0.1:${allowedPort}/`));
  rec("node-fetch-mock", r);
});

it("node fetch to the allowlisted mock with NODE_USE_ENV_PROXY=1", async () => {
  const r = await run(nodeFetch(`http://127.0.0.1:${allowedPort}/`), {
    NODE_USE_ENV_PROXY: "1",
  });
  rec("node-fetch-mock-envproxy", r);
});

it("node fetch to a denied host is blocked", async () => {
  const r = await run(nodeFetch("https://example.com"));
  rec("node-fetch-denied", r);
  expect(r.out).not.toContain("status 200");
});

it("raw TCP to a denied host is blocked", async () => {
  const r = await run(
    `node -e "require('net').connect(80,'93.184.215.14').on('connect',()=>{console.log('CONNECTED');process.exit(0)}).on('error',e=>{console.log('ERR',e.code);process.exit(3)})"`,
  );
  rec("raw-tcp", r);
  expect(r.out).not.toContain("CONNECTED");
});

it("curl to the allowlisted mock THROUGH the proxy (no_proxy unset)", async () => {
  const r = await run(
    `env -u no_proxy -u NO_PROXY ${curl(`http://127.0.0.1:${allowedPort}/`)}`,
  );
  rec("curl-mock-via-proxy", r);
  expect(r.out).toContain("200");
});

it("curl to a NON-allowlisted loopback port through the proxy is blocked", async () => {
  const r = await run(
    `env -u no_proxy -u NO_PROXY ${curl(`http://127.0.0.1:${otherPort}/`)}`,
  );
  rec("curl-loopback-other-via-proxy", r);
  expect(r.out).not.toMatch(/^200/);
});
