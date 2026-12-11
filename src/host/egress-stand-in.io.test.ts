/**
 * The egress proxy standing in for a model host (`mockModel` plan), through
 * its spawner: a `CONNECT <host>:443` is answered by the proxy itself, the TLS
 * verifies against the run's written bundle, the request inside reaches the
 * mock with the mock as its host, and the attempt is logged as impersonated.
 * Any other host is refused and logged, a bundle that cannot be written
 * refuses the start at once with the reason, and the plan cannot carry an
 * allow list beside the stand-in. Then the same through the srt confiner: a
 * client inside the sandbox reaches the mock as the model host and nothing
 * else. Needs the built `dist/egress-proxy.js`; the srt part needs srt.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { connect, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registeredHarnessSecrets } from "../adapter-registry.js";
import {
  startEgressProxySync,
  type EgressProxyHandle,
} from "./egress-proxy.io.js";
import { srtConfiner } from "./srt-confiner.io.js";
import { locateSrt } from "./srt.io.js";

const HOST = "api.example.test";
const NO_HOST_PROXY: NodeJS.ProcessEnv = { PATH: process.env.PATH };

let dir: string;
let proxy: EgressProxyHandle | undefined;
let mock: Server | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "testbud-stand-in-"));
});
afterEach(() => {
  proxy?.stop();
  mock?.close();
  proxy = undefined;
  mock = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** What the mock saw of one request. */
interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

/** A mock model on the loopback that answers `mock-ok` and records each request. */
function startMock(seen: Seen[]): Promise<string> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (d: Buffer) => (body += d.toString()));
      req.on("end", () => {
        seen.push({
          method: req.method ?? "",
          url: req.url ?? "",
          headers: req.headers,
          body,
        });
        res.end("mock-ok");
      });
    });
    mock = server;
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(
        `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`,
      );
    });
  });
}

/** CONNECT `host:443` through the proxy; the socket once it answered, and its status line. */
function tunnel(
  port: number,
  host: string,
): Promise<{ sock: Socket; status: string }> {
  return new Promise((resolve, reject) => {
    const sock = connect(port, "127.0.0.1", () => {
      sock.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`);
    });
    let data = "";
    const onData = (d: Buffer): void => {
      data += d.toString("latin1");
      if (!data.includes("\r\n\r\n")) return;
      sock.off("data", onData);
      resolve({ sock, status: data.split("\r\n")[0] ?? "" });
    };
    sock.on("data", onData);
    sock.on("error", reject);
  });
}

/** POST over TLS inside the tunnel, trusting only `ca`; the raw response. */
function postOverTls(sock: Socket, ca: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const tls = tlsConnect({ socket: sock, servername: HOST, ca }, () => {
      tls.write(
        `POST /v1/messages?beta=true HTTP/1.1\r\nHost: ${HOST}\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
      );
    });
    let got = "";
    tls.on("data", (d: Buffer) => (got += d.toString()));
    tls.on("end", () => {
      resolve(got);
    });
    tls.on("error", reject);
  });
}

function startStandIn(mockUrl: string, include: string[] = []) {
  const bundle = join(dir, "model-ca.pem");
  return {
    bundle,
    handle: startEgressProxySync({
      ioDir: join(dir, "io"),
      allow: [],
      mockModel: { host: HOST, mockUrl, caBundle: { path: bundle, include } },
      env: NO_HOST_PROXY,
    }),
  };
}

describe("startEgressProxySync standing in for the model host", () => {
  it("answers CONNECT host:443 itself, with TLS the bundle verifies, and hands the request to the mock", async () => {
    const seen: Seen[] = [];
    const mockUrl = await startMock(seen);
    const { bundle, handle } = startStandIn(mockUrl);
    proxy = handle;
    const { sock, status } = await tunnel(handle.port, HOST);
    expect(status).toContain("200");
    const res = await postOverTls(sock, readFileSync(bundle, "utf-8"));
    expect(res.endsWith("mock-ok")).toBe(true);
    // Guards: the mock got the agent's request, re-addressed to itself.
    expect(seen).toMatchObject([
      { method: "POST", url: "/v1/messages?beta=true", body: "{}" },
    ]);
    expect(seen[0]?.headers.host).toBe(new URL(mockUrl).host);
    // Guards: the evidence says the mock answered, not that the real host was reached.
    expect(handle.attempts()).toMatchObject([
      { host: HOST, port: 443, allowed: true, impersonated: true },
    ]);
  });

  it("refuses and logs any other host; the stand-in allows nothing else", async () => {
    const mockUrl = await startMock([]);
    proxy = startStandIn(mockUrl).handle;
    const { sock, status } = await tunnel(proxy.port, "api.github.com");
    sock.destroy();
    expect(status).toContain("403");
    expect(proxy.attempts()).toMatchObject([
      { host: "api.github.com", port: 443, allowed: false },
    ]);
    expect(proxy.attempts()[0]?.impersonated).toBeUndefined();
  });

  it("refuses to start, at once and with the reason, when the run's bundle cannot be written", async () => {
    const mockUrl = await startMock([]);
    const missing = join(dir, "no-such.pem");
    const t0 = Date.now();
    // Guards: a stand-in without its CA never starts, so the run is refused, never let through.
    expect(() => startStandIn(mockUrl, [missing])).toThrow(missing);
    // Guards: the refusal is read from the proxy, not waited out to the 5 s start cap.
    expect(Date.now() - t0).toBeLessThan(4_000);
  });
});

const where = locateSrt();

describe.skipIf(where.kind !== "found")(
  "the stand-in reached from inside the srt sandbox",
  () => {
    it("a confined client reaches the mock as the model host over TLS the bundle verifies, and nothing else", async () => {
      const seen: Seen[] = [];
      const mockUrl = await startMock(seen);
      const bundle = join(dir, "model-ca.pem");
      const c = srtConfiner({
        cli: where.kind === "found" ? where.cli : "",
        path: process.env.PATH ?? "",
        secretHomes: [join(dir, "home")],
        harnessSecrets: registeredHarnessSecrets(),
        startProxy: (p) => {
          // Guards: the stand-in is started with nothing on the allow list.
          expect(p.allow).toEqual([]);
          return startEgressProxySync({ ...p, env: NO_HOST_PROXY });
        },
      });
      if (c.kind !== "usable") throw new Error("expected usable");
      const r = await c.run({
        command:
          `curl -sS --cacert "$VIG_TEST_CA" -X POST -d '{}' https://${HOST}/v1/messages; ` +
          "curl -s -o /dev/null https://api.github.com/; true",
        stdin: "",
        cwd: dir,
        env: { VIG_TEST_CA: bundle },
        network: {
          kind: "mock-model",
          host: HOST,
          mockUrl,
          caBundle: { path: bundle, include: [] },
        },
        timeoutMs: 30_000,
      });
      // Guards: curl verifies TLS against the bundle alone (it is not told to skip it).
      expect(r.launched && r.stdout, r.launched ? "" : r.stderr).toBe(
        "mock-ok",
      );
      expect(seen).toMatchObject([{ method: "POST", url: "/v1/messages" }]);
      expect(r.launched && r.egress).toMatchObject([
        { host: HOST, port: 443, allowed: true, impersonated: true },
        { host: "api.github.com", port: 443, allowed: false },
      ]);
    });
  },
);
