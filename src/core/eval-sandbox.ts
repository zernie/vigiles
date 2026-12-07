/**
 * The sandbox of a local eval (`env: { kind: "local", inherit: "none" }`):
 * the spec's `sandbox` option, the check that runs inside the sandbox before
 * trial 1 and the refusal naming the hop that failed, and the report's
 * `sandbox` line. Pure: the confined run itself is the caller's.
 *
 * Why a check before trial 1: a confined eval reaches its model through a
 * chain of hops (the sandbox's own proxy, vigiles's egress proxy, the host's
 * HTTPS proxy, the model host, TLS), and a run that cannot reach the model
 * fails every trial with the same unhelpful network error. One check, one
 * line that names the hop.
 */
import { z } from "zod";
import type { ConfinedEgress } from "./confine.js";
import type { SandboxOption, UnconfinedWhy } from "./confinement.js";
import type { EvalReport } from "./eval-report.js";
import { evalSandboxLine } from "./sandbox-texts.js";

const SandboxOptionSchema = z.union([
  z.literal("auto"),
  z.literal("strict"),
  z.strictObject({ off: z.string().trim().min(1) }),
]);

/**
 * The spec's `sandbox` field, parsed once before a token is spent. Throws a
 * `TypeError` naming the three spellings.
 */
export function parseEvalSandbox(
  raw: unknown,
  caller: string,
): SandboxOption | undefined {
  if (raw === undefined) return undefined;
  const parsed = SandboxOptionSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  throw new TypeError(
    `${caller}: \`sandbox\` must be "auto" (the default: the sandbox when this machine has one), ` +
      `"strict" (refuse to run without it) or { off: "<why>" } (run unconfined; the reason is printed ` +
      `with the report). Got ${JSON.stringify(raw)}.`,
  );
}

/** The report's `sandbox` field. */
export type EvalSandboxReport = NonNullable<EvalReport["sandbox"]>;

/** The line `runEval` prints once per run: where its trials ran. */
export function evalSandboxReportLine(s: EvalSandboxReport): string {
  return s.kind === "srt"
    ? evalSandboxLine({
        kind: "confined",
        profile: "isolated",
        env: "built",
        writable: { kind: "throwaway", dirs: ["<trial>"] },
        network: { kind: "allow", hosts: s.egress },
        processes: s.processes,
      })
    : evalSandboxLine({ kind: "unconfined", why: s.why });
}

/** The report of an unconfined run. */
export const unconfinedReport = (why: UnconfinedWhy): EvalSandboxReport => ({
  kind: "none",
  why,
});

// ---------------------------------------------------------------------------
// The check inside the sandbox
// ---------------------------------------------------------------------------

/** How far one host got from inside the sandbox. */
const PreflightAnswerSchema = z.object({
  host: z.string(),
  stage: z.enum(["ok", "no-proxy", "proxy", "refused", "tls", "timeout"]),
  detail: z.string().optional(),
});
export type PreflightAnswer = z.infer<typeof PreflightAnswerSchema>;

/** ms the in-sandbox check waits for one host. */
export const PREFLIGHT_HOST_TIMEOUT_MS = 15_000;

/**
 * The script the check runs with `node -e <script> <hosts-json>` inside the
 * sandbox: per host, a CONNECT through the sandbox's proxy, then a TLS
 * handshake for a host on the default port (an https model API). Prints one
 * JSON answer per host. It reads the proxy from the env the sandbox set, not
 * from `NODE_USE_ENV_PROXY`, so it checks the path every client takes.
 */
export const PREFLIGHT_SCRIPT = `
const net = require("node:net"), tls = require("node:tls");
const hosts = JSON.parse(process.argv[1] || "[]");
const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || "";
function check(host) {
  return new Promise((done) => {
    let sock, stage = "proxy", buf = "", finished = false;
    const end = (at, detail) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (sock) sock.destroy();
      const a = { host, stage: at };
      if (detail !== undefined) a.detail = String(detail);
      process.stdout.write(JSON.stringify(a) + "\\n");
      done();
    };
    const timer = setTimeout(() => end("timeout"), ${String(PREFLIGHT_HOST_TIMEOUT_MS)});
    let url;
    try { url = new URL(proxy); } catch { return end("no-proxy"); }
    const target = host.includes(":") ? host : host + ":443";
    sock = net.connect(Number(url.port) || 80, url.hostname, () => {
      sock.write("CONNECT " + target + " HTTP/1.1\\r\\nHost: " + target + "\\r\\n\\r\\n");
    });
    sock.on("error", (e) => end(stage, e.code || e.message));
    const onData = (d) => {
      buf += d.toString("latin1");
      const at = buf.indexOf("\\r\\n\\r\\n");
      if (at < 0) return;
      sock.off("data", onData);
      const status = buf.slice(0, at).split("\\r\\n")[0];
      const code = Number(status.split(" ")[1]);
      if (!(code >= 200 && code < 300)) return end("refused", status);
      if (host.includes(":")) return end("ok");
      stage = "tls";
      const t = tls.connect({ socket: sock, servername: host }, () => end("ok"));
      t.on("error", (e) => end("tls", e.code || e.message));
    };
    sock.on("data", onData);
  });
}
Promise.all(hosts.map(check)).then(() => process.exit(0));
`;

/** The check's answers: one per line it printed that parses. */
export function parsePreflight(stdout: string): readonly PreflightAnswer[] {
  return stdout.split("\n").flatMap((line) => {
    try {
      return [PreflightAnswerSchema.parse(JSON.parse(line))];
    } catch {
      return [];
    }
  });
}

/** What the confined check returned, as the refusal reads it. */
export interface PreflightRun {
  readonly hosts: readonly string[];
  /** `launched: false`: the sandbox itself did not start. */
  readonly launched: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly egress: readonly ConfinedEgress[];
}

const OFF_HINT =
  'Fix that hop, or run this eval without the sandbox: sandbox: { off: "<why>" } in the spec.';

/** The refusal naming the first host and hop the check could not pass, or undefined. */
export function preflightRefusal(run: PreflightRun): string | undefined {
  if (!run.launched)
    return `runEval: the sandbox did not start (${firstLine(run.stderr)}). ${OFF_HINT}`;
  const answers = parsePreflight(run.stdout);
  const failed = run.hosts
    .map((host) => ({ host, hop: hopOf(host, answers, run) }))
    .find((h) => h.hop !== undefined);
  return failed === undefined
    ? undefined
    : `runEval: the sandbox cannot reach the model host ${failed.host}: ${String(failed.hop)}. ${OFF_HINT}`;
}

function firstLine(text: string): string {
  return text.trim().split("\n")[0]?.slice(0, 200) || "no output";
}

/** The failing hop for `host`, in words, or undefined when it got through. */
function hopOf(
  host: string,
  answers: readonly PreflightAnswer[],
  run: PreflightRun,
): string | undefined {
  const a = answers.find((x) => x.host === host);
  return a === undefined
    ? `the check inside the sandbox printed no answer for it (${firstLine(run.stderr)})`
    : stageHop(a, run.egress);
}

/** The hop one answer names, in words, or undefined for `ok`. */
function stageHop(
  a: Readonly<PreflightAnswer>,
  egress: readonly ConfinedEgress[],
): string | undefined {
  const { host } = a;
  const detail = a.detail ?? "";
  switch (a.stage) {
    case "ok":
      return undefined;
    case "no-proxy":
      return "the sandbox set no proxy for the run, so nothing inside it can reach the network";
    case "proxy":
      return `the sandbox's own proxy did not answer (${detail})`;
    case "refused":
      return refusedHop(host, detail, egress);
    case "tls":
      return (
        `the TLS handshake failed (${detail}). A proxy that decrypts HTTPS signs with its own CA: ` +
        "point NODE_EXTRA_CA_CERTS at that CA's file before you run"
      );
    case "timeout":
      return `it did not answer within ${String(PREFLIGHT_HOST_TIMEOUT_MS / 1000)} s`;
  }
}

/** A refused CONNECT: the egress proxy's own record says which hop said no. */
function refusedHop(
  host: string,
  status: string,
  egress: readonly ConfinedEgress[],
): string {
  const [name, port = "443"] = host.split(":");
  const seen = egress
    .filter((e) => e.host === name && String(e.port) === port)
    .at(-1);
  if (seen === undefined)
    return `the sandbox's proxy refused it before vigiles's egress proxy saw it (${status})`;
  if (seen.allowed === false)
    return "vigiles's egress proxy refused it: it is not on the allow list";
  if (seen.failed === undefined)
    return `the connection was refused (${status})`;
  return seen.failed.hop === "upstream-proxy"
    ? `your HTTPS proxy refused it (${seen.failed.detail}); check HTTPS_PROXY and NO_PROXY`
    : `vigiles's egress proxy could not reach it directly (${seen.failed.detail})`;
}
