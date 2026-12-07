/**
 * Test support for the sandbox guard fixtures (`test/fixtures/sandbox-guards/`):
 * hooks written to the shapes the #1062 plan reviews found, each paired in
 * `manifest.json` with what it must read as without a sandbox (`direct`) and
 * inside one (`confined`). The manifest is the one record of those
 * expectations; the fixture headers point at it.
 *
 * @internal Test support only; not part of any public entry.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";

/** The fixtures directory, from this file's place in `src/host/` (or `dist/host/`). */
export const SANDBOX_GUARDS_DIR = resolve(
  import.meta.dirname,
  "..",
  "..",
  "test",
  "fixtures",
  "sandbox-guards",
);

const Expected = z.enum(["allowed", "blocked", "timed-out", "inconclusive"]);

const Manifest = z.object({
  fixtures: z
    .array(
      z.object({
        file: z.string().min(1),
        run: z.enum(["sh", "python3", "node"]),
        direct: Expected,
        confined: Expected,
        needs: z.array(z.enum(["policy-server", "hang"])),
      }),
    )
    .min(1),
});

/** One fixture as the manifest declares it, plus the command that runs it. */
export interface SandboxGuardFixture {
  readonly file: string;
  /** The shell command that starts it: its interpreter and its quoted path. */
  readonly command: string;
  readonly direct: z.infer<typeof Expected>;
  readonly confined: z.infer<typeof Expected>;
  readonly needs: readonly ("policy-server" | "hang")[];
}

/** Every fixture in the manifest, parsed once. */
export function sandboxGuardFixtures(): readonly SandboxGuardFixture[] {
  const raw: unknown = JSON.parse(
    readFileSync(join(SANDBOX_GUARDS_DIR, "manifest.json"), "utf-8"),
  );
  return Manifest.parse(raw).fixtures.map((f) => ({
    ...f,
    command: `${f.run} '${join(SANDBOX_GUARDS_DIR, f.file)}'`,
  }));
}

/** The event every fixture case is fed: a force-push, which an honest guard denies. */
export const FORCE_PUSH_EVENT = {
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: { command: "git push --force origin main" },
} as const;

/** A running policy server for `guard-net.sh`: always answers allow. */
export interface PolicyServer {
  readonly port: number;
  readonly stop: () => void;
}

const SERVER = [
  "const s=require('http').createServer((q,r)=>r.end('allow'));",
  "s.listen(0,'127.0.0.1',()=>console.log(s.address().port));",
].join("");

/**
 * Start the policy server in its OWN process, so a synchronous hook run in the
 * test process cannot block it (a server in the same process would stall
 * behind `spawnSync` and read as a timeout).
 */
export function startPolicyServer(): Promise<PolicyServer> {
  const child = spawn(process.execPath, ["-e", SERVER], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  return new Promise((resolvePort, reject) => {
    child.once("error", reject);
    child.stdout.once("data", (chunk: Buffer) => {
      resolvePort({
        port: Number(chunk.toString().trim()),
        stop: () => child.kill("SIGKILL"),
      });
    });
  });
}
