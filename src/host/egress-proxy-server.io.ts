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
 * An allowed request leaves through the host's own proxy when its env names one
 * (`HTTPS_PROXY` for a tunnel, `HTTP_PROXY` for a relay, `NO_PROXY` honoured;
 * `src/core/upstream-proxy.ts`), so a sandboxed run works on a machine that
 * reaches the internet only through a corporate proxy. A hop that fails past
 * the sandbox answers the client 502 and appends `{host, port, ts, failed:
 * {hop, detail}}`, so a caller can name the hop: the host's proxy or the
 * target. A proxy's credentials go in a header and never into the log.
 *
 * Process entry: `src/egress-proxy.ts` (`node dist/egress-proxy.js <log-ndjson>
 * <port-file> <allow-json> [--exit-with-parent]`). Binds 127.0.0.1:0, writes the
 * port to the port file. With `--exit-with-parent` it exits when its stdin
 * closes: the spawner holds the pipe, so the proxy goes when the spawner does.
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
import type { EgressFailure } from "../core/confine.js";
import { upstreamFor } from "../core/upstream-proxy.js";
import { relayFailure, relayOptions, tunnelVia } from "./egress-upstream.io.js";

const AllowList = z.array(z.string().min(1));

const REFUSAL = "blocked by vigiles egress proxy: host not on the allow list\n";

interface ProxyConfig {
  readonly logPath: string;
  readonly portPath: string;
  readonly allow: ReadonlySet<string>;
  /** Where the host's proxy variables are read from. */
  readonly env: Readonly<Record<string, string | undefined>>;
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

/** An allowed attempt that failed past the sandbox, merged onto its attempt by the reader. */
function recordFailure(
  cfg: ProxyConfig,
  at: Readonly<{ host: string; port: number }>,
  failed: EgressFailure,
): void {
  try {
    appendFileSync(
      cfg.logPath,
      JSON.stringify({ host: at.host, port: at.port, ts: Date.now(), failed }) +
        "\n",
    );
  } catch {
    /* best-effort, as above */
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

function badGateway(client: Readonly<Socket>, why: string): void {
  client.end(
    `HTTP/1.1 502 Bad Gateway\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\nvigiles egress proxy: ${why}\n`,
  );
}

/**
 * Pipe both ways once the far end is open; either side closing closes both.
 * `rest` is what an upstream proxy sent past its answer: the target's first bytes.
 */
function splice(
  t: Tunnel,
  far: Readonly<Socket>,
  rest: Readonly<Buffer> = Buffer.alloc(0),
): void {
  t.client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
  if (rest.length > 0) t.client.write(rest);
  if (t.head.length > 0) far.write(t.head);
  far.pipe(t.client);
  t.client.pipe(far);
  const close = (): void => {
    far.destroy();
    t.client.destroy();
  };
  far.on("close", close);
  t.client.on("close", close);
  t.client.on("error", close);
}

function fail(cfg: ProxyConfig, t: Tunnel, failed: EgressFailure): void {
  recordFailure(cfg, t, failed);
  badGateway(t.client, `${failed.hop}: ${failed.detail}`);
}

function tunnel(cfg: ProxyConfig, t: Tunnel): void {
  const route = upstreamFor(
    { host: t.host, port: t.port, via: "connect" },
    cfg.env,
  );
  if (route.kind === "proxy") {
    tunnelVia(t, route, {
      open: (far, rest) => {
        splice(t, far, rest);
      },
      fail: (failed) => {
        fail(cfg, t, failed);
      },
    });
    return;
  }
  const far = connect(t.port, t.host, () => {
    far.removeAllListeners("error");
    far.on("error", () => far.destroy());
    splice(t, far);
  });
  far.once("error", (e: Readonly<NodeJS.ErrnoException>) => {
    fail(cfg, t, { hop: "target", detail: e.code ?? e.message });
  });
}

function parseHostPort(
  target: string,
): Readonly<{ host: string; port: number }> {
  const i = target.lastIndexOf(":");
  return i < 0
    ? { host: target, port: 443 }
    : { host: target.slice(0, i), port: Number(target.slice(i + 1)) || 443 };
}

/** One plain-HTTP request to relay, and the response it answers through. */
interface Relay {
  readonly req: Readonly<IncomingMessage>;
  readonly res: Readonly<ServerResponse>;
  readonly u: Readonly<URL>;
}

function relay(cfg: ProxyConfig, r: Relay): void {
  const { req, res, u } = r;
  const port = Number(u.port) || 80;
  const route = upstreamFor({ host: u.hostname, port, via: "http" }, cfg.env);
  const out = request(
    { ...relayOptions(u, route, req.headers), method: req.method },
    (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    },
  );
  out.on("error", (e: Readonly<NodeJS.ErrnoException>) => {
    recordFailure(cfg, { host: u.hostname, port }, relayFailure(route, e));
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
  if (allowed) relay(cfg, { req, res, u });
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
  if (allowed) tunnel(cfg, { host, port, ...conn });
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
/** The argv flag that makes the proxy exit when its stdin closes. */
export const EXIT_WITH_PARENT = "--exit-with-parent";

/** Exit once stdin closes: the spawner held its write end and is gone. */
function exitWithParent(): void {
  const bye = (): never => process.exit(0);
  process.stdin.on("end", bye);
  process.stdin.on("close", bye);
  process.stdin.on("error", bye);
  process.stdin.resume();
}

export function runEgressProxy(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): void {
  const [logPath = "", portPath = "", allowJson = "[]", lifeline] = argv;
  if (lifeline === EXIT_WITH_PARENT) exitWithParent();
  const cfg: ProxyConfig = {
    logPath,
    portPath,
    allow: loadAllow(allowJson),
    env,
  };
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
