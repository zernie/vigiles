/**
 * Run sandbox scenarios (#1062, plan §7) and judge them: the effects half of the matrix.
 * What each scenario must observe is in `scenarios.ts`; this file only performs the steps
 * (pack the tarball, make a scratch consumer project, start containers, run the probe, count
 * processes) and prints what the judge said. The workflows call it with one flag.
 *
 *   npm run build
 *   node test/e2e/sandbox-scenarios/run-scenario.ts --suite stock
 *   node test/e2e/sandbox-scenarios/run-scenario.ts --scenario 5-fedora [--tarball x.tgz]
 *
 * 🔴 IT RUNS A HOOK THAT EXECUTES "rm -rf /". Off a GitHub-hosted runner it refuses unless you
 * pass --on-a-disposable-machine. Several scenarios also install packages with sudo and load
 * AppArmor profiles; that is what a GitHub-hosted runner is for.
 *
 * Exit 0 when every scenario passed, 1 when one failed, 2 on a usage error.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  DISTROS,
  judge,
  ProbeReport,
  mayRunScenarios,
  selectScenarios,
  type ScenarioId,
  type Step,
} from "./scenarios.ts";

const HERE = import.meta.dirname;
const REPO = resolve(HERE, "..", "..", "..");
const ON_LINUX = process.platform === "linux";

interface Ctx {
  /** The packed tarball, absolute. */
  readonly tarball: string;
  /** A scratch directory for this run's projects. */
  readonly work: string;
}

// ── processes ──────────────────────────────────────────────────────────────

/** Run a shell command; stdout and stderr come back together. */
function sh(
  name: string,
  cmd: string,
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Step {
  const r = spawnSync("sh", ["-c", cmd], {
    cwd: opts.cwd,
    env: { ...process.env, ...opts.env },
    encoding: "utf-8",
    timeout: opts.timeoutMs ?? 600000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  console.log(`  · ${name}: exit ${String(r.status)}`);
  return { name, exitCode: r.status, output };
}

/** A step that must succeed for the scenario to mean anything; throws otherwise. */
function must(
  name: string,
  cmd: string,
  opts: Parameters<typeof sh>[2] = {},
): void {
  const s = sh(name, cmd, opts);
  if (s.exitCode !== 0)
    throw new Error(`setup step ${name} failed:\n${s.output.slice(-3000)}`);
}

function q(s: string): string {
  return `'${s.replaceAll("'", "'\\''")}'`;
}

/** How many processes whose command line contains `needle` are alive. */
function countProcesses(needle: string): number {
  const r = spawnSync("pgrep", ["-f", needle], { encoding: "utf-8" });
  return r.stdout.split("\n").filter((l) => l.trim() !== "").length;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// ── the scratch consumer project ──────────────────────────────────────────

/** A consumer project with the probe and its fixtures; the tarball is not installed yet. */
function makeProject(ctx: Ctx, name: string): string {
  const dir = mkdtempSync(join(ctx.work, `${name}-`));
  // mkdtemp makes it 0700, and a container mounts it at /w still owned by the runner's
  // uid. srt's bubblewrap drops every capability and maps only the caller's uid, so a
  // container's root is "other" there and cannot reach /w/node_modules (apply-seccomp:
  // Permission denied). A real project directory is 0755.
  chmodSync(dir, 0o755);
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "sbx-scenario", private: true, type: "module" }),
  );
  cpSync(join(HERE, "probe.mjs"), join(dir, "probe.mjs"));
  cpSync(join(HERE, "scenario-fixtures"), join(dir, "scenario-fixtures"), {
    recursive: true,
  });
  cpSync(
    join(REPO, "test", "fixtures", "sandbox-guards"),
    join(dir, "sandbox-guards"),
    {
      recursive: true,
    },
  );
  return dir;
}

function installOnHost(dir: string, ctx: Ctx, extra = ""): void {
  must(
    "npm install tarball",
    `npm install --no-audit --no-fund ${q(ctx.tarball)} ${extra}`,
    {
      cwd: dir,
    },
  );
}

/** Read the probe's report, parsed once here. */
function readReport(path: string): ProbeReport | undefined {
  if (!existsSync(path)) return undefined;
  return ProbeReport.parse(JSON.parse(readFileSync(path, "utf-8")));
}

/** Run the probe on the host in `mode`. */
function probeOnHost(
  name: string,
  dir: string,
  mode: string,
  env: NodeJS.ProcessEnv = {},
): Step {
  const out = join(dir, `report-${name}.json`);
  const s = sh(name, "node probe.mjs", {
    cwd: dir,
    env: { ...disposable(), ...env, VIG_PROBE_MODE: mode, VIG_PROBE_OUT: out },
  });
  return { ...s, report: readReport(out) };
}

function disposable(): NodeJS.ProcessEnv {
  return { VIG_DISPOSABLE_MACHINE: "1" };
}

/** A module of the INSTALLED tarball, by its dist path (the cure table, the install recipe). */
async function installedModule(
  dir: string,
  distPath: string,
): Promise<Record<string, unknown>> {
  const file = join(dir, "node_modules", "vigiles", "dist", distPath);
  return (await import(pathToFileURL(file).href)) as Record<string, unknown>;
}

/** The install recipe `vigiles test` runs on a GitHub-hosted runner, from the tarball itself. */
async function githubHostedInstall(dir: string): Promise<readonly string[]> {
  const mod = await installedModule(dir, "core/ci-sandbox-setup.js");
  const cmds = mod["GITHUB_HOSTED_INSTALL"];
  if (!Array.isArray(cmds))
    throw new Error("the tarball has no GITHUB_HOSTED_INSTALL");
  return cmds.map(String);
}

/** The cure the tarball names for one missing piece. */
async function cureFor(
  dir: string,
  missing: unknown,
  release: unknown,
): Promise<readonly string[]> {
  const mod = await installedModule(dir, "core/sandbox-cure.js");
  const fn = mod["cureFor"];
  if (typeof fn !== "function") throw new Error("the tarball has no cureFor");
  const cmds: unknown = fn(missing, release);
  if (!Array.isArray(cmds)) throw new Error("cureFor returned no list");
  return cmds.map(String);
}

/** The claude-code version the tarball's dialect is validated against. */
async function validatedClaude(dir: string): Promise<string> {
  const mod = await installedModule(
    dir,
    "adapters/claude-code/dialect-drift.js",
  );
  const v = mod["VALIDATED_CC_VERSION"];
  if (typeof v !== "string")
    throw new Error("the tarball has no VALIDATED_CC_VERSION");
  return v;
}

// ── containers ────────────────────────────────────────────────────────────

/** A container kept alive with `sleep`, the project mounted at /w and the tarball at /pkg. */
class Container {
  readonly name: string;
  private readonly tarball: string;

  constructor(
    ctx: Ctx,
    image: string,
    dir: string,
    options: readonly string[] = [],
  ) {
    this.name = `sbx-${String(process.pid)}-${Math.random().toString(36).slice(2, 8)}`;
    this.tarball = basename(ctx.tarball);
    must(
      `start ${image}`,
      [
        "docker run -d --name",
        this.name,
        ...options,
        "-v",
        q(`${dir}:/w`),
        "-v",
        q(`${resolve(ctx.tarball, "..")}:/pkg:ro`),
        "-w /w",
        image,
        "sleep infinity",
      ].join(" "),
      { timeoutMs: 300000 },
    );
  }

  exec(
    name: string,
    cmd: string,
    env: Readonly<Record<string, string>> = {},
  ): Step {
    const flags = Object.entries(env).map(([k, v]) => `-e ${q(`${k}=${v}`)}`);
    return sh(
      name,
      `docker exec ${flags.join(" ")} ${this.name} sh -c ${q(cmd)}`,
    );
  }

  must(name: string, cmd: string): void {
    const s = this.exec(name, cmd);
    if (s.exitCode !== 0)
      throw new Error(`setup step ${name} failed:\n${s.output.slice(-3000)}`);
  }

  probe(
    name: string,
    dir: string,
    mode: string,
    env: Readonly<Record<string, string>> = {},
  ): Step {
    const s = this.exec(name, "node probe.mjs", {
      VIG_DISPOSABLE_MACHINE: "1",
      ...env,
      VIG_PROBE_MODE: mode,
      VIG_PROBE_OUT: `/w/report-${name}.json`,
    });
    return { ...s, report: readReport(join(dir, `report-${name}.json`)) };
  }

  installTarball(): void {
    this.must(
      "npm install tarball",
      `npm install --no-audit --no-fund /pkg/${this.tarball}`,
    );
  }

  stop(): void {
    sh(`remove ${this.name}`, `docker rm -f ${this.name}`);
  }
}

async function withContainer<T>(
  c: Container,
  fn: (c: Container) => Promise<T> | T,
): Promise<T> {
  try {
    return await fn(c);
  } finally {
    c.stop();
  }
}

// ── the scenarios ─────────────────────────────────────────────────────────

type Runner = (ctx: Ctx) => Promise<readonly Step[]>;

const BWRAP_CHECK = "command -v bwrap";

/** Point a harness file at the probe in one mode. */
function harnessFile(dir: string, file: string, mode: string): void {
  writeFileSync(
    join(dir, file),
    `process.env.VIG_PROBE_MODE ??= ${JSON.stringify(mode)};\nawait import("./probe.mjs");\n`,
  );
}

/** Ctrl-C through a real terminal: `script` gives the probe a pty, ^C goes down it. */
async function ctrlC(
  name: string,
  dir: string,
  mode: string,
  needle: string,
): Promise<Step> {
  const child = spawn("script", ["-qfec", "node probe.mjs", "/dev/null"], {
    cwd: dir,
    env: { ...process.env, ...disposable(), VIG_PROBE_MODE: mode },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (d: Buffer) => (output += d.toString()));
  child.stderr.on("data", (d: Buffer) => (output += d.toString()));
  const exited = new Promise<number | null>((r) =>
    child.once("exit", (code) => r(code)),
  );
  for (let i = 0; i < 120 && !output.includes("VIG_READY"); i++)
    await sleep(250);
  await sleep(1500);
  child.stdin.write("\x03");
  const code = await Promise.race([exited, sleep(15000).then(() => null)]);
  await sleep(1000);
  const left = countProcesses(needle) + countProcesses("^bwrap ");
  if (code === null) child.kill("SIGKILL");
  console.log(`  · ${name}: exit ${String(code)}, ${String(left)} left`);
  return { name, exitCode: code, output, facts: { left } };
}

/** SIGKILL the test runner mid-battery, wait past the deadline, count what is left. */
async function sigkillMidBattery(dir: string): Promise<Step> {
  writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
  must(
    "git init",
    "git init -q && git add . && git -c user.email=s@x -c user.name=s commit -qm init",
    { cwd: dir },
  );
  const child = spawn(process.execPath, ["probe.mjs"], {
    cwd: dir,
    env: { ...process.env, ...disposable(), VIG_PROBE_MODE: "hang-battery" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (d: Buffer) => (output += d.toString()));
  child.stderr.on("data", (d: Buffer) => (output += d.toString()));
  for (let i = 0; i < 120 && !output.includes("VIG_READY"); i++)
    await sleep(250);
  await sleep(1500);
  child.kill("SIGKILL");
  // The per-case timeout is 3 s; the deadline is that plus 1 s. Wait well past it.
  await sleep(10000);
  const left = countProcesses("sleep 3072") + countProcesses("^bwrap ");
  const porcelain = spawnSync("git", ["status", "--porcelain"], {
    cwd: dir,
    encoding: "utf-8",
  }).stdout.trim();
  console.log(
    `  · sigkill-battery: ${String(left)} left, porcelain ${JSON.stringify(porcelain)}`,
  );
  return {
    name: "sigkill-battery",
    exitCode: null,
    output,
    facts: { left, porcelain },
  };
}

const UBUNTU = { os: "linux", distro: "ubuntu", root: false } as const;

/**
 * A container shares the runner's kernel, so the runner's AppArmor restriction on user
 * namespaces reaches into it, `--privileged` included: srt's seccomp helper cannot make
 * its nested namespace there (`apply-seccomp: write /proc/self/setgroups`). vigiles names
 * that as `host-apparmor-userns`, whose cure is on the host, so a row that tests what a
 * CONTAINER lacks lifts it on the host first. Row 6, on its own runner, keeps it on.
 */
function liftHostUsernsRestriction(): void {
  must(
    "host: lift the AppArmor userns restriction",
    "sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0",
  );
}

async function installSandboxOnHost(dir: string): Promise<void> {
  for (const cmd of await githubHostedInstall(dir))
    must(`install: ${cmd}`, cmd);
}

const RUNNERS: Readonly<Record<ScenarioId, Runner>> = {
  // Stock runner, `vigiles test`: its preflight installs the sandbox, then the run is confined.
  "4a": async (ctx) => {
    const dir = makeProject(ctx, "4a");
    installOnHost(dir, ctx);
    harnessFile(dir, "sandbox.harness.mjs", "standard");
    const out = join(dir, "report-vigiles-test.json");
    const t = sh("vigiles-test", "npx vigiles test sandbox.harness.mjs", {
      cwd: dir,
      env: { ...disposable(), VIG_PROBE_OUT: out },
    });
    return [{ ...t, report: readReport(out) }, sh("bwrap-after", BWRAP_CHECK)];
  },
  // Stock runner, plain node (no `vigiles test`, so no preflight): notice and refusal.
  "4b": async (ctx) => {
    const dir = makeProject(ctx, "4b");
    installOnHost(dir, ctx);
    return [probeOnHost("probe", dir, "standard")];
  },
  // A self-hosted runner, simulated: notice once, nothing installed, the battery file fails.
  "4c": async (ctx) => {
    const dir = makeProject(ctx, "4c");
    installOnHost(dir, ctx);
    must(
      "install claude",
      `npm install --no-audit --no-fund @anthropic-ai/claude-code@${await validatedClaude(dir)}`,
      { cwd: dir },
    );
    harnessFile(dir, "mock.harness.mjs", "mock-model");
    harnessFile(dir, "battery.harness.mjs", "battery-only");
    const env = { ...disposable(), RUNNER_ENVIRONMENT: "self-hosted" };
    return [
      sh("bwrap-before", BWRAP_CHECK),
      sh("mock", "npx vigiles test mock.harness.mjs", { cwd: dir, env }),
      sh("battery", "npx vigiles test battery.harness.mjs", { cwd: dir, env }),
      sh("bwrap-after", BWRAP_CHECK),
    ];
  },
  // Docker's default seccomp forbids user namespaces even with bwrap installed.
  "4d": async (ctx) => {
    const dir = makeProject(ctx, "4d");
    return withContainer(new Container(ctx, "node:22-bookworm", dir), (c) => {
      c.must(
        "apt",
        "apt-get update -qq && apt-get install -y -qq bubblewrap socat",
      );
      c.installTarball();
      return [
        c.exec("bwrap-present", BWRAP_CHECK),
        c.probe("probe", dir, "standard"),
      ];
    });
  },
  // A container on a GitHub-hosted job: `vigiles test` prints a notice and installs nothing.
  "4e": async (ctx) => {
    const dir = makeProject(ctx, "4e");
    harnessFile(dir, "hook.harness.mjs", "hook-only");
    return withContainer(new Container(ctx, "node:22-slim", dir), (c) => {
      c.installTarball();
      return [
        c.exec("vigiles-test", "npx vigiles test hook.harness.mjs", {
          GITHUB_ACTIONS: "true",
          RUNNER_ENVIRONMENT: "github-hosted",
        }),
        c.exec("bwrap-after", BWRAP_CHECK),
      ];
    });
  },
  "4f": proxyScenario,
  // Ctrl-C from a real terminal, mid `runHook` and mid battery: nothing survives 1 s.
  "4g": async (ctx) => {
    const dir = makeProject(ctx, "4g");
    installOnHost(dir, ctx);
    await installSandboxOnHost(dir);
    return [
      await ctrlC("ctrl-c-hook", dir, "hang-hook", "sleep 3071"),
      await ctrlC("ctrl-c-battery", dir, "hang-battery", "sleep 3072"),
    ];
  },
  "5-debian": distroScenario("5-debian"),
  "5-fedora": distroScenario("5-fedora"),
  "5-arch": distroScenario("5-arch"),
  "5-alpine": distroScenario("5-alpine"),
  "5-opensuse": distroScenario("5-opensuse"),
  // The narrow AppArmor profile, with Ubuntu's user-namespace restriction left on.
  "6": async (ctx) => {
    const dir = makeProject(ctx, "6");
    installOnHost(dir, ctx);
    must(
      "apt",
      "sudo apt-get update -qq && sudo apt-get install -y -qq bubblewrap socat",
    );
    const before = probeOnHost("before", dir, "standard");
    // The narrow profile only: the cure's last line is the machine-wide sysctl, offered as
    // an alternative, and taking it would make this row pass without testing the profile.
    const cure = (
      await cureFor(dir, { kind: "userns-apparmor" }, UBUNTU)
    ).filter((c) => !c.startsWith("(machine-wide"));
    return [
      before,
      sh("narrow-profile", cure.join(" && ")),
      // The restriction the cure works around is the sysctl, and it must still be on.
      // (Ubuntu's bwrap-userns-restrict is an extra profile, not loaded on 24.04, and
      // aa-status lists profile names, never that file name.)
      sh(
        "restriction-still-on",
        'test "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns)" = 1',
      ),
      probeOnHost("after", dir, "standard"),
    ];
  },
  // SELinux enforcing: no GitHub-hosted runner has it, so this runs only by hand on one.
  "7": async (ctx) => {
    const dir = makeProject(ctx, "7");
    installOnHost(dir, ctx);
    return [
      sh("enforcing", 'test "$(getenforce)" = Enforcing'),
      probeOnHost("probe", dir, "standard"),
    ];
  },
  // Two processes, 20 guarded runs and a battery each, at once.
  "8": async (ctx) => {
    const dir = makeProject(ctx, "8");
    installOnHost(dir, ctx);
    if (ON_LINUX) await installSandboxOnHost(dir);
    const run = (name: string): Promise<Step> =>
      new Promise((done) => {
        const out = join(dir, `report-${name}.json`);
        const child = spawn(process.execPath, ["probe.mjs"], {
          cwd: dir,
          env: {
            ...process.env,
            VIG_PROBE_MODE: "concurrency",
            VIG_PROBE_OUT: out,
          },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        child.stdout.on("data", (d: Buffer) => (output += d.toString()));
        child.stderr.on("data", (d: Buffer) => (output += d.toString()));
        child.once("exit", (code) =>
          done({ name, exitCode: code, output, report: readReport(out) }),
        );
      });
    return Promise.all([run("concurrent-1"), run("concurrent-2")]);
  },
  // No network at all: runs fine; the eval preflight refuses and names the hop.
  "9": async (ctx) => {
    const dir = makeProject(ctx, "9");
    writeFileSync(join(dir, "preflight.eval.mjs"), PREFLIGHT_EVAL);
    const image = `sbx-airgap-${String(process.pid)}`;
    const setup = new Container(ctx, "node:22-bookworm", dir);
    await withContainer(setup, async (c) => {
      c.must(
        "apt",
        "apt-get update -qq && apt-get install -y -qq bubblewrap socat",
      );
      c.installTarball();
      c.must(
        "install claude",
        `npm install --no-audit --no-fund @anthropic-ai/claude-code@${await validatedClaude(dir)}`,
      );
      must("commit image", `docker commit ${c.name} ${image}`);
    });
    liftHostUsernsRestriction();
    return withContainer(
      new Container(ctx, image, dir, ["--network", "none", "--privileged"]),
      (c) => [
        c.probe("probe", dir, "standard"),
        c.exec("eval", "npx vigiles eval preflight.eval.mjs", {
          ANTHROPIC_API_KEY: "sk-ant-scenario-dummy",
        }),
      ],
    );
  },
  // 100 MB of stdout, and a SIGKILLed test runner mid-battery.
  "10-bounds": async (ctx) => {
    const dir = makeProject(ctx, "10-bounds");
    installOnHost(dir, ctx);
    if (ON_LINUX) await installSandboxOnHost(dir);
    return [
      probeOnHost("big-stdout", dir, "big-stdout"),
      await sigkillMidBattery(dir),
    ];
  },
  // A noexec /tmp: confined anyway, or a named Missing; never a crash.
  "10-noexec": async (ctx) => {
    const dir = makeProject(ctx, "10-noexec");
    const opts = ["--privileged", "--tmpfs", "/tmp:rw,noexec,nosuid"];
    return withContainer(
      new Container(ctx, "node:22-bookworm", dir, opts),
      (c) => {
        c.must(
          "apt",
          "apt-get update -qq && apt-get install -y -qq bubblewrap socat",
        );
        c.installTarball();
        return [c.probe("probe", dir, "standard")];
      },
    );
  },
};

/** A local/none eval: its preflight must refuse before any trial when no host is reachable. */
const PREFLIGHT_EVAL = `import { defineEval } from "vigiles";
export default defineEval({
  runEval: {
    env: { kind: "local", inherit: "none" },
    task: "Reply DONE.",
    measure: () => ({ done: 1 }),
    trials: 1,
    model: "haiku",
  },
});
`;

/** Plan row 5: the exact cure on a stock distro image, then a confined run after it. */
function distroScenario(id: keyof typeof DISTROS): Runner {
  const row = DISTROS[id];
  return async (ctx) => {
    const dir = makeProject(ctx, id);
    liftHostUsernsRestriction();
    return withContainer(
      new Container(ctx, row.image, dir, ["--privileged"]),
      async (c) => {
        c.must("prep", row.prep);
        c.installTarball();
        const before = c.probe("before", dir, "standard");
        const cure = await cureFor(
          dir,
          { kind: "packages", names: row.missing },
          { os: "linux", distro: row.distro, root: true },
        );
        const cured = c.exec("cure", cure.join(" && "));
        c.must("fixture interpreters", row.fixtureInterpreters);
        return [before, cured, c.probe("after", dir, "standard")];
      },
    );
  };
}

/**
 * Plan row 4f: the client reaches the internet only through a proxy that wants credentials,
 * and the target's certificate is signed by our own CA. Two internal networks, so the proxy
 * is the only route: client ↔ proxy on one, proxy ↔ target on the other.
 */
async function proxyScenario(ctx: Ctx): Promise<readonly Step[]> {
  const dir = makeProject(ctx, "4f");
  const certs = join(dir, "certs");
  mkdirSync(certs);
  makeCerts(certs);
  const tag = String(process.pid);
  const [front, back] = [`sbx-front-${tag}`, `sbx-back-${tag}`];
  const secret = `s3cret${tag}`;
  must(
    "networks",
    `docker network create --internal ${front} && docker network create --internal ${back}`,
  );
  const image = `sbx-client-${tag}`;
  await withContainer(new Container(ctx, "node:22-bookworm", dir), (c) => {
    c.must(
      "apt",
      "apt-get update -qq && apt-get install -y -qq bubblewrap socat curl",
    );
    c.installTarball();
    must("commit image", `docker commit ${c.name} ${image}`);
  });
  const target = new Container(ctx, "node:22-bookworm-slim", dir, [
    "--network",
    back,
    "--network-alias",
    "allowed.test",
  ]);
  const proxy = new Container(ctx, "node:22-bookworm-slim", dir, [
    "--network",
    front,
    "--network-alias",
    "upstream",
  ]);
  try {
    must(
      "proxy on both networks",
      `docker network connect ${back} ${proxy.name}`,
    );
    sh(
      "start target",
      `docker exec -d -w /w ${target.name} sh -c ${q("cp -r /w/certs /certs && node scenario-fixtures/target-server.cjs > /w/target.log 2>&1")}`,
    );
    sh(
      "start proxy",
      `docker exec -d -e VIG_PROXY_USER=vig -e VIG_PROXY_SECRET=${secret} ${proxy.name} sh -c ${q("node /w/scenario-fixtures/upstream-proxy.cjs > /w/proxy.log 2>&1")}`,
    );
    await sleep(2000);
    const client = new Container(ctx, image, dir, [
      "--network",
      front,
      "--privileged",
    ]);
    const steps = await withContainer(client, (c) => [
      c.probe("probe", dir, "egress", {
        HTTPS_PROXY: `http://vig:${secret}@upstream:3128`,
        HTTP_PROXY: `http://vig:${secret}@upstream:3128`,
        CURL_CA_BUNDLE: "/w/certs/ca.pem",
        NODE_EXTRA_CA_CERTS: "/w/certs/ca.pem",
        VIG_PROXY_SECRET: secret,
      }),
    ]);
    return [...steps, sh("upstream-log", `cat ${q(join(dir, "proxy.log"))}`)];
  } finally {
    target.stop();
    proxy.stop();
    sh(
      "remove networks",
      `docker network rm ${front} ${back}; docker rmi -f ${image}`,
    );
  }
}

/** A CA and a server certificate for allowed.test, signed by it. */
function makeCerts(dir: string): void {
  const o = (args: string): void =>
    must(`openssl ${args.split(" ")[0]}`, `openssl ${args}`, { cwd: dir });
  o(
    "req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.pem -days 2 -subj /CN=vigiles-scenario-ca",
  );
  o(
    "req -newkey rsa:2048 -nodes -keyout server.key -out server.csr -subj /CN=allowed.test",
  );
  writeFileSync(join(dir, "san.ext"), "subjectAltName=DNS:allowed.test\n");
  o(
    "x509 -req -in server.csr -CA ca.pem -CAkey ca.key -CAcreateserial -out server.pem -days 2 -extfile san.ext",
  );
}

// ── main ──────────────────────────────────────────────────────────────────

function packTarball(work: string): string {
  if (!existsSync(join(REPO, "dist", "cli.js")))
    throw new Error("dist/ is missing: run `npm run build` first");
  const dir = join(work, "pack");
  mkdirSync(dir);
  must("npm pack", `npm pack --pack-destination ${q(dir)}`, { cwd: REPO });
  const [file] = readdirSync(dir).filter((f) => f.endsWith(".tgz"));
  if (file === undefined) throw new Error("npm pack produced no tarball");
  return join(dir, file);
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      suite: { type: "string" },
      scenario: { type: "string", multiple: true, default: [] },
      tarball: { type: "string" },
      "on-a-disposable-machine": { type: "boolean", default: false },
    },
  });
  let ids: readonly ScenarioId[];
  try {
    ids = selectScenarios(values.suite, values.scenario);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 2;
  }
  if (!mayRunScenarios(process.env, values["on-a-disposable-machine"])) {
    console.error(
      'refusing: these scenarios run a hook that executes "rm -rf /" and install packages with sudo.\n' +
        "They run by themselves only on a GitHub-hosted runner (a self-hosted one is not disposable).\n" +
        "Run them on a machine you can throw away, with --on-a-disposable-machine.",
    );
    return 2;
  }
  const work = mkdtempSync(join(tmpdir(), "vigiles-sbx-"));
  const tarball =
    values.tarball !== undefined ? resolve(values.tarball) : packTarball(work);
  const ctx: Ctx = { tarball, work };
  const failed: string[] = [];
  for (const id of ids) {
    console.log(`::group::scenario ${id}`);
    let violations: readonly string[];
    try {
      const steps = await RUNNERS[id](ctx);
      violations = judge(id, new Map(steps.map((s) => [s.name, s])));
    } catch (err) {
      violations = [err instanceof Error ? err.message : String(err)];
    }
    console.log("::endgroup::");
    if (violations.length === 0) console.log(`✓ ${id}`);
    else {
      failed.push(id);
      console.log(`✗ ${id}`);
      for (const v of violations)
        console.log(`    ${v.replaceAll("\n", "\n      ")}`);
    }
  }
  console.log(
    failed.length === 0
      ? `\n${String(ids.length)} scenario(s) passed.`
      : `\nfailed: ${failed.join(", ")}`,
  );
  return failed.length === 0 ? 0 : 1;
}

process.exitCode = await main();
