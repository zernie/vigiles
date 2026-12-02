// Throwaway spike for vigiles#802, not for merge
import { describe, it, expect } from "vitest";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);

const PROXY = (allow: boolean) => `
const http = require("node:http");
const net = require("node:net");
const fs = require("node:fs");
const log = process.argv[2];
const allow = ${allow};
const srv = http.createServer((req, res) => {
  fs.appendFileSync(log, "HTTP " + req.url + "\\n");
  res.writeHead(403); res.end("denied");
});
srv.on("connect", (req, sock, head) => {
  fs.appendFileSync(log, "CONNECT " + req.url + "\\n");
  if (allow && req.url === "api.github.com:443") {
    const [h, p] = req.url.split(":");
    const up = net.connect(Number(p), h, () => {
      sock.write("HTTP/1.1 200 Connection Established\\r\\n\\r\\n");
      up.write(head); up.pipe(sock); sock.pipe(up);
    });
    up.on("error", () => sock.destroy());
    sock.on("error", () => up.destroy());
  } else {
    sock.end("HTTP/1.1 403 Forbidden\\r\\n\\r\\n");
  }
});
srv.listen(0, "127.0.0.1", () => {
  fs.writeFileSync(log + ".port", String(srv.address().port));
});
`;

const RAW = `const s=require("net").connect(443,"1.1.1.1");s.setTimeout(8000);s.on("connect",()=>{console.log("raw CONNECTED");s.destroy()});s.on("error",e=>console.log("raw "+e.code));s.on("timeout",()=>{console.log("raw TIMEOUT");s.destroy()})`;

async function runCase(allow: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "srt-spike-"));
  const log = join(dir, "proxy.log");
  const script = join(dir, "proxy.cjs");
  writeFileSync(script, PROXY(allow));
  writeFileSync(log, "");
  const child: ChildProcess = spawn(process.execPath, [script, log], { stdio: "ignore" });
  try {
    for (let i = 0; i < 100 && !existsSync(log + ".port"); i++) await new Promise((r) => setTimeout(r, 100));
    const port = Number(readFileSync(log + ".port", "utf8"));
    const work = join(dir, "work");
    mkdirSync(work, { recursive: true });
    const settings = join(dir, "settings.json");
    writeFileSync(
      settings,
      JSON.stringify({
        network: { allowedDomains: [], deniedDomains: [], httpProxyPort: port },
        filesystem: { denyRead: [], allowWrite: [work], denyWrite: [] },
      }),
    );
    const cli = join(dirname(require.resolve("@anthropic-ai/sandbox-runtime/package.json")), "dist", "cli.js");
    const cmds = [
      `curl -s -o /dev/null -w "%{http_code}\\n" http://example.com/x`,
      `curl -s -o /dev/null -w "%{http_code}\\n" https://api.github.com/`,
      `node -e '${RAW}'`,
    ].join("; ");
    const r = spawnSync(process.execPath, [cli, "--settings", settings, "--", "sh", "-c", cmds], {
      env: { PATH: process.env.PATH ?? "", HOME: dir },
      encoding: "utf8",
      timeout: 90000,
    });
    const proxyLog = readFileSync(log, "utf8");
    console.log(`--- case allow=${allow} status=${r.status}\nSTDOUT:\n${r.stdout}\nSTDERR:\n${r.stderr}\nPROXY LOG:\n${proxyLog}`);
    return { stdout: r.stdout ?? "", proxyLog };
  } finally {
    child.kill();
  }
}

describe("srt external proxy egress", () => {
  it("deny case: proxy sees requests, raw TCP blocked", async () => {
    const { stdout, proxyLog } = await runCase(false);
    expect(proxyLog).toContain("HTTP http://example.com/x");
    expect(proxyLog).toContain("CONNECT api.github.com:443");
    expect(stdout).not.toContain("raw CONNECTED");
  }, 120000);

  it("allow case: forwarded CONNECT reaches GitHub", async () => {
    const { stdout, proxyLog } = await runCase(true);
    expect(proxyLog).toContain("CONNECT api.github.com:443");
    const codes = stdout.split("\n").map((l) => l.trim());
    // second curl line is the GitHub one (index 1)
    expect(codes[1]).toMatch(/^[234]\d\d$/);
  }, 120000);
});
