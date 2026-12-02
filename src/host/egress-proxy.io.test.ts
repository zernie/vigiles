/**
 * The host-side egress proxy through its io adapter: record-only refuses and
 * logs, an allowed `host:port` tunnels / relays and is logged allowed:true, an
 * unlisted port is refused. Needs the built `dist/egress-proxy.js` (npm test
 * builds first).
 */
import { mkdtempSync, rmSync } from "node:fs";
import {
  createServer as createHttp,
  request as httpRequest,
  type Server,
} from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  startEgressProxySync,
  type EgressProxyHandle,
} from "./egress-proxy.io.js";

let dir: string;
let proxy: EgressProxyHandle | undefined;
let upstream: Server | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vigiles-egress-"));
});
afterEach(() => {
  proxy?.stop();
  upstream?.close();
  proxy = undefined;
  upstream = undefined;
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

describe("startEgressProxySync", () => {
  it("record-only: a request gets 403 naming vigiles and is logged allowed:false", async () => {
    proxy = startEgressProxySync({ ioDir: dir, allow: [] });
    const r = await proxiedGet(proxy.port, "http://example.com/x");
    expect(r.status).toBe(403);
    expect(r.body).toContain("vigiles");
    expect(proxy.attempts()).toMatchObject([
      { host: "example.com", port: 80, allowed: false },
    ]);
  });

  it("record-only: a CONNECT is refused with 403 and logged allowed:false", async () => {
    proxy = startEgressProxySync({ ioDir: dir, allow: [] });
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
    proxy = startEgressProxySync({ ioDir: dir, allow: [`127.0.0.1:${up}`] });
    const out = await connectThrough(proxy.port, "127.0.0.1", up);
    expect(out).toContain("200 Connection Established");
    expect(out).toContain("upstream-ok");
    expect(proxy.attempts()).toMatchObject([
      { host: "127.0.0.1", port: up, allowed: true },
    ]);
  });

  it("allow: a plain absolute-URI request to an allowed host:port is forwarded", async () => {
    const up = await startUpstream();
    proxy = startEgressProxySync({ ioDir: dir, allow: [`127.0.0.1:${up}`] });
    const r = await proxiedGet(proxy.port, `http://127.0.0.1:${up}/x`);
    expect(r).toEqual({ status: 200, body: "upstream-ok" });
    expect(proxy.attempts()).toMatchObject([
      { host: "127.0.0.1", port: up, allowed: true },
    ]);
  });

  it("allow: a host:port that is not listed is refused even if another port is", async () => {
    const up = await startUpstream();
    proxy = startEgressProxySync({ ioDir: dir, allow: [`127.0.0.1:${up}`] });
    const r = await proxiedGet(proxy.port, `http://127.0.0.1:${up + 1}/x`);
    expect(r.status).toBe(403);
    expect(proxy.attempts()).toMatchObject([
      { host: "127.0.0.1", port: up + 1, allowed: false },
    ]);
  });

  it("allow: a bare host entry allows any port of that host", async () => {
    const up = await startUpstream();
    proxy = startEgressProxySync({ ioDir: dir, allow: ["127.0.0.1"] });
    const r = await proxiedGet(proxy.port, `http://127.0.0.1:${up}/x`);
    expect(r.status).toBe(200);
  });

  it("stop kills the proxy so the port stops answering", async () => {
    proxy = startEgressProxySync({ ioDir: dir, allow: [] });
    const { port } = proxy;
    proxy.stop();
    proxy.stop();
    await new Promise((r) => setTimeout(r, 200));
    await expect(proxiedGet(port, "http://example.com/")).rejects.toThrow();
  });
});
