/**
 * The sandbox knobs of one `runScript` / `runHook` call, parsed once at the
 * boundary into what the route reads: the `sandbox` option (one schema for
 * every runner, {@link parseSandboxOption}), the network the run asks for,
 * and the extra directories it may write. Pure: the caller hands in its home
 * directory, so `~` expands without this module touching the machine.
 *
 * A combination that cannot mean anything is a `TypeError` here, before any
 * run: an opt-out beside `recordEgress`, `egress` (both need the sandbox's
 * proxy) or `writable` (it widens the sandbox), and a `writable` entry that
 * is relative or under a credential store.
 */
import { isAbsolute, join, normalize, relative } from "node:path";
import type { Opaque } from "ts-essentials";
import { z } from "zod";

import type { ConfineNetwork } from "./confine.js";
import { ownFields } from "./own-fields.js";
import { SECRET_HOME_PATHS } from "./srt-policy.js";
import type { EnvRouteFacts } from "./env-route-facts.js";
import type { HarnessSecretFiles } from "./harness-secrets.js";

/** The raw options this module reads besides `sandbox`, which is parsed at the door. */
export interface ScriptSandboxInput {
  readonly recordEgress?: boolean;
  readonly egress?: { readonly allow: readonly string[] };
  readonly writable?: readonly string[];
}

/** What the route and the confined run read from the options. */
export interface ScriptSandboxPlan {
  /** The `sandbox` option, parsed at the public door. */
  readonly sandbox: ParsedSandbox;
  readonly network: ConfineNetwork;
  /** Absolute directories the run may also write. */
  readonly extraWritable: readonly string[];
}

/** A statement that says something: trimmed, never blank. */
const STATEMENT = z.string().trim().min(1);

/** The two opt-out members, each with its statement. */
const OPT_OUT_SCHEMA = z.preprocess(
  ownFields,
  z.union([
    z.strictObject({ external: STATEMENT }),
    z.strictObject({ dangerouslyUnsandboxed: STATEMENT }),
  ]),
);

/**
 * The `sandbox` option's one schema: `"auto"`, `"strict"`, `{ external }` or
 * `{ dangerouslyUnsandboxed }`, each opt-out with a statement that says
 * something. Every surface that takes the option parses it through
 * {@link parseSandboxOption}, which wraps this.
 */
export const SANDBOX_OPTION_SCHEMA = z.union([
  z.literal("auto"),
  z.literal("strict"),
  OPT_OUT_SCHEMA,
]);

/**
 * The `sandbox` option once parsed at a public door: the only form the route
 * reads. Each opt-out carries the caller's statement as its consent, so no
 * code past the door can hold an unconfined route without one.
 */
export type ParsedSandbox =
  | { readonly kind: "auto" }
  | { readonly kind: "strict" }
  | { readonly kind: "external"; readonly consent: UnconfinedConsent }
  | { readonly kind: "unsandboxed"; readonly consent: UnconfinedConsent };

/** The default: `sandbox` left unset. */
export const AUTO_SANDBOX: ParsedSandbox = { kind: "auto" };

/** Whether a parsed option runs without the testbud sandbox. */
export function isOptedOut(
  p: ParsedSandbox,
): p is Extract<ParsedSandbox, { consent: UnconfinedConsent }> {
  return p.kind === "external" || p.kind === "unsandboxed";
}

const SPELLINGS =
  '"auto", "strict", { external: "<what isolates it>" } or { dangerouslyUnsandboxed: "<why>" }';

/** The line for a spelling v70 removed, or undefined. */
function retiredSpelling(raw: unknown): string | undefined {
  if (raw === false)
    return `sandbox: false was removed; write sandbox: { dangerouslyUnsandboxed: "<why>" }`;
  if (
    typeof raw === "object" &&
    raw !== null &&
    Object.prototype.hasOwnProperty.call(raw, "off")
  )
    return `sandbox: { off } was renamed; write sandbox: { dangerouslyUnsandboxed: "<why>" } (or { external: "<what isolates it>" } when a container or VM already isolates the run)`;
  return undefined;
}

/**
 * What is wrong with a `sandbox` value, or undefined when it parses: the
 * words every door refuses with, for a schema that reports issues instead of
 * throwing.
 */
export function sandboxOptionProblem(raw: unknown): string | undefined {
  const retired = retiredSpelling(raw);
  if (retired !== undefined) return retired;
  return SANDBOX_OPTION_SCHEMA.safeParse(raw).success
    ? undefined
    : `sandbox must be ${SPELLINGS}, each statement not blank. Got ${JSON.stringify(raw)}`;
}

/**
 * A caller's `sandbox` option, parsed once at a public door. Throws a
 * `TypeError` that starts with `caller` and names the spellings: a removed
 * one (`false`, `{ off }`) by its replacement, a blank statement, a typo or
 * an extra key.
 */
export function parseSandboxOption(
  raw: unknown,
  caller: string,
): ParsedSandbox {
  if (raw === undefined) return AUTO_SANDBOX;
  const problem = sandboxOptionProblem(raw);
  if (problem !== undefined) throw new TypeError(`${caller}: ${problem}.`);
  const v = SANDBOX_OPTION_SCHEMA.parse(raw);
  if (v === "auto" || v === "strict") return { kind: v };
  return "external" in v
    ? { kind: "external", consent: mint(v.external) }
    : { kind: "unsandboxed", consent: mint(v.dangerouslyUnsandboxed) };
}

/** The one mint of {@link UnconfinedConsent}, from a statement already parsed. */
function mint(statement: string): UnconfinedConsent {
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the one mint of the brand.
  return statement as UnconfinedConsent;
}

/** The battery's bypass: a reason that says something. */
const BATTERY_BYPASS_SCHEMA = z.preprocess(
  ownFields,
  z.strictObject({ reason: z.string().trim().min(1) }),
);

/** The battery's `unconfinedBattery`, parsed; a blank reason is a `TypeError`. */
function batteryBypass(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  const parsed = BATTERY_BYPASS_SCHEMA.safeParse(raw);
  if (parsed.success) return parsed.data.reason;
  throw new TypeError(
    `unconfinedBattery must be { reason: "<why>" } with a reason that is not blank. Got ${JSON.stringify(raw)}.`,
  );
}

function networkOf(input: ScriptSandboxInput): ConfineNetwork {
  if (input.egress) return { kind: "allow", hosts: [...input.egress.allow] };
  return input.recordEgress ? { kind: "record" } : { kind: "none" };
}

/** The one option that needs the sandbox's proxy, by name, or undefined. */
function proxyOption(input: ScriptSandboxInput): string | undefined {
  if (input.egress !== undefined) return "egress";
  return input.recordEgress === true ? "recordEgress" : undefined;
}

/** `~` and `~/x` against `home`; anything else unchanged. */
function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

/** Whether `path` is `store` or inside it. */
function within(path: string, store: string): boolean {
  const rel = relative(store, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * One `writable` entry, absolute and outside every credential store and
 * harness login file under `home` (`stores`, HOME-relative).
 */
function writableEntry(
  entry: string,
  home: string,
  stores: readonly string[],
): string {
  const path = normalize(expandHome(entry, home));
  if (!isAbsolute(path))
    throw new TypeError(
      `writable: "${entry}" is not an absolute path; give an absolute directory (or one under ~/)`,
    );
  const store = stores
    .map((p) => join(home, p))
    .find((s) => within(path, s) || within(s, path));
  if (store !== undefined)
    throw new TypeError(
      `writable: "${entry}" ${within(path, store) ? "is" : "holds"} a credential store or login (~/${relative(home, store)}); ` +
        "the sandbox denies reading it, and making it writable would let the run plant or replace a login there. " +
        "Fix: give a directory outside it",
    );
  return path;
}

/**
 * Parse the sandbox knobs beside an already-parsed `sandbox`. Throws a
 * `TypeError` for a combination that cannot mean anything; the message names
 * the option to drop.
 */
export function parseScriptSandbox(
  input: ScriptSandboxInput,
  sandbox: ParsedSandbox,
  host: Pick<ScriptHost, "home" | "credentialFiles">,
): ScriptSandboxPlan {
  const stores = [...SECRET_HOME_PATHS, ...host.credentialFiles];
  const off = isOptedOut(sandbox);
  const proxied = proxyOption(input);
  if (off && proxied !== undefined)
    throw new TypeError(
      `${proxied} needs the sandbox's proxy, so it cannot run with the sandbox off; drop ${proxied} or the opt-out`,
    );
  if (off && input.writable !== undefined)
    throw new TypeError(
      "writable widens what the sandbox lets the run write, so it means nothing with the sandbox off; drop writable or the opt-out",
    );
  return {
    sandbox,
    network: networkOf(input),
    extraWritable: (input.writable ?? []).map((w) =>
      writableEntry(w, host.home, stores),
    ),
  };
}

/**
 * The caller's own consent to run hook or script code without the sandbox:
 * the statement it gave. The unconfined spawn takes one and nothing else, and
 * this module is the one place that mints it (an `as` to this type elsewhere
 * is refused by ESLint, `local/frame-mint`): from `sandbox` through
 * {@link parseSandboxOption}, and from the guardrail battery's
 * `unconfinedBattery` through {@link batteryConsent}. So library code cannot
 * run a hook unconfined on its own initiative: it can only pass on a consent
 * the caller's options carried in. It travels as a parameter of its own,
 * never as a key of the run options, so an untyped caller cannot hand one in
 * beside them.
 */
export type UnconfinedConsent = Opaque<string, "UnconfinedConsent">;

/** The options the guardrail battery parses at its door. */
export interface BatteryOptionsInput extends ScriptSandboxInput {
  readonly unconfinedBattery?: unknown;
  readonly sandbox?: unknown;
}

/** The option a battery bypass cannot stand beside, as the error says it, or undefined. */
function batteryClash(
  input: BatteryOptionsInput,
  sandbox: ParsedSandbox,
): string | undefined {
  if (sandbox.kind === "strict")
    return 'sandbox: "strict" refuses every unconfined run, and unconfinedBattery asks for one; drop one of them';
  const proxied = proxyOption(input);
  if (proxied !== undefined)
    return `${proxied} needs the sandbox's proxy, so it cannot run with unconfinedBattery; drop ${proxied} or unconfinedBattery`;
  if (input.writable !== undefined)
    return "writable widens what the sandbox lets the battery write, so it means nothing with unconfinedBattery; drop writable or unconfinedBattery";
  return undefined;
}

/**
 * The guardrail battery's consent, or none: its `unconfinedBattery`, parsed
 * once at the public door named by `caller`, for a compiled gate and a
 * command string alike. A blank reason, or a shape that is not `{ reason }`,
 * is a `TypeError`, never a consent; so is a bypass beside an option that
 * needs the sandbox (`sandbox: "strict"`, `recordEgress`, `egress`,
 * `writable`). `sandbox` never moves the battery, but a malformed or removed
 * spelling of it is refused here too, rather than ignored.
 */
export function batteryConsent(
  input: BatteryOptionsInput,
  caller = "runGuardrail",
): UnconfinedConsent | undefined {
  const sandbox = parseSandboxOption(input.sandbox, caller);
  const reason = batteryBypass(input.unconfinedBattery);
  if (reason === undefined) return undefined;
  const clash = batteryClash(input, sandbox);
  if (clash !== undefined) throw new TypeError(`${caller}: ${clash}.`);
  return mint(reason);
}

/** The parts of the machine a route reads besides its sandbox. */
export interface ScriptHost {
  readonly platform: string;
  /** The process's working directory: where a run without `cwd` starts. */
  readonly cwd: string;
  /** The user's home, for a `~/` in `writable`. */
  readonly home: string;
  /**
   * Every registered harness's login files (HOME-relative), which `writable`
   * may not reach, beside the shared credential stores.
   */
  readonly credentialFiles: HarnessSecretFiles;
  /** The system temp dir, where the canary's harmless write points. */
  readonly tmp: string;
  /** The env's own facts, read without the sandbox probe: what `{ external }` routes on. */
  readonly env: EnvRouteFacts;
}
