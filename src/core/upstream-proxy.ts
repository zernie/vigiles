/**
 * Which proxy the egress proxy forwards an allowed request through: the host's
 * own `HTTPS_PROXY` / `HTTP_PROXY`, honouring `NO_PROXY`, the way curl and
 * Node's `NODE_USE_ENV_PROXY` read them. Without this a sandboxed run on a
 * machine that reaches the internet only through a corporate proxy could not
 * reach its model at all: the egress proxy would dial the target directly.
 *
 * Pure: the env is an argument. The credentials of a proxy URL become a
 * `Proxy-Authorization` header and never appear in `display`, which is the
 * only text that reaches a log or a message.
 */

/** Where one request goes next. */
export type UpstreamRoute =
  | { readonly kind: "direct" }
  | {
      readonly kind: "proxy";
      readonly host: string;
      readonly port: number;
      /** The `Proxy-Authorization` header value, when the proxy URL carries credentials. */
      readonly authorization?: string;
      /** `host:port` of the proxy, without credentials: what a message may name. */
      readonly display: string;
    };

/** A request the egress proxy forwards: a CONNECT tunnel or a plain-HTTP relay. */
export interface UpstreamTarget {
  readonly host: string;
  readonly port: number;
  /** `connect` uses the HTTPS proxy variables, `http` the HTTP ones. */
  readonly via: "connect" | "http";
}

type Env = Readonly<Record<string, string | undefined>>;

/** The first set, non-empty variable of `names`, lowercase first as curl reads them. */
function firstSet(env: Env, names: readonly string[]): string | undefined {
  return names.map((n) => env[n]).find((v) => v !== undefined && v !== "");
}

const PROXY_VARS = {
  connect: ["https_proxy", "HTTPS_PROXY"],
  http: ["http_proxy", "HTTP_PROXY"],
} as const;

/** Where `target` goes: direct, or through the host's proxy for its kind. */
export function upstreamFor(target: UpstreamTarget, env: Env): UpstreamRoute {
  const raw = firstSet(env, PROXY_VARS[target.via]);
  if (raw === undefined) return { kind: "direct" };
  if (bypassed(target, firstSet(env, ["no_proxy", "NO_PROXY"]) ?? ""))
    return { kind: "direct" };
  return proxyRoute(raw);
}

function proxyRoute(raw: string): UpstreamRoute {
  const url = parseProxyUrl(raw);
  if (url === undefined) return { kind: "direct" };
  const port = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
  // An IPv6 literal is bracketed in a URL and bare on a socket.
  const host = url.hostname.startsWith("[")
    ? url.hostname.slice(1, -1)
    : url.hostname;
  const user = decodeURIComponent(url.username);
  const pair = user + ":" + decodeURIComponent(url.password);
  const authorization =
    user === "" ? undefined : `Basic ${Buffer.from(pair).toString("base64")}`;
  return {
    kind: "proxy",
    host,
    port,
    display: `${url.hostname}:${String(port)}`,
    ...(authorization === undefined ? {} : { authorization }),
  };
}

/** A proxy URL, with `http://` assumed when the scheme is left out, as curl does. */
function parseProxyUrl(raw: string): Readonly<URL> | undefined {
  const withScheme = raw.includes("://") ? raw : `http://${raw}`;
  try {
    const url = new URL(withScheme);
    return url.hostname === "" ? undefined : url;
  } catch {
    return undefined;
  }
}

/** Whether `NO_PROXY` sends `target` direct. */
export function bypassed(target: UpstreamTarget, noProxy: string): boolean {
  const host = target.host.toLowerCase();
  return noProxy
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e !== "")
    .some((entry) => matches(entry, host, target.port));
}

function matches(entry: string, host: string, port: number): boolean {
  if (entry === "*") return true;
  const [name, entryPort] = splitPort(entry);
  if (entryPort !== undefined && entryPort !== port) return false;
  return name.includes("/") ? inCidr(host, name) : inDomain(host, name);
}

/** `host` is `name` or under it; a leading `.` or `*.` on `name` means the same. */
function inDomain(host: string, name: string): boolean {
  const prefix = ["*.", "."].find((p) => name.startsWith(p)) ?? "";
  const bare = name.slice(prefix.length);
  return host === bare || host.endsWith(`.${bare}`);
}

/** `host:port` into its parts; an entry with no single port suffix keeps its text. */
function splitPort(entry: string): readonly [string, number | undefined] {
  const i = entry.lastIndexOf(":");
  const port = Number(entry.slice(i + 1));
  const single = i > 0 && entry.indexOf(":") === i;
  return single && Number.isInteger(port) && port > 0
    ? [entry.slice(0, i), port]
    : [entry, undefined];
}

/** IPv4 dotted quad as a 32-bit number, or undefined. */
function ipv4(text: string): number | undefined {
  const parts = text.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => !(p >= 0 && p <= 255)))
    return undefined;
  return parts.reduce((n, p) => n * 256 + p, 0);
}

function inCidr(host: string, cidr: string): boolean {
  const [base = "", bitsText = ""] = cidr.split("/");
  const ip = ipv4(host);
  const net = ipv4(base);
  const bits = Number(bitsText);
  if (ip === undefined || net === undefined || !(bits >= 0 && bits <= 32))
    return false;
  const size = 2 ** (32 - bits);
  return Math.floor(ip / size) === Math.floor(net / size);
}
