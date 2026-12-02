/**
 * The host-side egress proxy process — the ONE place a sandboxed run's network
 * attempts are both RECORDED and ALLOWED/REFUSED. The sandbox runtime is pointed
 * at it as its external HTTP proxy, so every proxy-honouring client inside the
 * sandbox reaches the network only through here, and raw TCP is blocked outright.
 *
 * Every `CONNECT host:port` and every absolute-URI HTTP request appends
 * `{host, port, ts, allowed}` to an ndjson log. A target not on the allow list
 * gets a 403 naming vigiles; an allowed one is forwarded (CONNECT: bytes are
 * tunnelled both ways; plain HTTP: the request is relayed). An EMPTY allow list
 * is record-only: everything is recorded and refused.
 *
 * Allow entries are `host` (any port) or `host:port` — exact match, no wildcards.
 *
 * Process entry: `src/egress-proxy.ts` (`node dist/egress-proxy.js <log-ndjson>
 * <port-file> <allow-json>`). Binds 127.0.0.1:0, writes the port to the port file.
 */
/* v8 ignore start -- a standalone subprocess; exercised through
   `egress-proxy.io.ts` by its own tests, not the unit gate. */
import {
  createServer,
  request,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { appendFileSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { z } from "zod";

const AllowList = z.array(z.string().min(1));

const REFUSAL = "blocked by vigiles egress proxy: host not on the allow list\n";

interface ProxyConfig {
  readonly logPath: string;
  readonly portPath: string;
  readonly allow: ReadonlySet<string>;
}

function parseAllow(json: string): ReadonlySet<string> {
  return new Set(AllowList.parse(JSON.parse(json)));
}

const isAllowed = (cfg: ProxyConfig, host: string, port: number): boolean =>
  cfg.allow.has(host) || cfg.allow.has(`${host}:${port}`);

interface Attempt {
  readonly host: string;
  readonly port: number;
  readonly allowed: boolean;
}

function record(cfg: ProxyConfig, attempt: Attempt): void {
  try {
    appendFileSync(
      cfg.logPath,
      JSON.stringify({ ...attempt, ts: Date.now() }) + "\n",
    );
  } catch {
    /* best-effort: a recording failure must not break the run under test */
  }
}

function refuseConnect(socket: Readonly<Socket>): void {
  socket.end(
    `HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\n${REFUSAL}`,
  );
}

interface Tunnel {
  readonly host: string;
  readonly port: number;
  readonly client: Readonly<Socket>;
  readonly head: Readonly<Buffer>;
}

function tunnel(t: Tunnel): void {
  const upstream = connect(t.port, t.host, () => {
    t.client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (t.head.length > 0) upstream.write(t.head);
    upstream.pipe(t.client);
    t.client.pipe(upstream);
  });
  const close = (): void => {
    upstream.destroy();
    t.client.destroy();
  };
  upstream.on("error", close);
  t.client.on("error", close);
  upstream.on("close", close);
  t.client.on("close", close);
}

function parseHostPort(
  target: string,
): Readonly<{ host: string; port: number }> {
  const i = target.lastIndexOf(":");
  return i < 0
    ? { host: target, port: 443 }
    : { host: target.slice(0, i), port: Number(target.slice(i + 1)) || 443 };
}

function relay(
  req: Readonly<IncomingMessage>,
  res: Readonly<ServerResponse>,
  u: Readonly<URL>,
): void {
  const out = request(
    {
      host: u.hostname,
      port: Number(u.port) || 80,
      method: req.method,
      path: `${u.pathname}${u.search}`,
      headers: req.headers,
    },
    (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    },
  );
  out.on("error", () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  req.pipe(out);
}

function parseTarget(raw: string | undefined): Readonly<URL> | undefined {
  try {
    return new URL(raw ?? "");
  } catch {
    return undefined;
  }
}

function badRequest(res: Readonly<ServerResponse>): void {
  res.writeHead(400, { "content-type": "text/plain" });
  res.end("vigiles egress proxy: expected an absolute-URI proxy request\n");
}

function refuseRequest(res: Readonly<ServerResponse>): void {
  res.writeHead(403, { "content-type": "text/plain" });
  res.end(REFUSAL);
}

function handleRequest(
  cfg: ProxyConfig,
  req: Readonly<IncomingMessage>,
  res: Readonly<ServerResponse>,
): void {
  const u = parseTarget(req.url);
  if (!u) {
    badRequest(res);
    return;
  }
  const port = Number(u.port) || (u.protocol === "https:" ? 443 : 80);
  const allowed = isAllowed(cfg, u.hostname, port);
  record(cfg, { host: u.hostname, port, allowed });
  if (allowed) relay(req, res, u);
  else refuseRequest(res);
}

interface Conn {
  readonly client: Readonly<Socket>;
  readonly head: Readonly<Buffer>;
}

function handleConnect(cfg: ProxyConfig, target: string, conn: Conn): void {
  const { host, port } = parseHostPort(target);
  const allowed = isAllowed(cfg, host, port);
  record(cfg, { host, port, allowed });
  if (allowed) tunnel({ host, port, ...conn });
  else refuseConnect(conn.client);
}

function loadAllow(json: string): ReadonlySet<string> {
  try {
    return parseAllow(json);
  } catch (e) {
    process.stderr.write(
      `vigiles egress proxy: the allow list must be a JSON array of "host" or "host:port" strings (${e instanceof Error ? e.message : String(e)})\n`,
    );
    return process.exit(2);
  }
}

function buildServer(cfg: ProxyConfig): Readonly<Server> {
  const server = createServer((req, res) => {
    handleRequest(cfg, req, res);
  });
  server.on(
    "connect",
    (req, client: Readonly<Socket>, head: Readonly<Buffer>) => {
      handleConnect(cfg, req.url ?? "", { client, head });
    },
  );
  server.on("clientError", (_e, socket: Readonly<Socket>) => socket.destroy());
  return server;
}

/**
 * Run the proxy until killed: `argv` is `[log, portFile, allowJson]`. A malformed
 * allow list exits 2 with one stderr line and writes no port file, so a caller
 * waiting on the port file fails loudly instead of running unfiltered.
 */
export function runEgressProxy(argv: readonly string[]): void {
  const [logPath = "", portPath = "", allowJson = "[]"] = argv;
  const cfg: ProxyConfig = { logPath, portPath, allow: loadAllow(allowJson) };
  const server = buildServer(cfg);
  server.listen(0, "127.0.0.1", () => {
    const addr = server.address();
    writeFileSync(
      cfg.portPath,
      String(typeof addr === "object" && addr ? addr.port : 0),
    );
  });
}
/* v8 ignore stop */
