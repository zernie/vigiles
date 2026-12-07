// Throwaway: run each confined harness claude with a debug log in its throwaway HOME, then print it.
import { readFileSync, writeFileSync } from "node:fs";
const f = "dist/harness-test.js";
const s = readFileSync(f, "utf8");
const from = "const res = await confiner.run(confinedRequest(run, mock.url));";
if (!s.includes(from)) throw new Error("patch anchor not found");
writeFileSync(f, s.replace(from, `const __req0 = confinedRequest(run, mock.url);
        const __req = { ...__req0, command: "{ env | grep -i proxy; echo CURLPROXY; curl -sS -m 5 -o /dev/null -w '%{http_code}\\n' \\"$ANTHROPIC_BASE_URL/v1/models\\"; echo CURLNOPROXY; curl -sS -m 5 --noproxy '*' -o /dev/null -w '%{http_code}\\n' http://127.0.0.1:" + new URL(mock.url).port + "/v1/models; echo NODEFETCH; node -e \\"fetch(process.env.ANTHROPIC_BASE_URL+'/v1/models').then(r=>console.log(r.status),e=>console.log(String(e.cause??e)))\\"; } > \\"$HOME/probe.txt\\" 2>&1; " + __req0.command.replace("exec 'claude'", "exec 'claude' --debug-file \\"$HOME/dbg.log\\"") };
        const res = await confiner.run(__req);
        console.error("DIAG req", JSON.stringify({ base: __req.env.ANTHROPIC_BASE_URL, network: __req.network }));
        console.error("DIAG res", res.status, "egress", JSON.stringify(res.egress ?? []), "mock", mock.requests.length);
        try { console.error("DIAG probe\\n" + (await import("node:fs")).readFileSync(__req.home + "/probe.txt", "utf8")); } catch (e) { console.error("DIAG no probe", String(e)); }
        try {
          const __d = (await import("node:fs")).readFileSync(__req.home + "/dbg.log", "utf8").split("\\n");
          console.error("DIAG debug (filtered)\\n" + __d.filter((l) => /proxy|fetch|error|ECONN|connect|api|tls|cert|dns|getaddrinfo|retry|socket|refused|EPERM|timeout/i.test(l)).slice(0, 80).join("\\n"));
        } catch (e) { console.error("DIAG no debug log", String(e)); }`));

// Round 11: the egress proxy listens dual-stack, so ::1 and ::ffff:127.0.0.1 reach it too.
const pf = "dist/host/egress-proxy-server.io.js";
const ps = readFileSync(pf, "utf8");
const listenFrom = 'server.listen(0, "127.0.0.1",';
if (!ps.includes(listenFrom)) throw new Error("listen anchor not found");
writeFileSync(pf, ps.replace(listenFrom, 'server.listen({ port: 0, host: "::", ipv6Only: false },'));
