/**
 * The machine side of `src/quickstart.e2e.test.ts`: a registry on 127.0.0.1 that serves the
 * packed tarball as the only `testbud`, a command run that records instead of throwing, a pty
 * that answers every question with Enter, and a PATH without one tool. Every function reports
 * what happened and leaves the verdict to the test. Test support only: no entry exports it.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { delimiter, join } from "node:path";
import { text } from "node:stream/consumers";
import { Schema } from "effect";
import { uniqueBy } from "remeda";

/** Where every package but the served one comes from. */
const UPSTREAM = "https://registry.npmjs.org";

/** The fields of a package.json the registry and the test read. */
const Manifest = Schema.Struct({ name: Schema.String, version: Schema.String });
const AnyObject = Schema.Record(Schema.String, Schema.Unknown);

/** A package.json: name and version checked, every field kept as it is. */
export interface PackageManifest {
  readonly name: string;
  readonly version: string;
  readonly raw: Readonly<Record<string, unknown>>;
}

/** The package.json at `path`, parsed once. */
export function readManifest(path: string): PackageManifest {
  const raw = Schema.decodeUnknownSync(AnyObject)(
    JSON.parse(readFileSync(path, "utf-8")),
  );
  return { ...Schema.decodeUnknownSync(Manifest)(raw), raw };
}

/** A running registry: its URL (with the trailing slash npm expects) and how to stop it. */
export interface Registry {
  readonly url: string;
  readonly close: () => void;
}

function portOf(server: Readonly<Server>): number {
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("the registry is not listening on a TCP port");
  return address.port;
}

/** The packument that names the tarball's bytes as the only version, at `tarball`. */
function packument(
  manifest: PackageManifest,
  tarball: string,
  bytes: Readonly<Buffer>,
): string {
  const integrity = createHash("sha512").update(bytes).digest("base64");
  const dist = { tarball, integrity: `sha512-${integrity}` };
  return JSON.stringify({
    name: manifest.name,
    "dist-tags": { latest: manifest.version },
    versions: { [manifest.version]: { ...manifest.raw, dist } },
  });
}

/**
 * Serve `tgz` (whose package.json is at `manifestPath`) as the only version of its package, at
 * `latest`; redirect every other request to the public registry, which npm follows. So `npx`,
 * an `npm install <name>@latest` and a lockfile written against it all get this tarball.
 */
export function serveTarball(
  tgz: string,
  manifestPath: string,
): Promise<Registry> {
  const bytes = readFileSync(tgz);
  const manifest = readManifest(manifestPath);
  const file = `/${manifest.name}/-/${manifest.name}-${manifest.version}.tgz`;
  const server = createServer((req, res) => {
    const base = `http://127.0.0.1:${String(portOf(server))}`;
    const url = req.url ?? "/";
    if (url === `/${manifest.name}`)
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(packument(manifest, `${base}${file}`, bytes));
    else if (url === file)
      res
        .writeHead(200, { "content-type": "application/octet-stream" })
        .end(bytes);
    else res.writeHead(302, { location: `${UPSTREAM}${url}` }).end();
  });
  return listening(server);
}

/** `server`, listening on a free port of 127.0.0.1. */
async function listening(server: Readonly<Server>): Promise<Registry> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${String(portOf(server))}/`;
  return { url, close: () => server.close() };
}

/** How one command ended and everything it printed (its stdout, then its stderr). */
export interface Ran {
  readonly argv: readonly string[];
  /** The exit code; null when it could not start or was killed (its timeout). */
  readonly status: number | null;
  /** Its stdout alone: what a `--json` caller parses. */
  readonly stdout: string;
  readonly out: string;
}

/** Where and how long one command runs. */
export interface RunAt {
  readonly cwd: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly timeoutMs: number;
}

/** The exit code once the child closed; null when it failed to start or a signal ended it. */
const exitOf = (child: Readonly<ChildProcess>): Promise<number | null> =>
  once(child, "close").then(
    ([code]: readonly unknown[]) => (typeof code === "number" ? code : null),
    () => null,
  );

/** Run `argv` with stdin closed, killed after its timeout; never throws. */
export async function runAsync(
  argv: readonly string[],
  at: RunAt,
): Promise<Ran> {
  const [cmd = "", ...args] = argv;
  const child = spawn(cmd, args, {
    cwd: at.cwd,
    env: at.env,
    timeout: at.timeoutMs,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const [stdout, stderr, status] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    exitOf(child),
  ]);
  return { argv, status, stdout, out: `${stdout}${stderr}` };
}

/**
 * The pty driver: runs its argv at a terminal, copies what it prints, and presses Enter whenever
 * the output stops at a `[y/N]` or `(y)` question, so it takes every default. A question of any
 * other shape is never answered: the command runs into its timeout and fails with its transcript.
 * Python because its standard library has a pty on Linux and macOS alike; Node's has none.
 */
const PTY_DRIVER = String.raw`
import os, pty, re, select, sys
ANSI = re.compile(rb"\x1b\[[0-9;?]*[A-Za-z]")
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
seen = b""
while True:
    try:
        ready, _, _ = select.select([fd], [], [], 0.2)
        data = os.read(fd, 65536) if ready else None
    except OSError:
        break
    if data == b"":
        break
    if data:
        sys.stdout.buffer.write(data)
        sys.stdout.flush()
        seen += data
        if ANSI.sub(b"", seen).rstrip().endswith((b"[y/N]", b"(y)")):
            os.write(fd, b"\r")
            seen = b""
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
`;

/** `argv` run at a terminal that presses Enter at every question (needs python3 on PATH). */
export const atTerminal = (argv: readonly string[]): readonly string[] => [
  "python3",
  "-I",
  "-c",
  PTY_DRIVER,
  ...argv,
];

/** `argv` as the user typed it: without the pty driver around it. */
export const typed = (argv: readonly string[]): string =>
  argv.filter((a) => a !== PTY_DRIVER).join(" ");

/**
 * Links in `dir` to everything on PATH except `hidden`, and `dir` back, to use as a PATH: a
 * machine with the tool installed then looks like one without it, to a lookup by PATH.
 */
export function pathWithout(dir: string, hidden: string): string {
  mkdirSync(dir);
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(existsSync);
  // The first PATH entry of a name wins, as in a shell lookup. Deduping by name, not by
  // existsSync on the link: existsSync follows a link, so a dangling one (a /bin entry
  // whose target is gone) reads as absent and the second link of that name throws EEXIST.
  uniqueBy(
    dirs.flatMap((d) => readdirSync(d).map((name) => ({ d, name }))),
    ({ name }) => name,
  )
    .filter(({ name }) => name !== hidden)
    .forEach(({ d, name }) => {
      symlinkSync(join(d, name), join(dir, name));
    });
  return dir;
}
