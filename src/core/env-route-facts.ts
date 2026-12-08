/**
 * The facts a route reads from the environment alone, without starting the
 * sandbox probe: the caller's `VIGILES_EXPECT_SANDBOX=1` promise, whether this
 * is a GitHub-hosted runner, and whether a container marker is present. Pure:
 * the host layer reads the env and the marker files and hands them in.
 *
 * `sandbox: { external }` is routed on these facts alone at every door, so a
 * run that never needed srt never pays for, or fails on, its probe.
 */

/** The probe-free facts. */
export interface EnvRouteFacts {
  /** `VIGILES_EXPECT_SANDBOX=1`: see `RouteFacts.expectSandbox`. */
  readonly expectSandbox: boolean;
  /** A GitHub-hosted runner (not a self-hosted one). */
  readonly githubHosted: boolean;
  /** A container marker: a marker file, or a container runtime's env. */
  readonly inContainer: boolean;
}

/** The files whose presence says this process runs in a container. */
export const CONTAINER_MARKER_FILES = [
  "/.dockerenv",
  "/run/.containerenv",
] as const;

/** The env variables a container runtime sets (Kubernetes; podman and systemd-nspawn). */
export const CONTAINER_MARKER_ENV = [
  "KUBERNETES_SERVICE_HOST",
  "container",
] as const;

type Env = Readonly<Record<string, string | undefined>>;

/** Whether `env` makes the `VIGILES_EXPECT_SANDBOX=1` promise. */
export function expectsSandbox(env: Env): boolean {
  return env.VIGILES_EXPECT_SANDBOX === "1";
}

/** A GitHub-hosted runner: GitHub Actions, and not a self-hosted machine. */
export function githubHostedRunner(env: Env): boolean {
  return (
    env.GITHUB_ACTIONS === "true" &&
    env.RUNNER_ENVIRONMENT === "github-hosted"
  );
}

/** The facts, from the env and which {@link CONTAINER_MARKER_FILES} exist. */
export function envRouteFacts(
  env: Env,
  presentMarkerFiles: readonly string[],
): EnvRouteFacts {
  return {
    expectSandbox: expectsSandbox(env),
    githubHosted: githubHostedRunner(env),
    inContainer:
      presentMarkerFiles.length > 0 ||
      CONTAINER_MARKER_ENV.some((k) => (env[k] ?? "") !== ""),
  };
}
