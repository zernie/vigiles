/**
 * The egress proxy's way out through the host's own proxy
 * (`src/core/upstream-proxy.ts` picks it): a CONNECT tunnel opened by a
 * CONNECT to that proxy, and the options of a plain-HTTP relay through it.
 * A hop that fails is reported to the caller as an `EgressFailure` naming
 * the proxy by `display`, never with its credentials.
 *
 * Runs inside the egress proxy process (`./egress-proxy-server.io.ts`).
 */
/* v8 ignore start -- part of the standalone proxy subprocess; exercised
   through `egress-proxy.io.ts` by its own tests, not the unit gate. */
import type { IncomingHttpHeaders, RequestOptions } from "node:http";
import { connect, type Socket } from "node:net";
import type { EgressFailure } from "../core/confine.js";
import type { UpstreamRoute } from "../core/upstream-proxy.js";

/** The host's proxy, as `upstreamFor` names it. */
export type ProxyRoute = Extract<UpstreamRoute, { readonly kind: "proxy" }>;

/** Where a request goes: the target the client asked for. */
export interface Target {
  readonly host: string;
  readonly port: number;
}

/** What a tunnel through the host's proxy reports back. */
export interface TunnelEnds {
  /** The far end is open; `rest` is what the proxy sent past its answer. */
  readonly open: (far: Readonly<Socket>, rest: Readonly<Buffer>) => void;
  readonly fail: (failed: EgressFailure) => void;
}

const failure = (up: ProxyRoute, detail: string): EgressFailure => ({
  hop: "upstream-proxy",
  detail: `${up.display}${detail}`,
});

const errorText = (e: Readonly<NodeJS.ErrnoException>): string =>
  e.code ?? e.message;

/** The CONNECT a tunnel sends the host's proxy, with its credentials when it has any. */
function connectRequest(target: Target, up: ProxyRoute): string {
  const auth =
    up.authorization === undefined
      ? ""
      : `Proxy-Authorization: ${up.authorization}\r\n`;
  const at = `${target.host}:${String(target.port)}`;
  return `CONNECT ${at} HTTP/1.1\r\nHost: ${at}\r\n${auth}\r\n`;
}

/** Whether the proxy's status line says the tunnel is open (any 2xx). */
function opened(status: string): boolean {
  const code = Number(status.split(" ")[1]);
  return code >= 200 && code < 300;
}

/** The proxy's answer, once its headers ended at `end`: open the tunnel or name the refusal. */
function answered(
  far: Readonly<Socket>,
  at: {
    readonly up: ProxyRoute;
    readonly bytes: Readonly<Buffer>;
    readonly end: number;
  },
  ends: TunnelEnds,
): void {
  const { up } = at;
  const status =
    at.bytes.subarray(0, at.end).toString("latin1").split("\r\n")[0] ?? "";
  if (!opened(status)) {
    far.destroy();
    ends.fail(failure(up, ` answered ${status.slice(0, 120)}`));
    return;
  }
  far.removeAllListeners("error");
  far.on("error", () => far.destroy());
  ends.open(far, at.bytes.subarray(at.end + 4));
}

/** Open a tunnel to `target` through the host's proxy `up`. */
export function tunnelVia(
  target: Target,
  up: ProxyRoute,
  ends: TunnelEnds,
): void {
  const far = connect(up.port, up.host, () => {
    far.write(connectRequest(target, up));
  });
  const read =
    (sofar: Readonly<Buffer>) =>
    (chunk: Readonly<Buffer>): void => {
      const bytes = Buffer.concat([sofar, chunk]);
      const end = bytes.indexOf("\r\n\r\n");
      if (end < 0) far.once("data", read(bytes));
      else answered(far, { up, bytes, end }, ends);
    };
  far.once("data", read(Buffer.alloc(0)));
  far.once("error", (e: Readonly<NodeJS.ErrnoException>) => {
    ends.fail(failure(up, `: ${errorText(e)}`));
  });
}

/**
 * Where a plain-HTTP relay sends `u`: through the host's proxy with the
 * absolute URI on the request line (as proxies expect), or to the target.
 */
export function relayOptions(
  u: Readonly<URL>,
  route: UpstreamRoute,
  headers: Readonly<IncomingHttpHeaders>,
): Readonly<RequestOptions> {
  if (route.kind === "direct")
    return {
      host: u.hostname,
      port: Number(u.port) || 80,
      path: `${u.pathname}${u.search}`,
      headers,
    };
  const auth =
    route.authorization === undefined
      ? {}
      : { "proxy-authorization": route.authorization };
  return {
    host: route.host,
    port: route.port,
    path: u.href,
    headers: { ...headers, ...auth },
  };
}

/** The hop a failed relay names. */
export function relayFailure(
  route: UpstreamRoute,
  e: Readonly<NodeJS.ErrnoException>,
): EgressFailure {
  return route.kind === "proxy"
    ? failure(route, `: ${errorText(e)}`)
    : { hop: "target", detail: errorText(e) };
}
/* v8 ignore stop */
