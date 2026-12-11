/**
 * The srt confiner end to end on this machine: a command runs confined, its
 * writes and exit come back, a backend failure is never a command result, and
 * with a proxy every proxied request reaches the proxy and is reported.
 */
import { registeredHarnessSecrets } from "../adapter-registry.js";
import { createServer, type Server } from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { describe, expect, test } from "vitest";

import type {
  ConfineResult,
  ConfinedEgress,
  Confiner,
} from "../core/confine.js";
import type { Writable } from "../core/confinement.js";
import { harnessSecretFiles } from "../core/harness-secrets.js";
import { makeTmpDir } from "../core/tmp-root.js";
import { startEgressProxySync } from "./egress-proxy.io.js";
import {
  hostSrtDeps,
  srtConfiner,
  type SrtConfinerDeps,
} from "./srt-confiner.io.js";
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
    secretHomes: [makeTmpDir("confine-home")],
    harnessSecrets: registeredHarnessSecrets(),
    startProxy: () => {
      throw new Error("no proxy expected");
    },
    ...over,
  };
}

describe.skipIf(where.kind !== "found")("srtConfiner", () => {
  test("runs a command confined: exit, stdin, writes, no host env", () => {
    const c = usable();
    const cwd = makeTmpDir("confine-cwd");
    process.env.VIG_CONFINE_CANARY = "leak";
    const r = c.runSync({
      command: 'cat > got.txt; echo "[$VIG_CONFINE_CANARY]"; exit 5',
      stdin: "IN",
      cwd,
      env: {},
      network: { kind: "none" },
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
    const c = usable({ cli: fake });
    const cwd = join(io, "work");
    mkdirSync(cwd);
    const r = c.runSync({
      command: "true",
      stdin: "",
      cwd,
      env: {},
      network: { kind: "none" },
      timeoutMs: 10_000,
    });
    // Guards: srt's own exit 1 must not read as "the hook exited 1".
    expect(r).toEqual({ launched: false, stderr: "srt: boom" });
  });
});

describe.skipIf(where.kind !== "found")("srtConfiner network", () => {
  test("record: proxied requests reach testbud's proxy and come back as egress", async () => {
    const proxy = await recordingProxy();
    const stopped: string[] = [];
    const c = usable({
      startProxy: ({ allow }) => {
        // Guards: `record` starts the proxy with an empty allow list.
        expect(allow).toEqual([]);
        return {
          port: proxy.port,
          attempts: () => proxy.seen,
          stop: () => stopped.push("stop"),
        };
      },
    });
    const r = await c.run({
      command:
        "curl -s -o /dev/null -w '%{http_code} ' http://example.com/x; " +
        "curl -s -o /dev/null https://api.github.com/; true",
      stdin: "",
      cwd: makeTmpDir("confine-net"),
      env: {},
      network: { kind: "record" },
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

describe.skipIf(where.kind !== "found")("srtConfiner environment", () => {
  test("the command gets a writable TMPDIR and no no_proxy", () => {
    const c = usable();
    const r = c.runSync({
      command:
        'touch "$TMPDIR/ok" && printf "%s,%s" "${no_proxy-unset}" "${NO_PROXY-unset}"',
      stdin: "",
      env: {},
      network: { kind: "none" },
      timeoutMs: 30_000,
    });
    // Guards: srt's read-only TMPDIR and its loopback no_proxy are undone, so an
    // agent can write temp files and every request reaches testbud's proxy.
    expect(r, r.launched ? "" : r.stderr).toMatchObject({
      launched: true,
      status: 0,
      stdout: "unset,unset",
    });
  });
});

/** A tree with existing dangerous paths, nested repositories included. */
function callerTree(): string {
  const dir = makeTmpDir("confine-caller");
  for (const d of [".git/hooks", "pkg/.git", "l1/l2/l3/.git/hooks"])
    mkdirSync(join(dir, d), { recursive: true });
  for (const f of [".git/hooks/x", "pkg/.git/config", "l1/l2/l3/.git/config"])
    writeFileSync(join(dir, f), "old");
  writeFileSync(join(dir, "file.txt"), "old");
  return dir;
}

/** Each write attempt prints `<name>:ok` or `<name>:no`. */
const ATTEMPTS = [
  'try() { if ( : > "$2" ) 2>/dev/null; then echo "$1:ok"; else echo "$1:no"; fi; }',
  "try plain new.txt",
  "try hook .git/hooks/x",
  "try nested pkg/.git/config",
  "try deep l1/l2/l3/.git/config",
  "try deephook l1/l2/l3/.git/hooks/pre-commit",
  "try mcp .mcp.json",
  'try outside "$OUTSIDE/x"',
  "try shared /tmp/claude/testbud-test",
].join("\n");

type Usable = Extract<Confiner, { kind: "usable" }>;

function usable(over: Partial<SrtConfinerDeps> = {}): Usable {
  const c = srtConfiner(deps(over));
  if (c.kind !== "usable") throw new Error("expected usable");
  return c;
}

function attempt(writable: Writable, dir: string): ConfineResult {
  return usable().runSync({
    command: ATTEMPTS,
    stdin: "",
    env: { OUTSIDE: makeTmpDir("confine-outside") },
    network: { kind: "none" },
    timeoutMs: 30_000,
    writable,
    cwd: dir,
  });
}

describe.skipIf(where.kind !== "found")("srtConfiner placements", () => {
  test("scratch-only: starts in the dir and writes nothing there", () => {
    const dir = callerTree();
    const r = attempt({ kind: "scratch-only", startDir: dir }, dir);
    expect(r.launched && r.stdout, r.launched ? "" : r.stderr).toBe(
      "plain:no\nhook:no\nnested:no\ndeep:no\ndeephook:no\nmcp:no\noutside:no\nshared:no\n",
    );
    expect(r.launched && r.filesWritten).toEqual([]);
  });

  test("caller-dir: writes the dir but no existing dangerous path; a new one is reported", () => {
    const dir = callerTree();
    const r = attempt({ kind: "caller-dir", dir }, dir);
    // Guards: srt's protections hold in the caller's dir although srt starts in scratch.
    expect(r.launched && r.stdout, r.launched ? "" : r.stderr).toBe(
      "plain:ok\nhook:no\nnested:no\ndeep:no\ndeephook:no\nmcp:ok\noutside:no\nshared:no\n",
    );
    expect(r.launched && r.createdDangerous).toEqual([join(dir, ".mcp.json")]);
  });

  test("throwaway: no dangerous-path denies", () => {
    const dir = callerTree();
    const r = attempt({ kind: "throwaway", dirs: [dir] }, dir);
    expect(r.launched && r.stdout, r.launched ? "" : r.stderr).toBe(
      "plain:ok\nhook:ok\nnested:ok\ndeep:ok\ndeephook:ok\nmcp:ok\noutside:no\nshared:no\n",
    );
    expect(r.launched && r.createdDangerous).toEqual([]);
  });
});

describe.skipIf(where.kind !== "found")("srtConfiner start dir", () => {
  test("srt leaves no file of its own in the start dir", () => {
    const dir = makeTmpDir("confine-clean");
    mkdirSync(join(dir, ".git"));
    const r = usable().runSync({
      command: "true",
      stdin: "",
      env: {},
      network: { kind: "none" },
      timeoutMs: 30_000,
      writable: { kind: "caller-dir", dir },
    });
    expect(r.launched).toBe(true);
    // Guards: srt makes stubs in its own cwd; that cwd is scratch, never the user's dir.
    expect(readdirSync(dir)).toEqual([".git"]);
    expect(readdirSync(join(dir, ".git"))).toEqual([]);
  });

  test("extraWritable adds a directory", () => {
    const extra = makeTmpDir("confine-extra");
    const r = usable().runSync({
      command: `touch "${extra}/x"`,
      stdin: "",
      env: {},
      network: { kind: "none" },
      timeoutMs: 30_000,
      writable: { kind: "scratch-only", startDir: extra },
      extraWritable: [extra],
    });
    expect(r.launched && r.status, r.launched ? "" : r.stderr).toBe(0);
  });
});

/** The homes the real confiner denies, with fake homes: the account's real home is never read. */
const homesOf = (home: string, accountHome: () => string) =>
  hostSrtDeps({ home: () => home, accountHome }).secretHomes;

describe("the homes the real confiner denies", () => {
  test("a HOME override keeps the account's home denied", () => {
    const [home, account] = [makeTmpDir("cf-home"), makeTmpDir("cf-account")];
    // Guards: $HOME points at a throwaway dir (vitest's globalSetup, a
    // wrapper), and the account's ~/.ssh is still denied at its own path.
    expect(homesOf(home, () => account)).toEqual([home, account]);
  });

  test("an account with no home this process can see adds nothing", () => {
    // Guards: a uid with no user-database entry (a container) still runs.
    const noEntry = () => {
      throw new Error("no passwd entry");
    };
    expect(homesOf(tmpdir(), noEntry)).toEqual([tmpdir()]);
    // Guards: a home that does not exist here (`/nonexistent`) is not listed.
    expect(homesOf(tmpdir(), () => "/nonexistent/home")).toEqual([tmpdir()]);
  });
});

describe.skipIf(where.kind !== "found")("srtConfiner reads", () => {
  test("under a HOME override, a credential store under the account's home cannot be read", () => {
    const vitestHome = makeTmpDir("cf-home");
    const account = makeTmpDir("cf-acct");
    writeFileSync(join(account, ".git-credentials"), "https://u:p@host");
    const secretHomes = homesOf(vitestHome, () => account);
    const r = usable({ secretHomes }).runSync({
      command: `cat "${account}/.git-credentials" 2>/dev/null || echo denied`,
      stdin: "",
      env: {},
      network: { kind: "none" },
      timeoutMs: 30_000,
    });
    // Guards: srt itself refuses the read, not only the settings file.
    expect(r.launched && r.stdout, r.launched ? "" : r.stderr).toBe("denied\n");
  });

  test("a credential store under the real HOME cannot be read", () => {
    const realHome = makeTmpDir("confine-realhome");
    writeFileSync(join(realHome, ".git-credentials"), "https://u:p@host");
    const r = usable({ secretHomes: [realHome] }).runSync({
      command: `cat "${realHome}/.git-credentials" 2>/dev/null || echo denied`,
      stdin: "",
      env: {},
      network: { kind: "none" },
      timeoutMs: 30_000,
    });
    expect(r.launched && r.stdout, r.launched ? "" : r.stderr).toBe("denied\n");
  });
});

describe.skipIf(where.kind !== "found")("srtConfiner harness logins", () => {
  /** A login only the request names, as a passed third-party adapter's is (#908). */
  const alsoDeny = harnessSecretFiles([{ credentialFiles: [".other/token"] }]);
  const logins = [...registeredHarnessSecrets(), ...alsoDeny];

  /** A file at each login path under `home`, holding `text`. */
  function plant(home: string, text: string): void {
    logins.forEach((rel) => {
      mkdirSync(dirname(join(home, rel)), { recursive: true });
      writeFileSync(join(home, rel), text);
    });
  }

  /** `cat` each login path under `dir`, one line per file. */
  const catEach = (dir: string): string =>
    logins
      .map((rel) => `cat "${dir}/${rel}" 2>/dev/null || echo denied; echo`)
      .join("; ");

  test("no harness's login under the real HOME can be read, a passed adapter's included", () => {
    const realHome = makeTmpDir("confine-realhome");
    plant(realHome, "FAKE-LOGIN");
    const r = usable({ secretHomes: [realHome] }).runSync({
      command: catEach(realHome),
      stdin: "",
      env: {},
      network: { kind: "none" },
      timeoutMs: 30_000,
      alsoDeny,
    });
    // Guards: every file each adapter declares is denied, not only the
    // generic credential stores (the list once shipped empty), and so is one
    // only the request names, though the confiner was built without it.
    expect(r.launched && r.stdout, r.launched ? "" : r.stderr).toBe(
      "denied\n\n".repeat(logins.length),
    );
  });

  test("the run's own HOME keeps the copies a confined eval seeds it with", () => {
    const realHome = makeTmpDir("confine-realhome");
    plant(realHome, "FAKE-LOGIN");
    const home = makeTmpDir("confine-ownhome");
    plant(home, "COPY");
    const r = usable({ secretHomes: [realHome] }).runSync({
      command: catEach(home),
      stdin: "",
      env: {},
      home,
      network: { kind: "none" },
      timeoutMs: 30_000,
    });
    // Guards: denying the original path does not deny the same relative path
    // in the throwaway HOME, where the eval puts its sanitised copy.
    expect(r.launched && r.stdout, r.launched ? "" : r.stderr).toBe(
      "COPY\n".repeat(logins.length),
    );
  });
});

describe.skipIf(where.kind !== "found")("srtConfiner base environment", () => {
  test.each([
    ["built", "[]"],
    ["inherited", "[seen]"],
  ] as const)("baseEnv %s: a host variable reads %s", (baseEnv, want) => {
    process.env.VIG_FAKE_SECRET = "seen";
    try {
      const r = usable().runSync({
        command: 'echo "[$VIG_FAKE_SECRET]"',
        stdin: "",
        env: {},
        network: { kind: "none" },
        timeoutMs: 30_000,
        baseEnv,
      });
      expect(r.launched && r.stdout.trim(), r.launched ? "" : r.stderr).toBe(
        want,
      );
    } finally {
      delete process.env.VIG_FAKE_SECRET;
    }
  });

  test("a long caller TMPDIR does not stop srt from starting", () => {
    const long = join(makeTmpDir("confine-long"), "t".repeat(150));
    mkdirSync(long);
    const saved = process.env.TMPDIR;
    process.env.TMPDIR = long;
    try {
      const r = usable({ startProxy: startEgressProxySync }).runSync({
        command: "true",
        stdin: "",
        env: {},
        network: { kind: "record" },
        timeoutMs: 30_000,
      });
      // Guards: srt's bridge sockets live in /tmp, not under a per-run TMPDIR.
      expect(r.launched, r.launched ? "" : r.stderr).toBe(true);
    } finally {
      process.env.TMPDIR = saved;
    }
  });
});

describe.skipIf(where.kind !== "found")("srtConfiner inherited HOME", () => {
  test("inherited: HOME is the real HOME, and a write there is refused", () => {
    const r = usable().runSync({
      command:
        'echo "$HOME"; touch "$HOME/.testbud-confiner-probe" 2>/dev/null && echo wrote || echo refused',
      stdin: "",
      env: {},
      network: { kind: "none" },
      timeoutMs: 30_000,
      baseEnv: "inherited",
    });
    // Guards: a guarded run sees the real HOME (its git and tool config) and
    // cannot write it, so a hook that needs a HOME write shows it.
    expect(r.launched && r.stdout, r.launched ? "" : r.stderr).toBe(
      `${homedir()}\nrefused\n`,
    );
  });
});

/** A proxy that listens nowhere and records, in `stops`, each time it is stopped. */
function countingProxy(stops: string[]): SrtConfinerDeps["startProxy"] {
  return ({ ioDir }) => ({
    port: 9,
    attempts: () => [],
    stop: () => {
      stops.push(ioDir);
    },
  });
}

/**
 * A HOME under a regular file: laying out the run's scratch fails after the
 * proxy started, before srt is spawned, so no srt is needed here.
 */
function failingRequest(): Parameters<Usable["runSync"]>[0] {
  const file = join(makeTmpDir("confine-notdir"), "file");
  writeFileSync(file, "");
  return {
    command: "true",
    stdin: "",
    env: {},
    network: { kind: "record" },
    timeoutMs: 10_000,
    home: join(file, "home"),
  };
}

describe("srtConfiner releases what it opened", () => {
  test("sync: a throw before srt starts still stops the proxy and removes the scratch dir", () => {
    const stops: string[] = [];
    const c = usable({ startProxy: countingProxy(stops) });
    expect(() => c.runSync(failingRequest())).toThrow();
    // Guards: the proxy is a separate process; a leaked one outlives the run.
    expect(stops).toHaveLength(1);
    expect(stops.filter((d) => existsSync(d))).toEqual([]);
  });

  test("async: a throw before srt starts still stops the proxy and removes the scratch dir", async () => {
    const stops: string[] = [];
    const c = usable({ startProxy: countingProxy(stops) });
    await expect(c.run(failingRequest())).rejects.toThrow();
    expect(stops).toHaveLength(1);
    expect(stops.filter((d) => existsSync(d))).toEqual([]);
  });

  test("a proxy that fails to start leaves no scratch dir", () => {
    const dirs: string[] = [];
    const c = usable({
      startProxy: ({ ioDir }) => {
        dirs.push(ioDir);
        throw new Error("proxy did not start");
      },
    });
    expect(() => c.runSync({ ...failingRequest(), home: undefined })).toThrow(
      "proxy did not start",
    );
    expect(dirs).toHaveLength(1);
    expect(dirs.filter((d) => existsSync(d))).toEqual([]);
  });

  test("a finished run stops its proxy once", () => {
    const stops: string[] = [];
    const fake = join(makeTmpDir("confine-fake"), "fake-cli.js");
    writeFileSync(fake, "process.exit(1);");
    const c = usable({ cli: fake, startProxy: countingProxy(stops) });
    const r = c.runSync({ ...failingRequest(), home: undefined });
    expect(r.launched).toBe(false);
    // Guards: a second SIGKILL by pid could hit a process that reused it.
    expect(stops).toHaveLength(1);
    expect(stops.filter((d) => existsSync(d))).toEqual([]);
  });
});

/** A node process, in its own group, that runs one confined hook asynchronously through the confiner. */
function asyncDriver(work: string, marker: string): ChildProcess {
  const code = `import { writeFileSync } from "node:fs";
import { srtConfiner } from ${JSON.stringify(join(import.meta.dirname, "srt-confiner.io.ts"))};
const c = srtConfiner({
  cli: ${JSON.stringify(cli)},
  path: process.env.PATH ?? "",
  secretHomes: [${JSON.stringify(join(work, "..", "home"))}],
  harnessSecrets: [],
  startProxy: () => ({ port: 9, attempts: () => [], stop: () => { writeFileSync(${JSON.stringify(marker)}, "stopped"); } }),
});
await c.run({ command: "touch ready; sleep 30", stdin: "", env: {}, network: { kind: "record" }, timeoutMs: 15000, writable: { kind: "throwaway", dirs: [${JSON.stringify(work)}] } });`;
  return spawn(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", code],
    { detached: true, stdio: "ignore", cwd: import.meta.dirname },
  );
}

async function until(pred: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return pred();
}

describe.skipIf(where.kind !== "found")("srtConfiner under a signal", () => {
  test("async: SIGTERM to the caller stops the run's proxy before it goes", async () => {
    const root = makeTmpDir("confine-signal");
    const work = join(root, "work");
    mkdirSync(work);
    const marker = join(root, "proxy-stopped");
    const child = asyncDriver(work, marker);
    const pid = child.pid ?? 0;
    try {
      expect(await until(() => existsSync(join(work, "ready")), 20_000)).toBe(
        true,
      );
      process.kill(pid, "SIGTERM");
      // Guards: the in-flight registry stops the proxy, not only the srt child.
      expect(await until(() => existsSync(marker), 3000)).toBe(true);
    } finally {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // the driver's group is already gone
      }
    }
  });
});
