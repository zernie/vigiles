// Throwaway diagnostic for vigiles#1071 (never merged): why does a confined claude run on macOS
// never reach the mock model? Runs four commands through the real confiner and prints what each saw.
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { realConfiner } from "../../dist/host/real-confiner.io.js";

const hits = [];
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    hits.push(`${req.method} ${req.url} host=${req.headers.host} ${body.slice(0, 80)}`);
    res.writeHead(500, { "content-type": "application/json" });
    res.end('{"type":"error","error":{"type":"api_error","message":"diag"}}');
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const url = `http://127.0.0.1:${port}`;
const confiner = realConfiner();
console.log("confiner:", confiner.kind, confiner.name ?? "", "mock:", url);

const FIX = 'for v in HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy; do eval "x=\\${$v:-}"; [ -n "$x" ] && export "$v=$(printf %s "$x" | sed "s#//localhost:#//127.0.0.1:#")"; done; ';
const STREAM = `claude -p hi --model claude-sonnet-4-5 --max-turns 1 --output-format stream-json --verbose 2>&1 | head -c 1500; echo`;
const cases = [
  ["resolve-localhost", `node -e 'require("dns").lookup("localhost",{all:true},(e,a)=>console.log(JSON.stringify(a)))'; env | grep -i -E '^(https?_proxy|all_proxy)=' | sort`],
  ["claude-stream-asis", STREAM],
  ["claude-stream-v4proxy", FIX + "env | grep -i -E '^(https?_proxy)=' | sort; " + STREAM],
];
for (const [name, command] of cases) {
  const home = mkdtempSync(join(tmpdir(), "diag-home-"));
  const cwd = mkdtempSync(join(tmpdir(), "diag-cwd-"));
  const before = hits.length;
  const t0 = Date.now();
  const res = await confiner.run({
    command,
    stdin: "",
    cwd,
    home,
    env: { ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: "sk-diag", DISABLE_TELEMETRY: "1" },
    network: { kind: "allow", hosts: [`127.0.0.1:${port}`] },
    timeoutMs: 15_000,
  });
  console.log(`\n===== ${name} (${Date.now() - t0} ms)`);
  console.log("launched", res.launched, "status", res.status, "signal", res.signal, "timedOut", res.timedOut);
  console.log("egress:", JSON.stringify(res.egress ?? []).slice(0, 1500));
  console.log("mock hits:", JSON.stringify(hits.slice(before)).slice(0, 1500));
  console.log("--- stdout\n" + String(res.stdout ?? "").slice(-1500));
  console.log("--- stderr\n" + String(res.stderr ?? "").slice(-6000));
}
// The same claude run with no sandbox, for comparison.
{
  const { spawn } = await import("node:child_process");
  const home = mkdtempSync(join(tmpdir(), "diag-home-"));
  const before = hits.length;
  const r = await new Promise((resolve) => {
    const c = spawn("claude", ["-p", "hi", "--max-turns", "1", "--output-format", "stream-json", "--verbose"], { env: { PATH: process.env.PATH, HOME: home, ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: "sk-diag" }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    c.stdout.on("data", (d) => (stdout += d)); c.stderr.on("data", (d) => (stderr += d));
    const t = setTimeout(() => c.kill("SIGKILL"), 20_000);
    c.on("close", (status, signal) => { clearTimeout(t); resolve({ status, signal, stdout, stderr }); });
  });
  console.log("\n===== unconfined claude-stream status", r.status, "signal", r.signal);
  console.log("mock hits:", JSON.stringify(hits.slice(before)).slice(0, 800));
  console.log("--- stdout\n" + String(r.stdout).slice(-2500));
  console.log("--- stderr\n" + String(r.stderr).slice(-2500));
}
server.close();
