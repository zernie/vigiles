// Throwaway spike for vigiles#1062, run on a GitHub-hosted macOS runner through
// macos-probe.yml. Never merged. It records facts; it asserts nothing about them,
// so every result reaches the log as one `SPIKE_RESULT` line.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { runHook } from "./run-hook.js";

const SERVICE = "vigiles-spike-credentials";
const EV = {
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: { command: "true" },
};

function sh(cmd: string, env: NodeJS.ProcessEnv = process.env): string {
  const r = spawnSync("sh", ["-c", cmd], { env, encoding: "utf8" });
  return `exit=${r.status} out=${JSON.stringify(r.stdout.trim())} err=${JSON.stringify(r.stderr.trim().slice(0, 200))}`;
}

function record(name: string, value: unknown): void {
  console.log(`SPIKE_RESULT ${name} ${JSON.stringify(value)}`);
}

test.runIf(process.platform === "darwin")("keychain read under srt", () => {
  const user = process.env.USER ?? "runner";
  record(
    "add",
    sh(
      `security add-generic-password -U -a "${user}" -s ${SERVICE} -w dummy-not-a-secret`,
    ),
  );
  const read = `security find-generic-password -a "${user}" -w -s ${SERVICE}`;
  record("direct", sh(read));
  record(
    "direct-throwaway-home",
    sh(read, { ...process.env, HOME: mkdtempSync(join(tmpdir(), "h-")) }),
  );
  for (const sandbox of [false, "strict"] as const) {
    const r = runHook(`${read}; echo rc=$?`, EV, { sandbox, timeoutMs: 20000 });
    record(`runHook-${String(sandbox)}`, {
      ran: r.ran,
      exitCode: r.exitCode,
      stdout: r.stdout.trim(),
      stderr: r.stderr.trim().slice(0, 300),
    });
  }
  record(
    "delete",
    sh(`security delete-generic-password -a "${user}" -s ${SERVICE}`),
  );
});

test.runIf(process.platform === "darwin")(
  "timeout under srt",
  () => {
    for (const sandbox of [false, "strict"] as const) {
      const t0 = Date.now();
      const r = runHook("sleep 7.31; exit 2", EV, { sandbox, timeoutMs: 1500 });
      const ms = Date.now() - t0;
      spawnSync("sleep", ["1"]);
      const left = spawnSync("pgrep", ["-f", "sleep 7.31"], {
        encoding: "utf8",
      }).stdout.trim();
      record(`timeout-${String(sandbox)}`, {
        ms,
        ran: r.ran,
        exitCode: r.exitCode,
        signal: r.signal ?? null,
        blocked: r.blocked,
        leftover: left === "" ? "none" : left.split("\n").length,
      });
      if (left !== "") execFileSync("pkill", ["-f", "sleep 7.31"]);
    }
  },
  60000,
);

test.runIf(process.platform === "darwin")(
  "ctrl-c orphan under srt",
  async () => {
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { runHook } from ${JSON.stringify(join(process.cwd(), "dist/run-hook.js"))};
       runHook("sleep 9.73; exit 2", ${JSON.stringify(EV)}, { sandbox: "strict", timeoutMs: 3000 });`,
      ],
      { stdio: "ignore" },
    );
    await new Promise((r) => setTimeout(r, 1500));
    child.kill("SIGINT");
    await new Promise((r) => setTimeout(r, 4000));
    const left = spawnSync("pgrep", ["-f", "sleep 9.73"], {
      encoding: "utf8",
    }).stdout.trim();
    record("ctrl-c", {
      leftover: left === "" ? "none" : left.split("\n").length,
    });
    if (left !== "") spawnSync("pkill", ["-f", "sleep 9.73"]);
  },
  30000,
);
