/**
 * The host adapter of core's `EvalSandboxHost` port: the sandbox this machine
 * offers a local eval run, and the facts its route is decided from.
 * `./workspace-host.io.ts` wires it into `evalHost`.
 */
import type { EvalSandboxHost } from "../core/eval-host.js";
import { expectsSandbox } from "../core/sandbox-route.js";
import { realConfiner } from "./real-confiner.io.js";
import { hostSandbox, readOsRelease } from "./sandbox-availability.io.js";

export const evalSandboxHost: EvalSandboxHost = {
  facts: () => ({
    availability: hostSandbox(),
    platform: process.platform,
    release: readOsRelease(),
    expectSandbox: expectsSandbox(process.env),
    githubHosted: process.env.GITHUB_ACTIONS === "true",
  }),
  confiner: realConfiner,
  nodeBinary: process.execPath,
};
