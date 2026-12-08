import type { HarnessImageRecipe } from "./container.js";
import type { PluginLayout } from "./layout.js";
import type { ModelEgress } from "./sandbox-route.js";
import type { VersionCheck } from "./version-check.js";

/**
 * HarnessRuntime — the runtime/transport PORT (hexagonal transport axis). The
 * facts the test tiers need to actually drive a harness: the agent binary to
 * spawn, and the env a no-key mock model is reached through (the base-URL var,
 * the API-key var, and a dummy key the mock ignores). These were hard-coded
 * `"claude"` / `ANTHROPIC_*` literals in `harness-test.ts` and `eval.ts`; behind
 * this interface a second harness (Codex) supplies its own `HarnessRuntime`
 * (a different binary + its model's env) and the runners spawn it the same way.
 *
 * The Claude Code implementation is `claudeCodeRuntime` in
 * `src/adapters/claude-code/runtime.ts`.
 *
 * @public
 */
export interface HarnessRuntime {
  /** Stable identifier, e.g. "claude-code". */
  readonly name: string;
  /** The CLI binary that runs the agent, e.g. "claude". */
  readonly agentBinary: string;
  /** Env var pointing the client at the mock model, e.g. "ANTHROPIC_BASE_URL". */
  readonly modelBaseUrlEnv: string;
  /** Env var carrying the (dummy) API key, e.g. "ANTHROPIC_API_KEY". */
  readonly modelApiKeyEnv: string;
  /** A dummy key value the mock ignores — avoids needing real auth. */
  readonly mockApiKey: string;
  /**
   * How to point the spawned binary at a mock model served at `baseUrl` — the
   * args to add to the binary's argv and the env to spawn it with. For Claude
   * Code this is env-only (`ANTHROPIC_BASE_URL` + a dummy key, no args); for
   * Codex it is the keyless `-c model_providers.mock.*` flag recipe plus a
   * dummy-key env. Behind one method so the runner wires either harness the
   * same way, without knowing which transport axis (env var vs config flags) a
   * given harness uses.
   */
  wireMock(baseUrl: string): {
    readonly args: readonly string[];
    readonly env: Record<string, string>;
  };
  /**
   * Reduce a raw `--version` string to the **behaviorally-significant** token the
   * cache + lock key on — so a harness upgrade that actually moves agent behavior
   * (new system prompt / tool defs) invalidates a stale replay, while churn that
   * doesn't shouldn't partition the key. **What counts as significant is
   * per-harness**, which is exactly why this lives on the port rather than as a
   * universal `major.minor` rule:
   *
   * - **Claude Code** is semver-ish — `major.minor` bumps roughly quarterly
   *   (0.2 → 1.0 → 2.0 → 2.1 over 16 months) while patches ship ~daily — so it
   *   returns `major.minor`: a real behavior boundary, rare enough not to churn.
   * - **Codex** is perpetual `0.x` where the *minor* IS the patch cadence (~2
   *   bumps/week), so `major.minor` would churn weekly — it returns `""`, opting
   *   out of version partitioning and relying on the dated model id +
   *   `evalApiVersion` instead.
   *
   * `""` means "don't partition on the harness version." Pure (no spawn — the
   * caller resolves the raw string via `agentBinary --version`); unit-testable.
   */
  versionKey(raw: string): string;
  /**
   * Whether a binary that printed `raw` for `--version` can run a harness
   * test: `ok` with the version read, `too-old` below the minimum this
   * runtime's test tier needs (with the cure), or `unparsable`. A runner
   * refuses everything but `ok`: a run on an unknown binary is not a test
   * result. Pure.
   */
  versionCheck(raw: string): VersionCheck;
  /**
   * Which of the caller's environment a child run may inherit — see
   * {@link RunEnvPolicy}. Absent: a scrubbed run inherits no harness variable,
   * and nothing is removed from an inherited env.
   */
  readonly runEnv?: RunEnvPolicy;
  /**
   * The command-line flag that takes a settings file for one run (Claude Code
   * `--settings`). An eval arm's `settings` reach the agent only through it,
   * so a runtime without one refuses an arm that sets them rather than run
   * the arm without them.
   */
  readonly settingsFlag?: string;
  /**
   * Files under HOME (relative paths) that hold this harness's login, keys
   * or tokens, besides the auth files in `runEnv.keepHomeFiles` (those count
   * already). Every confined run, whichever harness it is for, is denied
   * reading them, so a plugin's hook cannot copy the user's login. Absent:
   * only the kept auth files are denied.
   */
  readonly credentialFiles?: readonly string[];
  /**
   * How to read what the harness actually SENT the model — the channel the
   * eval's per-trial context check reads (vigiles#416). Absent: the harness has
   * no such channel, and the check says "not checked" rather than passing.
   */
  readonly requestCapture?: RequestCapture;
  /**
   * How an eval attempt of this harness runs in a container
   * (`env: { kind: "docker" }`): the image that carries the binary,
   * and how a run there authenticates. Absent: the harness cannot run in a
   * container yet, and such an eval is refused before any trial.
   */
  readonly containerImage?: ContainerImageDeclaration;
  /**
   * Where a run of this harness under `env` sends its model requests, so a
   * confined eval can allow exactly those hosts and nothing else: `hosts`, or
   * `cannot-name` with why (a cloud backend whose hosts and credentials vary).
   * Pure. Absent: the hosts cannot be named, and such an eval runs without a
   * sandbox and says so in its report.
   */
  readonly modelEgress?: (
    env: Readonly<Record<string, string | undefined>>,
  ) => ModelEgress;
  /**
   * Env a CONFINED run of this harness adds: switches that stop traffic to
   * hosts the run does not need, which the sandbox would refuse anyway. Part
   * of the eval cache key. Absent: nothing is added.
   */
  readonly confinedEnv?: Readonly<Record<string, string>>;
  /**
   * Present: the agent binary has been run inside the confiner (srt), wired to
   * the mock through the egress proxy, so `runHarnessTest` may launch it
   * there. Absent: it never runs confined; an inline run goes unconfined with
   * a line, and a plugin run or `sandbox: "strict"` refuses.
   */
  readonly confinedRun?: true;
  /**
   * How a CONFINED harness test points the binary at the mock (see
   * {@link MockRoute}). Absent: `base-url`, through `wireMock`.
   */
  readonly confinedMockRoute?: MockRoute;
}

/**
 * How a confined run of the binary reaches the mock model.
 *
 * - `base-url`: `wireMock(url)`, the mock's loopback URL allowed through the
 *   sandbox's proxy. What an unconfined run always uses.
 * - `impersonate-host`: the binary keeps calling its own model host; the
 *   sandbox's proxy answers `modelHost:443` with TLS from a CA made for the
 *   run and hands each request to the mock. `trust(caPath)` is the env and
 *   argv that make the binary trust the PEM bundle at `caPath`; the run also
 *   gets `modelApiKeyEnv` set to `mockApiKey`. For a binary that, inside the
 *   sandbox, never reaches a base URL it is given (Claude Code on macOS).
 *
 * @public
 */
export type MockRoute =
  | { readonly kind: "base-url" }
  | {
      readonly kind: "impersonate-host";
      /** The host the binary sends model requests to, e.g. `api.anthropic.com`. */
      readonly modelHost: string;
      /** The env and argv that make the binary trust the PEM bundle at `caPath`. */
      trust(caPath: string): MockTrust;
    };

/**
 * What makes a binary trust one CA bundle: env to set and args to add. A
 * name in `env` the run already sets names a CA file the bundle keeps.
 *
 * @public
 */
export interface MockTrust {
  /** Variables to set on the binary, e.g. `{ NODE_EXTRA_CA_CERTS: caPath }`. */
  readonly env: Readonly<Record<string, string>>;
  /** Arguments to add to the binary's command line, e.g. a `--ca-file`. */
  readonly args: readonly string[];
}

/**
 * The harness half of a container run: which image carries the binary at the
 * host's version, and which login a container can use. vigiles adds itself to
 * the image; the container adapter builds it.
 *
 * @public
 */
export interface ContainerImageDeclaration {
  /**
   * The recipe for an image whose binary matches the host's, from the raw
   * output of `agentBinary --version`; undefined when that output names no
   * version, so the image cannot be pinned to it.
   */
  recipe(rawVersion: string): HarnessImageRecipe | undefined;
  /**
   * The URL a run under `env` must reach to work, which the preflight
   * requests from inside a container; undefined when the env sends requests
   * somewhere it does not name, so the preflight asks nothing rather than
   * refuse a run that could work.
   */
  egressProbe(
    env: Readonly<Record<string, string | undefined>>,
  ): string | undefined;
  /**
   * Env names, any ONE of which authenticates a run without the host's
   * keychain (a macOS login is held there, and a Linux container cannot read it).
   */
  readonly authEnv: readonly string[];
  /** The command that mints such a credential, named in the refusal. */
  readonly authCure: string;
}

/**
 * A harness's request-body channel: make a run write its model requests
 * somewhere WITHOUT exporting anything, then read the first agent-loop request.
 *
 * @public
 */
export interface RequestCapture {
  /** The layout whose instruction chain says what the first request must carry. */
  readonly layout: PluginLayout;
  /** Open a channel for one run; the caller must `close` it. */
  open(): RequestChannel;
}

/**
 * One run's request-body channel.
 *
 * @public
 */
export interface RequestChannel {
  /** Env that makes the run write its request bodies here, and export nothing. */
  readonly env: Readonly<Record<string, string>>;
  /**
   * The host directory the run writes its request bodies into, so a run in a
   * container can mount it at the same path. Absent: the channel is not one
   * directory, and a container run cannot carry it.
   */
  readonly dir?: string;
  /** Drop what an earlier attempt wrote, so a retried run reads its own request. */
  reset(): void;
  /** The text of the first agent-loop request written so far, or undefined. */
  firstRequest(): string | undefined;
  /** Delete every request body. Safe to call twice. */
  close(): void;
}

/**
 * Which of the caller's environment a CHILD run of this harness may inherit.
 *
 * A run spawned from inside a live session of the same harness (an eval started
 * by an agent, a harness test run from a hook) inherits that session's process
 * environment, and a harness marks its own session there. Measured on Claude
 * Code 2.1.292 (2026-10-07): a child `claude -p` started with the parent's
 * session variables ran AS the parent session — a task it created landed in the
 * parent's live task list. Which variables are identity and which are auth is a
 * fact about one harness, so the adapter declares it and the runners apply it
 * (`src/core/run-env.ts`) without spelling a single name.
 *
 * Optional, so an adapter written before this field still type-checks. An
 * adapter without one gets the strict reading: a scrubbed run inherits no
 * harness variable at all, and an inherited one has nothing removed.
 *
 * @public
 */
export interface RunEnvPolicy {
  /**
   * Exact names a SCRUBBED run (fresh HOME, cleared env) inherits: the
   * harness's auth and backend selection, nothing else. An allowlist on purpose —
   * a harness's session variables are open-ended (the Claude Code 2.1.292
   * binary references several dozen `*SESSION*` / `*SOCKET*` / `*TOKEN*` names),
   * so a prefix with a few exceptions would keep passing whichever ones nobody
   * listed.
   */
  readonly keep: readonly string[];
  /**
   * Auth FILES under HOME (relative paths) that a scrubbed run's throwaway HOME
   * is seeded with, by copy. The file half of `keep`. An entry with a
   * `sanitizer` is copied as the sanitiser it loads returns it (or refused),
   * never as the raw file; a plain path is copied as it is.
   */
  readonly keepHomeFiles: readonly KeptHomeFile[];
  /**
   * The PARENT session's identity: names no child run ever inherits — not a
   * scrubbed run, and not a run that otherwise inherits the whole caller env.
   * Wins over `keep` and over any name a caller allows.
   */
  readonly sessionIdentity: readonly string[];
}

/**
 * One auth file a scrubbed run's HOME is seeded with: a HOME-relative path,
 * or the path with a loader for the function that turns the real file into
 * the copy.
 *
 * The sanitiser is LOADED on first use, not held: this policy sits on the
 * adapter, the adapter registry is on a compiled hook's path, and a sanitiser
 * that parses with a schema library would put that library into every hook
 * call. Write the loader as `async () => (await import("./my-sanitizer.js")).sanitize`.
 *
 * @public
 */
export type KeptHomeFile =
  | string
  | {
      readonly path: string;
      /** Loads the pure function that turns the real file into the copy; called only when a file is copied or checked. */
      readonly sanitizer: () => Promise<HomeFileSanitizer>;
    };

/**
 * Turn an auth file into the copy a throwaway HOME gets: drop what a
 * model-driven run must never hold (a refresh token outlives the run), and
 * refuse a file the run cannot use (a login that expires before `budgetMs`
 * from `nowMs`, a format this harness does not know). Pure.
 *
 * @public
 */
export type HomeFileSanitizer = (
  contents: string,
  at: { readonly nowMs: number; readonly budgetMs: number },
) => SanitizedHomeFile;

/**
 * What a {@link HomeFileSanitizer} returns.
 *
 * @public
 */
export type SanitizedHomeFile =
  | { readonly kind: "copy"; readonly contents: string }
  | { readonly kind: "refuse"; readonly why: string; readonly cure: string };
