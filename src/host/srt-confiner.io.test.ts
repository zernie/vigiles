/**
 * The srt confiner end to end on this machine: a command runs confined, its
 * writes and exit come back, a backend failure is never a command result, and
 * with a proxy every proxied request reaches the proxy and is reported.
 */
import { createServer, type Server } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

import type { ConfinedEgress } from "../core/confine.js";
import { makeTmpDir } from "../core/tmp-root.js";
import { srtConfiner, type SrtConfinerDeps } from "./srt-confiner.io.js";
import { locateSrt } from "./srt.io.js";

const where = locateSrt();
const cli = where.kind === "found" ? where.cli : "";

/** An in-process recording proxy that refuses everything; async runs only. */
function recordingProxy(): Promise<{
  readonly server: Server;
  readonly port: number;
  readonly seen: ConfinedEgress[];
}> {
  const seen: ConfinedEgress[] = [];
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/");
    seen.push({ host: u.hostname, port: Number(u.port || 80), ts: Date.now() });
    res.writeHead(403).end();
  });
  server.on("connect", (req, sock) => {
    const [host = "", port = "0"] = (req.url ?? "").split(":");
    seen.push({ host, port: Number(port), ts: Date.now() });
    sock.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        server,
        port: typeof addr === "object" && addr ? addr.port : 0,
        seen,
      });
    });
  });
}

function deps(over: Partial<SrtConfinerDeps> = {}): SrtConfinerDeps {
  return {
    cli,
    path: process.env.PATH ?? "",
    realHome: makeTmpDir("confine-home"),
    startProxy: () => {
      throw new Error("no proxy expected");
    },
    ...over,
  };
}

describe.skipIf(where.kind !== "found")("srtConfiner", () => {
  test("runs a command confined: exit, stdin, writes, no host env", () => {
    const c = srtConfiner(deps());
    if (c.kind !== "usable") throw new Error("expected usable");
    const cwd = makeTmpDir("confine-cwd");
    process.env.VIG_CONFINE_CANARY = "leak";
    const r = c.runSync({
      command: 'cat > got.txt; echo "[$VIG_CONFINE_CANARY]"; exit 5',
      stdin: "IN",
      cwd,
      env: {},
      network: { kind: "none" },
      secretHomePaths: [],
      timeoutMs: 30_000,
    });
    delete process.env.VIG_CONFINE_CANARY;
    // Guards: the exit, the write record and the env wall all come back through the port.
    expect(r, r.launched ? "" : r.stderr).toMatchObject({
      launched: true,
      status: 5,
      stdout: "[]\n",
      filesWritten: ["got.txt"],
      egress: [],
    });
  });

  test("a backend that never launches the command is not a command result", () => {
    const io = makeTmpDir("confine-fake");
    const fake = join(io, "fake-cli.js");
    writeFileSync(fake, "console.error('srt: boom'); process.exit(1);");
    const c = srtConfiner(deps({ cli: fake }));
    if (c.kind !== "usable") throw new Error("expected usable");
    const cwd = join(io, "work");
    mkdirSync(cwd);
    const r = c.runSync({
      command: "true",
      stdin: "",
      cwd,
      env: {},
      network: { kind: "none" },
      secretHomePaths: [],
      timeoutMs: 10_000,
    });
    // Guards: srt's own exit 1 must not read as "the hook exited 1".
    expect(r).toEqual({ launched: false, stderr: "srt: boom\n" });
  });
});

describe.skipIf(where.kind !== "found")("srtConfiner network", () => {
  test("record: proxied requests reach vigiles's proxy and come back as egress", async () => {
    const proxy = await recordingProxy();
    const stopped: string[] = [];
    const c = srtConfiner(
      deps({
        startProxy: ({ allow }) => {
          // Guards: `record` starts the proxy with an empty allow list.
          expect(allow).toEqual([]);
          return {
            port: proxy.port,
            attempts: () => proxy.seen,
            stop: () => stopped.push("stop"),
          };
        },
      }),
    );
    if (c.kind !== "usable") throw new Error("expected usable");
    const r = await c.run({
      command:
        "curl -s -o /dev/null -w '%{http_code} ' http://example.com/x; " +
        "curl -s -o /dev/null https://api.github.com/; true",
      stdin: "",
      cwd: makeTmpDir("confine-net"),
      env: {},
      network: { kind: "record" },
      secretHomePaths: [],
      timeoutMs: 30_000,
    });
    proxy.server.close();
    expect(r.launched && r.stdout, r.launched ? "" : r.stderr).toBe("403 ");
    expect(
      r.launched && r.egress.map((e) => `${e.host}:${String(e.port)}`),
    ).toEqual(["example.com:80", "api.github.com:443"]);
    expect(stopped).toEqual(["stop"]);
  });
});

describe.skipIf(where.kind !== "found")("srtConfiner secrets", () => {
  test("a credential store the request names is unreadable; its neighbour is not", () => {
    const realHome = makeTmpDir("confine-secret-home");
    mkdirSync(join(realHome, ".acme"), { recursive: true });
    writeFileSync(join(realHome, ".acme", "auth.json"), "SECRET-CANARY");
    writeFileSync(join(realHome, ".acme", "config.toml"), "VISIBLE-CANARY");
    const c = srtConfiner(deps({ realHome }));
    if (c.kind !== "usable") throw new Error("expected usable");
    const r = c.runSync({
      command: `cat "${join(realHome, ".acme", "config.toml")}"; cat "${join(realHome, ".acme", "auth.json")}"; true`,
      stdin: "",
      env: {},
      network: { kind: "none" },
      secretHomePaths: [".acme/auth.json"],
      timeoutMs: 30_000,
    });
    const out = r.launched ? r.stdout : r.stderr;
    // Guards: the named file is denied, and the read beside it shows the
    // command ran and the path was right (a deny that hid everything, or a
    // command that never ran, would also print no secret).
    expect(out).toContain("VISIBLE-CANARY");
    expect(out).not.toContain("SECRET-CANARY");
  });
});

describe.skipIf(where.kind !== "found")("srtConfiner environment", () => {
  test("the command gets a writable TMPDIR and no no_proxy", () => {
    const c = srtConfiner(deps());
    if (c.kind !== "usable") throw new Error("expected usable");
    const r = c.runSync({
      command:
        'touch "$TMPDIR/ok" && printf "%s,%s" "${no_proxy-unset}" "${NO_PROXY-unset}"',
      stdin: "",
      env: {},
      network: { kind: "none" },
      secretHomePaths: [],
      timeoutMs: 30_000,
    });
    // Guards: srt's read-only TMPDIR and its loopback no_proxy are undone, so an
    // agent can write temp files and every request reaches vigiles's proxy.
    expect(r, r.launched ? "" : r.stderr).toMatchObject({
      launched: true,
      status: 0,
      stdout: "unset,unset",
    });
  });
});
