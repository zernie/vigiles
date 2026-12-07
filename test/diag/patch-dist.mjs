// Throwaway: round 19, proxy-as-model. The egress proxy serves the mock's answers on its OWN port
// (the one address the sandbox lets a client reach), and ANTHROPIC_BASE_URL points at that port as
// the sandbox sees it: localhost:<port> under Seatbelt, localhost:3128 (srt's socat relay) under bwrap.
// DIAG_MODE: pam-localhost | pam-127 (proxy-as-model) | real (no base URL, api.anthropic.com allowed)
// | pam-tls (round 20: https://mock.vigiles.invalid; the proxy answers its CONNECT itself with TLS, CA via NODE_EXTRA_CA_CERTS)
// | pam-tls-anthropic (round 21: no base URL; the proxy answers CONNECT api.anthropic.com:443 itself, same CA).
import { readFileSync, writeFileSync } from "node:fs";

function patch(file, from, to) {
  const s = readFileSync(file, "utf8");
  if (!s.includes(from)) throw new Error(`patch anchor not found in ${file}: ${from}`);
  writeFileSync(file, s.replace(from, to));
}

// 1. The harness: hand the proxy the mock's URL, point the agent at the proxy (or at the real API).
const probe = String.raw`{ env | grep -i -E 'proxy|anthropic_base'; echo CURL-BASE; CAF=$NODE_EXTRA_CA_CERTS; test -n "$CAF" || CAF=/dev/null; curl -sS -m 5 -o /dev/null -w '%{http_code}\n' --cacert "$CAF" "$ANTHROPIC_BASE_URL/v1/models"; } > "$HOME/probe.txt" 2>&1; `;
const dbg = String.raw`exec 2>"$HOME/fetch.txt"; exec 'claude' --debug-file "$HOME/dbg.log"`;
patch(
  "dist/harness-test.js",
  "const res = await confiner.run(confinedRequest(run, mock.url));",
  `const __req0 = confinedRequest(run, mock.url);
        const __mode = process.env.DIAG_MODE ?? "";
        process.env.DIAG_MOCK_URL = mock.url;
        const __env = { ...__req0.env, BUN_CONFIG_VERBOSE_FETCH: "curl", ANTHROPIC_LOG: "debug" };
        if (__mode === "pam-localhost") __env.ANTHROPIC_BASE_URL = "http://localhost:__PROXY_SELF__";
        if (__mode === "pam-127") __env.ANTHROPIC_BASE_URL = "http://127.0.0.1:__PROXY_SELF__";
        if (__mode === "real") delete __env.ANTHROPIC_BASE_URL;
        if (__mode === "pam-tls" || __mode === "pam-tls-anthropic") {
            const __cp = await import("node:child_process");
            const __fsm = await import("node:fs");
            const __d = __req0.home + "/diag-tls";
            __fsm.mkdirSync(__d, { recursive: true });
            __fsm.writeFileSync(__d + "/ca.cnf", "[req]\\ndistinguished_name=dn\\nx509_extensions=v3\\nprompt=no\\n[dn]\\nCN=vigiles diag CA\\n[v3]\\nbasicConstraints=critical,CA:TRUE\\nkeyUsage=critical,keyCertSign,cRLSign\\nsubjectKeyIdentifier=hash\\n");
            __fsm.writeFileSync(__d + "/leaf.cnf", "[req]\\ndistinguished_name=dn\\nprompt=no\\n[dn]\\nCN=mock.vigiles.invalid\\n[v3]\\nsubjectAltName=DNS:mock.vigiles.invalid,DNS:api.anthropic.com\\nbasicConstraints=critical,CA:FALSE\\nkeyUsage=critical,digitalSignature,keyEncipherment\\nextendedKeyUsage=serverAuth\\nauthorityKeyIdentifier=keyid\\n");
            const __o = (args) => __cp.execFileSync("openssl", args, { stdio: "ignore", cwd: __d });
            __o(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "2", "-config", "ca.cnf"]);
            __o(["req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", "key.pem", "-out", "leaf.csr", "-config", "leaf.cnf"]);
            __o(["x509", "-req", "-in", "leaf.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "cert.pem", "-days", "2", "-extfile", "leaf.cnf", "-extensions", "v3"]);
            process.env.DIAG_TLS_KEY = __d + "/key.pem";
            process.env.DIAG_TLS_CERT = __d + "/cert.pem";
            process.env.DIAG_TLS_HOSTS = __mode === "pam-tls" ? "mock.vigiles.invalid" : "api.anthropic.com";
            if (__mode === "pam-tls") __env.ANTHROPIC_BASE_URL = "https://mock.vigiles.invalid";
            else delete __env.ANTHROPIC_BASE_URL;
            __env.NODE_EXTRA_CA_CERTS = __d + "/ca.pem";
        }
        const __hosts = __mode === "real" ? [...__req0.network.hosts, "api.anthropic.com", "api.anthropic.com:443"] : __mode === "pam-tls" ? [...__req0.network.hosts, "mock.vigiles.invalid:443"] : __mode === "pam-tls-anthropic" ? [...__req0.network.hosts, "api.anthropic.com:443"] : __req0.network.hosts;
        const __req = { ...__req0, env: __env, network: { kind: "allow", hosts: __hosts }, command: ${JSON.stringify(probe)} + __req0.command.replace("exec 'claude'", ${JSON.stringify(dbg)}) };
        const res = await confiner.run(__req);
        console.error("DIAG platform", process.platform, "mode", __mode, "mockUrl", mock.url);
        console.error("DIAG req", JSON.stringify({ base: __req.env.ANTHROPIC_BASE_URL ?? null, network: __req.network }));
        console.error("DIAG res status", res.status, "egress", JSON.stringify(res.egress ?? []), "MOCK-REQUESTS", mock.requests.length);
        const __fs = await import("node:fs");
        try { console.error("DIAG probe\\n" + __fs.readFileSync(__req.home + "/probe.txt", "utf8")); } catch (e) { console.error("DIAG no probe", String(e)); }
        console.error("DIAG stdout tail\\n" + String(res.stdout ?? "").slice(-3000).split("\\n").map((l) => l.slice(0, 240)).join("\\n"));
        try { console.error("DIAG fetch\\n" + __fs.readFileSync(__req.home + "/fetch.txt", "utf8").split("\\n").filter((l) => /error|cause|errno|code|ECONN|EPERM|proxy|connect|refused|messages|POST|HTTP\\/|401|403|status/i.test(l)).slice(0, 60).map((l) => l.slice(0, 240)).join("\\n")); } catch (e) { console.error("DIAG no fetch trace", String(e)); }
        try {
          const __d = __fs.readFileSync(__req.home + "/dbg.log", "utf8").split("\\n");
          console.error("DIAG debug (filtered)\\n" + __d.filter((l) => /API REQUEST|Connection error|401|403|authentication|invalid x-api-key|status|ECONN|EPERM|refused|proxy/i.test(l)).slice(0, 50).map((l) => l.slice(0, 240)).join("\\n"));
        } catch (e) { console.error("DIAG no debug log", String(e)); }`,
);

// 2. The confiner: replace __PROXY_SELF__ with the proxy's port as the sandbox sees it.
patch(
  "dist/host/srt-confiner.io.js",
  "env: runEnv(req, ctx.proxyPort !== undefined),",
  `env: Object.fromEntries(Object.entries(runEnv(req, ctx.proxyPort !== undefined)).map(([k, v]) => [k, String(v).replace("__PROXY_SELF__", process.platform === "linux" ? "3128" : String(ctx.proxyPort))])),`,
);

// 3. The proxy: log every connection; answer any request addressed to itself from the mock.
const ef = "dist/host/egress-proxy-server.io.js";
patch(
  ef,
  "function handleRequest(cfg, req, res) {",
  `const __LOCAL = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
function __isSelf(host, port) {
    const own = globalThis.__srv?.address()?.port;
    return __LOCAL.has(host) && (port === own || port === 3128);
}
function __serveMock(req, res) {
    const m = new URL(process.env.DIAG_MOCK_URL);
    const path = req.url.startsWith("/") ? req.url : (() => { const u = new URL(req.url); return u.pathname + u.search; })();
    __ap("/tmp/egress-raw.log", "pam " + req.method + " " + req.url + " host=" + req.headers.host + "\\n");
    const out = request({ host: m.hostname, port: Number(m.port), method: req.method, path, headers: { ...req.headers, host: m.host } }, (up) => {
        __ap("/tmp/egress-raw.log", "pam-answer " + up.statusCode + " " + req.url + "\\n");
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
    });
    out.on("error", (e) => { __ap("/tmp/egress-raw.log", "pam-err " + (e.code ?? e.message) + "\\n"); if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(out);
}
function handleRequest(cfg, req, res) {
    if (process.env.DIAG_MOCK_URL) {
        const __u = (req.url ?? "").startsWith("/") ? undefined : parseTarget(req.url);
        if ((req.url ?? "").startsWith("/") || (__u && __isSelf(__u.hostname, Number(__u.port) || 80))) { __serveMock(req, res); return; }
    }`,
);
patch(
  ef,
  "function handleConnect(cfg, target, conn) {\n    const { host, port } = parseHostPort(target);",
  `function handleConnect(cfg, target, conn) {
    const { host, port } = parseHostPort(target);
    if (process.env.DIAG_TLS_CERT && (process.env.DIAG_TLS_HOSTS ?? "").split(",").includes(host)) {
        __ap("/tmp/egress-raw.log", "pam-tls-connect " + target + "\\n");
        if (!globalThis.__tls) {
            globalThis.__tls = __httpsCreate({ key: __rf(process.env.DIAG_TLS_KEY), cert: __rf(process.env.DIAG_TLS_CERT) }, (q, r) => __serveMock(q, r));
            globalThis.__tls.on("tlsClientError", (e) => __ap("/tmp/egress-raw.log", "pam-tls-error " + (e.code ?? e.message) + "\\n"));
            globalThis.__tls.on("secureConnection", (t) => __ap("/tmp/egress-raw.log", "pam-tls-handshake-ok " + t.servername + "\\n"));
        }
        conn.client.write("HTTP/1.1 200 Connection Established\\r\\n\\r\\n");
        if (conn.head.length > 0) conn.client.unshift(conn.head);
        globalThis.__tls.emit("connection", conn.client);
        return;
    }
    if (process.env.DIAG_MOCK_URL && __isSelf(host, port)) {
        const m = new URL(process.env.DIAG_MOCK_URL);
        __ap("/tmp/egress-raw.log", "pam-connect " + target + "\\n");
        tunnel(cfg, { host: m.hostname, port: Number(m.port), ...conn });
        return;
    }`,
);
const ea = 'server.on("clientError"';
patch(
  ef,
  ea,
  `globalThis.__srv = server;
    server.on("connection", (s) => { __ap("/tmp/egress-raw.log", "tcp " + s.remoteAddress + ":" + s.remotePort + "\\n"); s.once("data", (d) => __ap("/tmp/egress-raw.log", "first " + JSON.stringify(String(d).slice(0, 120)) + "\\n")); });
    ${ea}`,
);
const es = readFileSync(ef, "utf8");
writeFileSync(ef, `import { appendFileSync as __ap, readFileSync as __rf } from "node:fs";\nimport { createServer as __httpsCreate } from "node:https";\n` + es);
