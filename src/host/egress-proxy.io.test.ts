/**
 * The host-side egress proxy through its io adapter: record-only refuses and
 * logs, an allowed `host:port` tunnels / relays and is logged allowed:true, an
 * unlisted port is refused, and an allowed request chains through the host's
 * own proxy (credentials as a header, NO_PROXY honoured, a failed hop named).
 * Needs the built `dist/egress-proxy.js` (npm test builds first) and the
 * `openssl` CLI (macOS and Linux both ship one) for the decrypting proxy's CA.
 * And the proxy dies with the process that started it, even a SIGKILLed one.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import {
  createServer as createHttp,
  request as httpRequest,
  type Server,
} from "node:http";
import { connect, createServer as createTcp, type Socket } from "node:net";
import { connect as tlsConnect, TLSSocket } from "node:tls";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  parseLog,
  startEgressProxySync,
  type EgressProxyHandle,
} from "./egress-proxy.io.js";

let dir: string;
let proxy: EgressProxyHandle | undefined;
let upstream: Server | undefined;
let corp: ReturnType<typeof createTcp> | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vigiles-egress-"));
});
afterEach(() => {
  proxy?.stop();
  upstream?.close();
  corp?.close();
  proxy = undefined;
  upstream = undefined;
  corp = undefined;
  rmSync(dir, { recursive: true, force: true });
});

function startUpstream(): Promise<number> {
  return new Promise((resolve) => {
    const server = createHttp((_req, res) => {
      res.end("upstream-ok");
    });
    upstream = server;
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(typeof addr === "object" && addr ? addr.port : 0);
    });
  });
}

/** One proxy request: absolute-URI GET through the proxy. */
function proxiedGet(
  proxyPort: number,
  target: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port: proxyPort, path: target, method: "GET" },
      (res) => {
        let body = "";
        res.on("data", (d: Buffer) => (body += d.toString()));
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, body });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/** CONNECT through the proxy, then send a GET over the tunnel. */
function connectThrough(
  proxyPort: number,
  host: string,
  port: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = connect(proxyPort, "127.0.0.1", () =>
      sock.write(
        `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n\r\n`,
      ),
    );
    let seenConnect = false;
    let data = "";
    sock.on("data", (d: Buffer) => {
      data += d.toString();
      if (!seenConnect && data.includes("\r\n\r\n")) {
        seenConnect = true;
        if (data.startsWith("HTTP/1.1 200")) {
          sock.write(
            `GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`,
          );
        }
      }
    });
    sock.on("close", () => {
      resolve(data);
    });
    sock.on("error", reject);
  });
}

/** No host proxy: these tests must not depend on the machine they run on. */
const NO_HOST_PROXY: NodeJS.ProcessEnv = { PATH: process.env.PATH };
/** A proxy on `dir` allowing `allow`, with no host proxy to chain through. */
const startDirect = (allow: string[]) =>
  startEgressProxySync({ ioDir: dir, allow, env: NO_HOST_PROXY });

describe("startEgressProxySync", () => {
  it("record-only: a request gets 403 naming vigiles and is logged allowed:false", async () => {
    proxy = startDirect([]);
    const r = await proxiedGet(proxy.port, "http://example.com/x");
    expect(r.status).toBe(403);
    expect(r.body).toContain("vigiles");
    expect(proxy.attempts()).toMatchObject([
      { host: "example.com", port: 80, allowed: false },
    ]);
  });

  it("record-only: a CONNECT is refused with 403 and logged allowed:false", async () => {
    proxy = startDirect([]);
    const out = await connectThrough(proxy.port, "api.github.com", 443);
    expect(out).toContain("403");
    expect(proxy.attempts()).toMatchObject([
      { host: "api.github.com", port: 443, allowed: false },
    ]);
  });
});

describe("startEgressProxySync with an allow list", () => {
  it("allow: a CONNECT to an allowed host:port tunnels and is logged allowed:true", async () => {
    const up = await startUpstream();
    proxy = startDirect([`127.0.0.1:${up}`]);
    const out = await connectThrough(proxy.port, "127.0.0.1", up);
    expect(out).toContain("200 Connection Established");
    expect(out).toContain("upstream-ok");
    expect(proxy.attempts()).toMatchObject([
      { host: "127.0.0.1", port: up, allowed: true },
    ]);
  });

  it("allow: a plain absolute-URI request to an allowed host:port is forwarded", async () => {
    const up = await startUpstream();
    proxy = startDirect([`127.0.0.1:${up}`]);
    const r = await proxiedGet(proxy.port, `http://127.0.0.1:${up}/x`);
    expect(r).toEqual({ status: 200, body: "upstream-ok" });
    expect(proxy.attempts()).toMatchObject([
      { host: "127.0.0.1", port: up, allowed: true },
    ]);
  });

  it("allow: a host:port that is not listed is refused even if another port is", async () => {
    const up = await startUpstream();
    proxy = startDirect([`127.0.0.1:${up}`]);
    const r = await proxiedGet(proxy.port, `http://127.0.0.1:${up + 1}/x`);
    expect(r.status).toBe(403);
    expect(proxy.attempts()).toMatchObject([
      { host: "127.0.0.1", port: up + 1, allowed: false },
    ]);
  });

  it("allow: a bare host entry allows any port of that host", async () => {
    const up = await startUpstream();
    proxy = startDirect(["127.0.0.1"]);
    const r = await proxiedGet(proxy.port, `http://127.0.0.1:${up}/x`);
    expect(r.status).toBe(200);
  });

  it("stop kills the proxy so the port stops answering", async () => {
    proxy = startDirect([]);
    const { port } = proxy;
    proxy.stop();
    proxy.stop();
    await new Promise((r) => setTimeout(r, 200));
    await expect(proxiedGet(port, "http://example.com/")).rejects.toThrow();
  });
});

describe("parseLog", () => {
  it("merges a failure onto the latest attempt at its host and port", () => {
    const log = [
      { host: "a", port: 443, ts: 1, allowed: true },
      { host: "a", port: 443, ts: 2, allowed: true },
      { host: "a", port: 443, ts: 3, failed: { hop: "target", detail: "x" } },
      { host: "b", port: 443, ts: 4, failed: { hop: "target", detail: "y" } },
    ]
      .map((l) => JSON.stringify(l))
      .concat(["{not json", '{"host":1}'])
      .join("\n");
    // Guards: a failure names its own attempt, and an orphan failure or a
    // foreign line never invents one.
    expect(parseLog(log)).toEqual([
      { host: "a", port: 443, ts: 1, allowed: true },
      {
        host: "a",
        port: 443,
        ts: 2,
        allowed: true,
        failed: { hop: "target", detail: "x" },
      },
    ]);
  });
});

/** The test CA's openssl config: a CA that may sign leaves. */
const CA_CNF = [
  "[req]",
  "distinguished_name=dn",
  "x509_extensions=v3_ca",
  "prompt=no",
  "[dn]",
  "CN=vigiles test CA",
  "[v3_ca]",
  "basicConstraints=critical,CA:TRUE",
  "keyUsage=critical,keyCertSign,cRLSign",
  "subjectKeyIdentifier=hash",
].join("\n");

/** Run openssl with `args`, each `@name` a file under `at`. */
function ssl(at: string, args: string): void {
  const argv = args
    .split(" ")
    .map((a) => (a.startsWith("@") ? join(at, a.slice(1)) : a));
  execFileSync("openssl", argv, { stdio: "ignore" });
}

/** A CA and a leaf for `model.test` signed by it, made with the openssl CLI. */
function ownCa(at: string): { ca: string; key: string; cert: string } {
  writeFileSync(join(at, "ca.cnf"), CA_CNF);
  writeFileSync(join(at, "leaf.ext"), "subjectAltName=DNS:model.test\n");
  ssl(
    at,
    "req -x509 -config @ca.cnf -newkey rsa:2048 -nodes -keyout @ca.key -out @ca.crt -days 2",
  );
  ssl(
    at,
    "req -new -newkey rsa:2048 -nodes -subj /CN=model.test -keyout @leaf.key -out @leaf.csr",
  );
  ssl(
    at,
    "x509 -req -in @leaf.csr -CA @ca.crt -CAkey @ca.key -CAcreateserial -out @leaf.crt -days 2 -extfile @leaf.ext",
  );
  const read = (n: string): string => readFileSync(join(at, n), "utf-8");
  return { ca: read("ca.crt"), key: read("leaf.key"), cert: read("leaf.crt") };
}

interface CorpProxy {
  readonly port: number;
  /** Every CONNECT request head it received. */
  readonly heads: string[];
}

/**
 * A decrypting corporate proxy: answers a CONNECT with `status`, and on 200
 * terminates TLS itself with a leaf signed by its own CA, as such proxies do.
 */
function startCorpProxy(
  status: string,
  leaf: { key: string; cert: string },
): Promise<CorpProxy> {
  const heads: string[] = [];
  const server = createTcp((sock: Socket) => {
    let buf = "";
    const onData = (d: Buffer): void => {
      buf += d.toString("latin1");
      if (!buf.includes("\r\n\r\n")) return;
      sock.off("data", onData);
      heads.push(buf);
      sock.write(`HTTP/1.1 ${status}\r\n\r\n`);
      if (!status.startsWith("200")) {
        sock.end();
        return;
      }
      const tls = new TLSSocket(sock, { isServer: true, ...leaf });
      tls.on("error", () => sock.destroy());
      tls.once("data", () => {
        tls.end(
          "HTTP/1.1 200 OK\r\ncontent-length: 12\r\nconnection: close\r\n\r\nvia-upstream",
        );
      });
    };
    sock.on("data", onData);
    sock.on("error", () => sock.destroy());
  });
  corp = server;
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        port: typeof addr === "object" && addr ? addr.port : 0,
        heads,
      });
    });
  });
}

/** CONNECT through the proxy; the answer's head, and the socket left open. */
function openTunnel(
  proxyPort: number,
  target: string,
): Promise<{ head: string; sock: Socket }> {
  return new Promise((resolve, reject) => {
    const sock = connect(proxyPort, "127.0.0.1", () =>
      sock.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`),
    );
    let buf = "";
    const onData = (d: Buffer): void => {
      buf += d.toString("latin1");
      if (!buf.includes("\r\n\r\n")) return;
      sock.off("data", onData);
      resolve({ head: buf, sock });
    };
    sock.on("data", onData);
    sock.on("error", reject);
  });
}

/** TLS over an open tunnel to `model.test`, trusting `ca` (or the system's). */
function httpsOver(sock: Socket, ca: string | undefined): Promise<string> {
  return new Promise((resolve, reject) => {
    const tls = tlsConnect({
      socket: sock,
      servername: "model.test",
      ...(ca === undefined ? {} : { ca }),
    });
    let body = "";
    tls.on("secureConnect", () =>
      tls.write("GET / HTTP/1.1\r\nHost: model.test\r\n\r\n"),
    );
    tls.on("data", (d: Buffer) => (body += d.toString()));
    tls.on("end", () => {
      resolve(body);
    });
    tls.on("error", reject);
  });
}

describe("startEgressProxySync chained through the host's proxy", () => {
  it("tunnels through HTTPS_PROXY with its credentials, and TLS holds with the proxy's own CA", async () => {
    const leaf = ownCa(dir);
    const up = await startCorpProxy("200 Connection established", leaf);
    proxy = startEgressProxySync({
      ioDir: join(dir, "io"),
      allow: ["model.test"],
      env: { HTTPS_PROXY: `http://user:s3cret@127.0.0.1:${up.port}` },
    });
    const t = await openTunnel(proxy.port, "model.test:443");
    expect(t.head).toContain("200 Connection Established");
    // Guards: the run reaches its model through a decrypting proxy once the
    // proxy's CA is trusted (what NODE_EXTRA_CA_CERTS carries into the sandbox).
    await expect(httpsOver(t.sock, leaf.ca)).resolves.toContain("via-upstream");
    // Guards: the proxy URL's credentials reach the proxy as a header.
    expect(up.heads[0]).toContain(
      `Proxy-Authorization: Basic ${Buffer.from("user:s3cret").toString("base64")}`,
    );
    expect(up.heads[0]).toContain("CONNECT model.test:443");
    const untrusted = await openTunnel(proxy.port, "model.test:443");
    // Guards: without that CA the same chain fails at TLS, the hop a
    // preflight names.
    await expect(httpsOver(untrusted.sock, undefined)).rejects.toThrow();
    // Guards: a proxy credential never lands in the log.
    expect(
      readFileSync(join(dir, "io", "egress.ndjson"), "utf-8"),
    ).not.toContain("s3cret");
  });

  it("answers 502 and records the upstream hop when the host's proxy refuses", async () => {
    const leaf = ownCa(dir);
    const up = await startCorpProxy("407 Proxy Authentication Required", leaf);
    proxy = startEgressProxySync({
      ioDir: join(dir, "io"),
      allow: ["model.test"],
      env: { https_proxy: `http://user:s3cret@127.0.0.1:${up.port}` },
    });
    const t = await openTunnel(proxy.port, "model.test:443");
    t.sock.destroy();
    expect(t.head).toContain("502");
    await new Promise((r) => setTimeout(r, 100));
    const [attempt] = proxy.attempts();
    // Guards: the failing hop is named, so the preflight can say which one.
    expect(attempt).toMatchObject({
      host: "model.test",
      allowed: true,
      failed: { hop: "upstream-proxy" },
    });
    expect(attempt?.failed?.detail).toContain("407");
    expect(attempt?.failed?.detail).not.toContain("s3cret");
  });
});

describe("startEgressProxySync beside the host's proxy", () => {
  it("goes direct for a NO_PROXY host, and records the target hop when it does not answer", async () => {
    const leaf = ownCa(dir);
    const corpProxy = await startCorpProxy("200 Connection established", leaf);
    const up = await startUpstream();
    proxy = startEgressProxySync({
      ioDir: join(dir, "io"),
      allow: ["127.0.0.1"],
      env: {
        HTTPS_PROXY: `http://127.0.0.1:${corpProxy.port}`,
        NO_PROXY: "localhost,127.0.0.1",
      },
    });
    const out = await connectThrough(proxy.port, "127.0.0.1", up);
    // Guards: NO_PROXY is honoured: the host's proxy never sees the request.
    expect(out).toContain("upstream-ok");
    expect(corpProxy.heads).toEqual([]);
    upstream?.close();
    await new Promise((r) => setTimeout(r, 50));
    const dead = await openTunnel(proxy.port, `127.0.0.1:${up}`);
    dead.sock.destroy();
    expect(dead.head).toContain("502");
    await new Promise((r) => setTimeout(r, 100));
    expect(proxy.attempts().at(-1)).toMatchObject({
      failed: { hop: "target", detail: "ECONNREFUSED" },
    });
  });
});

/** The pids of proxies logging into `ioDir`, found by the log path in their argv. */
function proxiesIn(ioDir: string): readonly number[] {
  const r = spawnSync("pgrep", ["-f", join(ioDir, "egress.ndjson")], {
    encoding: "utf-8",
  });
  return r.stdout
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map(Number);
}

async function until(pred: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return pred();
}

describe("the proxy dies with the process that started it", () => {
  it("a SIGKILLed starter leaves no proxy behind", async () => {
    // The starter blocks its event loop, as a sync confined run does in
    // spawnSync, so no handler of its own could stop the proxy.
    const code = `import { startEgressProxySync } from ${JSON.stringify(join(import.meta.dirname, "egress-proxy.io.ts"))};
startEgressProxySync({ ioDir: ${JSON.stringify(dir)}, allow: [], env: { PATH: process.env.PATH } });
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);`;
    const starter = spawn(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", code],
      { stdio: "ignore", cwd: import.meta.dirname },
    );
    expect(await until(() => proxiesIn(dir).length === 1, 20_000)).toBe(true);
    const started = proxiesIn(dir);
    starter.kill("SIGKILL");
    const gone = await until(() => proxiesIn(dir).length === 0, 3000);
    // Only the proxy this test's starter spawned, if it outlived the starter.
    started.forEach((pid) => {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already gone
      }
    });
    // Guards: a killed run must not leave a listening proxy on the machine.
    expect(gone).toBe(true);
  });
});
