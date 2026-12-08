/**
 * The run's TLS for a stand-in model host: a client that trusts only the
 * written bundle completes a handshake with a server using the minted
 * certificate for that host (and refuses another host name), the bundle holds
 * no private key, a CA file the run already trusted goes first and stays
 * untouched, and one that cannot be read refuses with its path named.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { connect, TLSSocket } from "node:tls";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mintHostTls, writeCaBundle, type HostTls } from "./model-tls.io.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vigiles-model-tls-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const HOST = "api.example.test";

/** What a client got: the server's bytes over a verified TLS, or a refused handshake. */
type Shake = { kind: "answered"; body: string } | { kind: "refused" };

/** Serve one TLS answer with `tls`, then report whether a client trusting `ca` for `servername` got it. */
async function handshake(
  tls: HostTls,
  ca: string,
  servername: string,
): Promise<Shake> {
  const server = createServer((raw) => {
    const sock = new TLSSocket(raw, {
      isServer: true,
      cert: tls.cert,
      key: tls.key,
    });
    sock.on("error", () => {
      sock.destroy();
    });
    sock.end("hello over tls");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  try {
    return await new Promise<Shake>((resolve) => {
      const c = connect({ host: "127.0.0.1", port, servername, ca });
      let body = "";
      c.on("data", (d: Buffer) => {
        body += d.toString();
      });
      c.on("end", () => {
        resolve({ kind: "answered", body });
      });
      c.on("error", () => {
        resolve({ kind: "refused" });
      });
    });
  } finally {
    server.close();
  }
}

describe("mintHostTls", () => {
  it("a client trusting only the bundle verifies the host, and no other host name", async () => {
    const tls = mintHostTls(HOST);
    const bundle = join(dir, "ca.pem");
    writeCaBundle({ path: bundle, include: [] }, tls.caCert);
    const ca = readFileSync(bundle, "utf-8");
    // Guards: the chain the proxy serves verifies against the written bundle alone.
    expect(await handshake(tls, ca, HOST)).toEqual({
      kind: "answered",
      body: "hello over tls",
    });
    // Guards: the certificate is for the model host only, not a wildcard stand-in.
    expect(await handshake(tls, ca, "other.example.test")).toEqual({
      kind: "refused",
    });
  });

  it("each run gets its own CA: another run's bundle does not verify it", async () => {
    const tls = mintHostTls(HOST);
    const other = mintHostTls(HOST);
    expect(await handshake(tls, other.caCert, HOST)).toEqual({
      kind: "refused",
    });
  });
});

describe("writeCaBundle", () => {
  it("writes the trusted files first, then the CA, and no private key", () => {
    const tls = mintHostTls(HOST);
    const mine = join(dir, "corp.pem");
    const corp = "-----BEGIN CERTIFICATE-----\nCORP\n-----END CERTIFICATE-----";
    writeFileSync(mine, corp);
    const bundle = join(dir, "bundle.pem");
    writeCaBundle({ path: bundle, include: [mine] }, tls.caCert);
    const written = readFileSync(bundle, "utf-8");
    expect(written.startsWith(`${corp}\n`)).toBe(true);
    expect(written.slice(corp.length + 1).trim()).toBe(tls.caCert.trim());
    // Guards: the bundle is readable inside the sandbox; a key in it would let the run mint certificates it trusts.
    expect(written).not.toContain("PRIVATE KEY");
    // Guards: the user's own file is never edited.
    expect(readFileSync(mine, "utf-8")).toBe(corp);
  });

  it("refuses, naming the file, when a trusted CA file cannot be read", () => {
    const missing = join(dir, "gone.pem");
    const caCert = mintHostTls(HOST).caCert;
    expect(() => {
      writeCaBundle(
        { path: join(dir, "bundle.pem"), include: [missing] },
        caCert,
      );
    }).toThrow(missing);
  });
});
