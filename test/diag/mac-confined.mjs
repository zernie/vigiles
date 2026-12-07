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

const cases = [
  ["curl", `curl -sS -m 10 -o /dev/null -w 'code=%{http_code}' ${url}/curl; echo; env | grep -i -E '^(https?_proxy|no_proxy|all_proxy)=' | sort`],
  ["node-fetch", `node -e 'fetch("${url}/node").then(r=>console.log("status",r.status),e=>{console.error("ERR",String(e.cause??e));process.exit(3)})'`],
  ["claude-version", "claude --version"],
  ["claude-p", `claude --debug -p hi --max-turns 1`],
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
    timeoutMs: 45_000,
  });
  console.log(`\n===== ${name} (${Date.now() - t0} ms)`);
  console.log("launched", res.launched, "status", res.status, "signal", res.signal, "timedOut", res.timedOut);
  console.log("egress:", JSON.stringify(res.egress ?? []).slice(0, 1500));
  console.log("mock hits:", JSON.stringify(hits.slice(before)).slice(0, 1500));
  console.log("--- stdout\n" + String(res.stdout ?? "").slice(-1500));
  console.log("--- stderr\n" + String(res.stderr ?? "").slice(-6000));
}
server.close();
