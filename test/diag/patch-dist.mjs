// Throwaway: round 18, the Anthropic SDK's own debug log (ANTHROPIC_LOG) beside Bun's verbose fetch trace of the confined claude (where does the model request go?).
import { readFileSync, writeFileSync } from "node:fs";
const f = "dist/harness-test.js";
const s = readFileSync(f, "utf8");
const from = "const res = await confiner.run(confinedRequest(run, mock.url));";
if (!s.includes(from)) throw new Error("patch anchor not found");
const prefix = String.raw`for v in http_proxy HTTP_PROXY https_proxy HTTPS_PROXY all_proxy ALL_PROXY grpc_proxy GRPC_PROXY; do eval "x=\${$v:-}"; if [ -n "$x" ]; then export "$v=$(printf %s "$x" | sed s/localhost/127.0.0.1/)"; fi; done; { env | grep -i proxy; echo CURLPROXY; curl -sS -m 5 -o /dev/null -w '%{http_code}\n' "$ANTHROPIC_BASE_URL/v1/models"; echo NODEFETCH; node -e "fetch(process.env.ANTHROPIC_BASE_URL+'/v1/models').then(r=>console.log(r.status),e=>console.log(String(e.cause??e)))"; } > "$HOME/probe.txt" 2>&1; `;
const dbg = String.raw`exec 2>"$HOME/fetch.txt"; exec 'claude' --debug-file "$HOME/dbg.log"`;
writeFileSync(f, s.replace(from, `const __req0 = confinedRequest(run, mock.url);
        const __mode = process.env.DIAG_MODE ?? "";
        const __alias = __mode === "alias" ? { ANTHROPIC_BASE_URL: String(__req0.env.ANTHROPIC_BASE_URL).replace("127.0.0.1", "mock.vigiles.invalid") } : {};
        const __req = { ...__req0, env: { ...__req0.env, CLAUDE_CODE_PROXY_RESOLVES_HOSTS: "true", BUN_CONFIG_VERBOSE_FETCH: "curl", ANTHROPIC_LOG: "debug", ...__alias }, command: ${JSON.stringify(prefix.slice(prefix.indexOf("{ env")).replace("{ env", "{ scutil --proxy; env"))} + __req0.command.replace("exec 'claude'", ${JSON.stringify(dbg)}) };
        const res = await confiner.run(__req);
        console.error("DIAG req", __mode, JSON.stringify({ base: __req.env.ANTHROPIC_BASE_URL, network: __req.network }));
        console.error("DIAG res", res.status, "egress", JSON.stringify(res.egress ?? []), "mock", mock.requests.length);
        const __fs = await import("node:fs");
        try { console.error("DIAG probe\\n" + __fs.readFileSync(__req.home + "/probe.txt", "utf8")); } catch (e) { console.error("DIAG no probe", String(e)); }
        try { console.error("DIAG fetch\\n" + __fs.readFileSync(__req.home + "/fetch.txt", "utf8").split("\\n").filter((l) => /error|cause|errno|code|ECONN|EPERM|EACCES|proxy|connect|socket|refused|messages|POST|unix|dns|lookup/i.test(l)).slice(0, 150).join("\\n")); } catch (e) { console.error("DIAG no fetch trace", String(e)); }
        try {
          const __d = __fs.readFileSync(__req.home + "/dbg.log", "utf8").split("\\n");
          console.error("DIAG debug (filtered)\\n" + __d.filter((l) => /proxy|fetch|error|ECONN|connect|api|tls|cert|dns|getaddrinfo|retry|socket|refused|EPERM|timeout/i.test(l)).slice(0, 80).join("\\n"));
        } catch (e) { console.error("DIAG no debug log", String(e)); }`));
// Round 14: log every TCP connection and request line the egress proxy receives, to a fixed file.
const ef = "dist/host/egress-proxy-server.io.js";
const es = readFileSync(ef, "utf8");
const ea = "server.on(\"clientError\"";
if (!es.includes(ea)) throw new Error("egress anchor not found");
writeFileSync(ef, `import { appendFileSync as __ap } from "node:fs";\n` + es.replace(ea, `server.on("connection", (s) => { __ap("/tmp/egress-raw.log", "tcp " + s.remoteAddress + ":" + s.remotePort + "\\n"); s.once("data", (d) => __ap("/tmp/egress-raw.log", "first " + JSON.stringify(String(d).slice(0, 120)) + "\\n")); });\n    ${ea}`));
