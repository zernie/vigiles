/**
 * The refusals an eval run that cannot start is stopped with before trial 1:
 * the error `vigiles eval` prints as a refusal rather than a stack, how they
 * name the run's setting, and the macOS login refusal a container run and a
 * scrubbed host run share, and the `sandbox` values `inherit: "all"` refuses.
 * Pure.
 */
import type { ContainerImageDeclaration } from "./core/runtime.js";
import type { ParsedSandbox } from "./core/script-options.js";

/**
 * A run that cannot start (a container run, or a host run whose sandbox or
 * login cannot work), refused before its first trial with one line naming the
 * cure. `vigiles eval` prints it as a refusal, not a stack.
 */
export class ContainerRefusalError extends Error {
  override readonly name = "ContainerRefusalError";
}

/** How the refusals name the setting, as the spec spells it. */
export const CONTAINER = 'env: { kind: "docker" }';

/** The run that stays on this machine, as the refusals name it. */
export const ON_HOST = 'env: { kind: "local", inherit: "none" }';

/** How a refusal ends: the user fixes the cause, then runs again. */
export const RERUN = "then re-run.";

/** `s` on one line: its lines trimmed and joined by a space. */
export const oneLine = (s: string): string =>
  s
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join(" ");

/** How a refusal names the run it stops and why the login is out of its reach. */
interface AuthScope {
  readonly setting: string;
  readonly why: string;
}

const CONTAINER_AUTH: AuthScope = {
  setting: CONTAINER,
  why: "a login kept in the macOS Keychain cannot be read inside a Linux container",
};

export const SCRUBBED_AUTH: AuthScope = {
  setting: ON_HOST,
  why: "a login kept in the macOS Keychain does not reach a run with a throwaway HOME",
};

/**
 * On macOS a container run (and a scrubbed local run) needs one of the
 * harness's token variables: the login a host run uses sits in the Keychain,
 * which neither a Linux container nor a throwaway HOME can read. Undefined when
 * the run can authenticate.
 */
export function macAuthRefusal(
  machine: {
    readonly platform: string;
    readonly env: Readonly<Record<string, string | undefined>>;
  },
  image: Pick<ContainerImageDeclaration, "authEnv" | "authCure">,
  scope: AuthScope = CONTAINER_AUTH,
): string | undefined {
  if (machine.platform !== "darwin") return undefined;
  if (image.authEnv.some((name) => (machine.env[name] ?? "") !== ""))
    return undefined;
  return (
    `${scope.setting} on macOS needs ${image.authEnv.join(" or ")} in the environment: ${scope.why}. ` +
    `Run \`${image.authCure}\`, export the token it prints, ${RERUN}`
  );
}

/** Throw the refusal `line`, when there is one. */
export function refuseIf(line: string | undefined): void {
  if (line !== undefined) throw new ContainerRefusalError(line);
}

const OPT_OUT_WITH_INHERIT_ALL =
  'runEval: `env: { kind: "local", inherit: "all" }` already runs on your machine without the sandbox, ' +
  "so a `sandbox` opt-out beside it has nothing to switch off and its statement would never be printed. " +
  'Drop one: `inherit: "none"` with the opt-out, or `inherit: "all"` alone.';

const STRICT_WITH_INHERIT_ALL =
  'runEval: `sandbox: "strict"` refuses to run without the sandbox, and ' +
  '`env: { kind: "local", inherit: "all" }` gives the run your own HOME and network, ' +
  'which no sandbox does. Drop one: `inherit: "none"` runs in the sandbox, or remove ' +
  '`sandbox: "strict"` to run on your machine as `inherit: "all"` says.';

/**
 * `env: { kind: "local", inherit: "all" }` already runs without the sandbox,
 * so a `sandbox` value beside it is a contradiction ("strict") or a statement
 * that would never be printed (an opt-out). Throws either; returns for
 * "auto" or no value.
 */
export function refuseBesideInheritAll(
  option: ParsedSandbox | undefined,
): void {
  switch (option?.kind) {
    case undefined:
    case "auto":
      return;
    case "strict":
      throw new ContainerRefusalError(STRICT_WITH_INHERIT_ALL);
    case "external":
    case "unsandboxed":
      throw new TypeError(OPT_OUT_WITH_INHERIT_ALL);
  }
}
