/**
 * The sandbox knobs of one `runScript` / `runHook` call, parsed once at the
 * boundary into what the route reads: the `sandbox` option (with the
 * deprecated `false` mapped to an opt-out), the network the run asks for, and
 * the extra directories it may write. Pure: the caller hands in its home
 * directory, so `~` expands without this module touching the machine.
 *
 * A combination that cannot mean anything is a `TypeError` here, before any
 * run: an opt-out beside `recordEgress` or `egress` (both need the sandbox's
 * proxy), and a `writable` entry that is relative or under a credential store.
 */
import { isAbsolute, join, normalize, relative } from "node:path";
import type { Opaque } from "ts-essentials";

import type { ConfineNetwork } from "./confine.js";
import type { SandboxOption } from "./confinement.js";
import { SECRET_HOME_PATHS } from "./srt-policy.js";

/** The raw options this module reads. */
export interface ScriptSandboxInput {
  readonly sandbox?: SandboxOption | false;
  readonly recordEgress?: boolean;
  readonly egress?: { readonly allow: readonly string[] };
  readonly writable?: readonly string[];
}

/** What the route and the confined run read from the options. */
export interface ScriptSandboxPlan {
  /** The option the route reads; `false` is already an opt-out. */
  readonly option: SandboxOption | undefined;
  readonly network: ConfineNetwork;
  /** Absolute directories the run may also write. */
  readonly extraWritable: readonly string[];
  /** The caller wrote the deprecated `sandbox: false`. */
  readonly deprecatedFalse: boolean;
}

/** The opt-out `sandbox: false` stands for. */
export const SANDBOX_FALSE_REASON = "sandbox: false";

/** The line printed once per process for `sandbox: false`. */
export const SANDBOX_FALSE_DEPRECATION =
  'vigiles: sandbox: false is deprecated; write sandbox: { off: "<why>" } so the reason is on record';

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

/** One `writable` entry, absolute and outside every credential store. */
function writableEntry(entry: string, home: string): string {
  const path = normalize(expandHome(entry, home));
  if (!isAbsolute(path))
    throw new TypeError(
      `writable: "${entry}" is not an absolute path; give an absolute directory (or one under ~/)`,
    );
  const store = SECRET_HOME_PATHS.map((p) => join(home, p)).find(
    (s) => within(path, s) || within(s, path),
  );
  if (store !== undefined)
    throw new TypeError(
      `writable: "${entry}" ${within(path, store) ? "is" : "holds"} a credential store (~/${relative(home, store)}); the sandbox keeps those unreadable and unwritable`,
    );
  return path;
}

/**
 * Parse the sandbox knobs. Throws a `TypeError` for a combination that cannot
 * mean anything; the message names the option to drop.
 */
export function parseScriptSandbox(
  input: ScriptSandboxInput,
  home: string,
): ScriptSandboxPlan {
  const off = input.sandbox === false || typeof input.sandbox === "object";
  const proxied = proxyOption(input);
  if (off && proxied !== undefined)
    throw new TypeError(
      `${proxied} needs the sandbox's proxy, so it cannot run with the sandbox off; drop ${proxied} or the opt-out`,
    );
  return {
    option:
      input.sandbox === false ? { off: SANDBOX_FALSE_REASON } : input.sandbox,
    network: networkOf(input),
    extraWritable: (input.writable ?? []).map((w) => writableEntry(w, home)),
    deprecatedFalse: input.sandbox === false,
  };
}

/**
 * The caller's own consent to run hook or script code without the sandbox:
 * the reason it gave. The unconfined spawn takes one and nothing else, and
 * {@link callerConsent} is the one function that mints it (an `as` to this
 * type elsewhere is refused by ESLint, `local/frame-mint`). So library code
 * cannot run a hook unconfined on its own initiative: it can only pass on a
 * consent the caller's options carried in.
 */
export type UnconfinedConsent = Opaque<string, "UnconfinedConsent">;

/**
 * Run options that may carry a consent already minted, by a caller-facing
 * entry that read it from an option of its own (`unconfinedBattery`).
 */
export interface Consented {
  readonly consent?: UnconfinedConsent;
}

/** The caller-facing options a consent is read from. */
export interface ConsentInput {
  readonly sandbox?: SandboxOption | false;
  /** The guardrail battery's own bypass. */
  readonly unconfinedBattery?: { readonly reason: string };
}

/**
 * The consent the CALLER gave, or none: `sandbox: { off }` (or the deprecated
 * `false`), or the battery's `unconfinedBattery`. Call it only on options a
 * caller handed to a public entry point; never on options library code built.
 */
export function callerConsent(
  input: ConsentInput,
): UnconfinedConsent | undefined {
  const reason =
    input.unconfinedBattery?.reason ??
    (input.sandbox === false ? SANDBOX_FALSE_REASON : offReason(input.sandbox));
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the one mint of the brand.
  return reason === undefined ? undefined : (reason as UnconfinedConsent);
}

/** The reason of a `{ off }` option, or undefined. */
function offReason(option: SandboxOption | undefined): string | undefined {
  return typeof option === "object" ? option.off : undefined;
}

/** The parts of the machine a route reads besides its sandbox. */
export interface ScriptHost {
  readonly platform: string;
  /** The process's working directory: where a run without `cwd` starts. */
  readonly cwd: string;
  /** The user's home, for a `~/` in `writable`. */
  readonly home: string;
  /** The system temp dir, where the canary's harmless write points. */
  readonly tmp: string;
}
