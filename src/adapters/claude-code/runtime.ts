/**
 * claudeCodeRuntime — the Claude Code `HarnessRuntime` (spawn `claude`, reach the
 * mock via `ANTHROPIC_BASE_URL` with a dummy `ANTHROPIC_API_KEY`). The runners
 * (`harness-test.ts`, `eval.ts`) read the binary + env from here instead of
 * hard-coding them; a Codex adapter defines `codexRuntime` and its runner uses it.
 */
import type { HarnessImageRecipe } from "../../core/container.js";
import type {
  ContainerImageDeclaration,
  HarnessRuntime,
  RunEnvPolicy,
} from "../../core/runtime.js";
import type { ModelEgress } from "../../entries/harness/kit.js";
import { claudeCodeRequestCapture } from "./request-capture.io.js";
import {
  checkMinimumVersion,
  type VersionCheck,
} from "../../core/version-check.js";

/** Where Claude Code's login file lives, HOME-relative. */
export const CLAUDE_CREDENTIALS_FILE = ".claude/.credentials.json";

/** The first `claude` with `--include-hook-events`, which the harness tier always passes. */
export const CLAUDE_HOOK_EVENTS_MIN = "2.1.89";

/**
 * What a child `claude` run may inherit from its caller. The runners apply it
 * through `src/core/run-env.ts`; this object is the only place the names live.
 *
 * `keep` — auth and backend selection only, as an allowlist. It replaced a
 * `CLAUDE_*` prefix pass-through, which carried the parent session's identity
 * into every scrubbed run. Measured 2026-10-07 on 2.1.292: a child started with
 * the parent's session variables ran as the parent session, and a host-brokered
 * child (`ANTHROPIC_BASE_URL`) authenticated with NO `CLAUDE_*` variable at all.
 * Every `CLAUDE_*` name below is one the prefix used to carry and that selects
 * or supplies credentials (each is referenced by the 2.1.292 binary).
 * `CLAUDE_CONFIG_DIR` is left out on purpose: it points the child at the real
 * config directory (settings, hooks, sessions, tasks) that the throwaway HOME
 * exists to hide.
 *
 * `sessionIdentity` — the parent session. The first six were observed in a live
 * session's env on 2026-10-07; the rest are session-identifying names present
 * in the 2.1.292 binary, removed by name rather than by a measured effect.
 */
const claudeCodeRunEnv: RunEnvPolicy = {
  keep: [
    // Anthropic API auth + endpoint.
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_MODEL",
    // Carried over from the earlier list; not referenced by the 2.1.292 binary.
    "ANTHROPIC_API_URL",
    "ANTHROPIC_DEFAULT_HEADERS",
    // Subscription token (`claude setup-token`) and client certificates.
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CODE_API_KEY_HELPER_TTL_MS",
    "CLAUDE_CODE_CLIENT_CERT",
    "CLAUDE_CODE_CLIENT_KEY",
    "CLAUDE_CODE_CLIENT_KEY_PASSPHRASE",
    // Cloud backends: the switch, the auth skip, and region/profile — never
    // the secret-shaped AWS_* access keys.
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
    "CLAUDE_CODE_SKIP_BEDROCK_AUTH",
    "CLAUDE_CODE_SKIP_VERTEX_AUTH",
    "CLAUDE_CODE_SKIP_FOUNDRY_AUTH",
    "AWS_REGION",
    "AWS_DEFAULT_REGION",
    "AWS_PROFILE",
    "CLOUD_ML_REGION",
    "GOOGLE_CLOUD_PROJECT",
    "GOOGLE_APPLICATION_CREDENTIALS",
  ],
  // Copied as the sanitiser returns it: the access token, never the refresh token.
  // Loaded inside the thunk, not at the top: the sanitiser parses with zod, and
  // this policy is on a compiled hook's path (hook-runtime-graph.test.ts).
  keepHomeFiles: [
    {
      path: CLAUDE_CREDENTIALS_FILE,
      sanitizer: async () =>
        (await import("./credentials-file.js")).sanitizeClaudeCredentials,
    },
  ],
  sessionIdentity: [
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CODE_REMOTE_SESSION_ID",
    "CLAUDE_CODE_CHILD_SESSION",
    "CLAUDE_CODE_MESSAGING_SOCKET",
    "CLAUDE_CODE_MESSAGING_TOKEN",
    "CLAUDE_SESSION_INGRESS_TOKEN_FILE",
    "CLAUDE_SESSION_ID",
    "CLAUDE_CODE_SESSION_ACCESS_TOKEN",
    "CLAUDE_CODE_REMOTE_SESSION_UUID",
    "CLAUDE_CODE_HOST_SESSION_ID",
    "CLAUDE_CODE_CLOUD_SESSION_ID",
    "CLAUDE_CODE_BRIDGE_SESSION_ID",
    "CLAUDE_RUNNER_SESSION_ID",
    "CLAUDE_RUNNER_SESSION_UUID",
    "CLAUDE_PID",
  ],
};

/** `x.y.z`, each part only digits: the token of `--version` that names the release. */
const isFullVersion = (token: string): boolean => {
  const parts = token.split(".");
  return parts.length === 3 && parts.every((p) => /^\d+$/.test(p));
};

/** Where `claude` sends model requests unless a backend variable points it elsewhere. */
const CLAUDE_MODEL_API_ORIGIN = "https://api.anthropic.com";

/** Switches that send `claude`'s model requests to a cloud whose host the env does not name. */
const CLOUD_BACKENDS = [
  ["CLAUDE_CODE_USE_BEDROCK", "bedrock"],
  ["CLAUDE_CODE_USE_VERTEX", "vertex"],
  ["CLAUDE_CODE_USE_FOUNDRY", "foundry"],
] as const;

/** Where `claude` sends model requests under `env`: a cloud backend, or a URL. */
type ModelTarget =
  | { readonly kind: "cloud"; readonly backend: string }
  | { readonly kind: "url"; readonly url: string };

/**
 * The one reading of `env` that both the container preflight and the
 * sandbox's allow list use: any value of a cloud switch counts (a doubtful
 * one is not probed or allowed rather than refused), else
 * `ANTHROPIC_BASE_URL`, else the API's origin.
 */
function modelTarget(
  env: Readonly<Record<string, string | undefined>>,
): ModelTarget {
  const cloud = CLOUD_BACKENDS.find(([name]) => (env[name] ?? "") !== "");
  if (cloud !== undefined) return { kind: "cloud", backend: cloud[1] };
  const base = env.ANTHROPIC_BASE_URL ?? "";
  return { kind: "url", url: base === "" ? CLAUDE_MODEL_API_ORIGIN : base };
}

/**
 * The hosts a confined run must reach to call the model. A cloud backend's
 * hosts and credentials vary (its credentials often live under `~/.aws` or
 * `~/.config/gcloud`, which the sandbox denies), so they cannot be named.
 */
function claudeModelEgress(
  env: Readonly<Record<string, string | undefined>>,
): ModelEgress {
  const t = modelTarget(env);
  if (t.kind === "cloud")
    return {
      kind: "cannot-name",
      why: `model backend ${t.backend}: vigiles cannot name its hosts`,
    };
  try {
    // `host` keeps a port the URL spells, so a gateway on :8443 is allowed there only.
    const { host } = new URL(t.url);
    if (host !== "") return { kind: "hosts", hosts: [host] };
  } catch {
    // Falls through to the refusal below.
  }
  return {
    kind: "cannot-name",
    why: `ANTHROPIC_BASE_URL is not a URL with a host (${t.url})`,
  };
}

/**
 * The image a container eval attempt of `claude` runs in: Node 24 slim, with
 * the npm package of the SAME version as the host's binary (the full
 * `x.y.z`, not the `major.minor` cache key: the image must be the binary the
 * host measured). A subscription login on macOS is in the Keychain, which
 * neither a Linux container nor a run with a throwaway HOME can read (the
 * sandbox denies `Library/Keychains` as well), so such a run needs a token in
 * the env or a login file; `claude setup-token` mints a token. The preflight
 * asks whether a container can reach where `claude` sends model requests
 * (`modelTarget`), and nothing under a cloud backend.
 */
const claudeCodeContainerImage: ContainerImageDeclaration = {
  recipe(rawVersion: string): HarnessImageRecipe | undefined {
    const version = rawVersion.trim().split(" ").find(isFullVersion);
    return version === undefined
      ? undefined
      : {
          base: "node:24-slim",
          npmPackages: [`@anthropic-ai/claude-code@${version}`],
          binary: "claude",
        };
  },
  egressProbe(env) {
    const t = modelTarget(env);
    return t.kind === "url" ? t.url : undefined;
  },
  authEnv: ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"],
  authCure: "claude setup-token",
};

export const claudeCodeRuntime: HarnessRuntime = {
  name: "claude-code",
  agentBinary: "claude",
  settingsFlag: "--settings",
  modelBaseUrlEnv: "ANTHROPIC_BASE_URL",
  modelApiKeyEnv: "ANTHROPIC_API_KEY",
  mockApiKey: "sk-vigiles-mock",
  /**
   * Claude Code reaches the mock purely through env (no argv flags): the
   * base-URL var + a dummy key. The returned `env` is the overlay the runner
   * layers over `process.env`, so the spawn env is identical to `mockModelEnv`.
   */
  wireMock(baseUrl: string): {
    readonly args: readonly string[];
    readonly env: Record<string, string>;
  } {
    return {
      args: [],
      env: {
        [claudeCodeRuntime.modelBaseUrlEnv]: baseUrl,
        [claudeCodeRuntime.modelApiKeyEnv]: claudeCodeRuntime.mockApiKey,
      },
    };
  },
  /**
   * Claude Code keys on **major.minor**: a minor/major bump is where the system
   * prompt + tool defs actually move (0.2 → 1.0 → 2.0 → 2.1, ~quarterly), while
   * the daily patch stream rarely changes behavior — so keying patches would
   * churn the cache for no signal. Falls back to the trimmed raw string when no
   * semver is found. (If a specific patch is known to matter, clear the cache or
   * bump `CACHE_FORMAT_VERSION`.)
   */
  versionKey(raw: string): string {
    const m = /(\d+)\.(\d+)\.\d+/.exec(raw);
    return m ? `${m[1]}.${m[2]}` : raw.trim();
  },
  /**
   * The harness tier always passes `--include-hook-events`, which the first
   * release to know is 2.1.89 (bisected over the published tarballs: 2.1.87
   * lacks it). An older `claude` exits at argument parsing.
   */
  versionCheck(raw: string): VersionCheck {
    return checkMinimumVersion(
      raw,
      CLAUDE_HOOK_EVENTS_MIN,
      `update Claude Code to ${CLAUDE_HOOK_EVENTS_MIN} or newer (npm i -g @anthropic-ai/claude-code)`,
    );
  },
  runEnv: claudeCodeRunEnv,
  // Denied to every confined run, beside the kept `.credentials.json`:
  // `.claude.json` carries an API-key login (`primaryApiKey`) and the OAuth
  // account, and the user settings' `env` block is where an API key is
  // commonly set. A confined run's own HOME is a throwaway, so the agent it
  // runs never needs the real ones.
  credentialFiles: [".claude.json", ".claude/settings.json"],
  confinedRun: true,
  // Inside srt on macOS, `claude` (2.1.187) never reaches a base URL it is
  // given, loopback or not, and fails in ~1 ms without opening a socket; it
  // does reach its own host through the proxy. So a confined run keeps
  // calling api.anthropic.com, the proxy answers as that host, and the run's
  // CA is trusted through NODE_EXTRA_CA_CERTS, which the Bun-built binary
  // honours (measured on macOS and Linux, 2026-12-07).
  confinedMockRoute: {
    kind: "impersonate-host",
    modelHost: new URL(CLAUDE_MODEL_API_ORIGIN).host,
    trust: (caPath) => ({ env: { NODE_EXTRA_CA_CERTS: caPath }, args: [] }),
  },
  requestCapture: claudeCodeRequestCapture,
  containerImage: claudeCodeContainerImage,
  modelEgress: claudeModelEgress,
  // Telemetry and update checks go to hosts the sandbox refuses; the run does
  // not need them, so it is told not to try.
  confinedEnv: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
};

/**
 * Build the spawn env that points the agent CLI at the mock model: the caller's
 * environment plus the runtime's base-URL var (→ the mock's URL) and a dummy
 * API key. Pure (no spawn), so it's unit-tested directly — the testable seam of
 * the otherwise un-coverable real-subprocess path.
 */
export function mockModelEnv(
  runtime: HarnessRuntime,
  baseUrl: string,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return {
    ...base,
    [runtime.modelBaseUrlEnv]: baseUrl,
    [runtime.modelApiKeyEnv]: runtime.mockApiKey,
  };
}
