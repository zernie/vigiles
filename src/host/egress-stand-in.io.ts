/**
 * The egress proxy standing in for a model host (`mock-model` mode,
 * `egress-proxy-server.io.ts`): a TLS server with a certificate for that host
 * from a CA made for this run, which hands each request it decrypts to the
 * mock model on the host's loopback.
 *
 * The proxy answers `CONNECT <host>:443` itself and passes the client's socket
 * here (`impersonate`); nothing is dialled out. The certificate is minted in
 * this process (`model-tls.io.ts`, loaded only in this mode), and only the
 * CA's public certificate reaches disk, in the run's trust bundle.
 */
/* v8 ignore start -- runs inside the proxy subprocess; exercised through
   `egress-proxy.io.ts` by its own tests, not the unit gate. */
import {
  request,
  type IncomingMessage,
  type RequestOptions,
  type ServerResponse,
} from "node:http";
import { createServer, type Server } from "node:https";
import type { Socket } from "node:net";
import { z } from "zod";

/** The mock-model plan as the proxy's argv carries it (`ConfineNetwork` `mock-model`). */
export const MockModelPlan = z.object({
  host: z.string().min(1),
  mockUrl: z.url(),
  caBundle: z.object({
    path: z.string().min(1),
    include: z.array(z.string().min(1)),
  }),
});

/** The model host this proxy answers as, and the TLS server that does. */
export interface Impersonation {
  readonly host: string;
  /** The TLS server each impersonated tunnel's socket is handed to. */
  readonly tls: Readonly<Server>;
}

/** A client's tunnel: its socket, and the bytes it sent past the CONNECT. */
export interface Conn {
  readonly client: Readonly<Socket>;
  readonly head: Readonly<Buffer>;
}

/** One decrypted request, and the response it answers through. */
interface Exchange {
  readonly req: Readonly<IncomingMessage>;
  readonly res: Readonly<ServerResponse>;
}

/** `req` re-addressed to the mock at `mock`, with the mock as its `host`. */
function atMock(
  mock: Readonly<URL>,
  req: Readonly<IncomingMessage>,
): Readonly<RequestOptions> {
  return {
    host: mock.hostname,
    port: Number(mock.port),
    method: req.method,
    path: req.url,
    headers: { ...req.headers, host: mock.host },
  };
}

/** Relay `ex` to the mock at `mock`; `failed` hears a dead mock. */
function toMock(
  mock: Readonly<URL>,
  ex: Exchange,
  failed: (detail: string) => void,
): void {
  const { req, res } = ex;
  const out = request(atMock(mock, req), (up) => {
    res.writeHead(up.statusCode ?? 502, up.headers);
    up.pipe(res);
  });
  out.on("error", (e: Readonly<NodeJS.ErrnoException>) => {
    failed(`mock model: ${e.code ?? e.message}`);
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  req.pipe(out);
}

/**
 * Stand in for `plan.host`: mint its certificate (the CA's key is gone when
 * the mint returns), write the run's trust bundle, and build the TLS server.
 * Throws when any of that fails; the proxy then refuses to start.
 */
export async function standIn(
  plan: Readonly<z.output<typeof MockModelPlan>>,
  failed: (detail: string) => void,
): Promise<Impersonation> {
  const { mintHostTls, writeCaBundle } = await import("./model-tls.io.js");
  const tls = mintHostTls(plan.host);
  writeCaBundle(plan.caBundle, tls.caCert);
  const mock = new URL(plan.mockUrl);
  const server = createServer({ cert: tls.cert, key: tls.key }, (req, res) => {
    toMock(mock, { req, res }, failed);
  });
  server.on("tlsClientError", (_e, socket: Readonly<Socket>) => {
    socket.destroy();
  });
  return { host: plan.host, tls: server };
}

/** Answer the tunnel as the model host: the client's socket goes to the TLS server. */
export function impersonate(imp: Impersonation, conn: Conn): void {
  conn.client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
  if (conn.head.length > 0) conn.client.unshift(conn.head);
  imp.tls.emit("connection", conn.client);
}
/* v8 ignore stop */
