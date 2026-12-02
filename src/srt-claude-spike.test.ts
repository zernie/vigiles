// THROWAWAY spike for #802, never merged: does the real `claude` CLI run inside
// @anthropic-ai/sandbox-runtime against vigiles' scripted mock on host loopback?
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import { startMock, type MockHandle } from "./mock-model.js";
import { VALIDATED_CC_VERSION } from "./adapters/claude-code/dialect-drift.js";

const work = mkdtempSync(join(tmpdir(), "srt-claude-"));
const home = join(work, "home");
const prefix = join(tmpdir(), "srt-claude-cli");
let mock: MockHandle;
let claudeBin = "";

beforeAll(async () => {
  mkdirSync(home, { recursive: true });
  execFileSync(
    "npm",
    ["i", "--silent", "--prefix", prefix, `@anthropic-ai/claude-code@${VALIDATED_CC_VERSION}`],
    { stdio: "inherit", timeout: 240_000 },
  );
  claudeBin = join(prefix, "node_modules", ".bin", "claude");
  mock = await startMock([{ text: "SRT-MOCK-REPLY" }, { text: "SRT-MOCK-REPLY" }]);
  const port = new URL(mock.url).port;
  await SandboxManager.initialize({
    network: { allowedDomains: [`127.0.0.1:${port}`], deniedDomains: [] },
    filesystem: { denyRead: ["~/.ssh"], allowWrite: [work], denyWrite: [] },
  });
}, 300_000);

afterAll(async () => {
  await SandboxManager.reset();
  mock.close();
});

it("claude -p runs confined and gets the mock's reply", async () => {
  const cmd = `env -u no_proxy -u NO_PROXY ${claudeBin} -p "say hi" --output-format text`;
  const wrapped = await SandboxManager.wrapWithSandbox(cmd);
  const t0 = Date.now();
  const r = await new Promise<{ code: number | null; out: string }>((ok) => {
    const c = spawn(wrapped, {
      shell: true,
      cwd: work,
      // A scrubbed env: srt adds its own proxy variables to the wrapped command.
      env: {
        PATH: process.env.PATH ?? "",
        HOME: home,
        TMPDIR: work,
        // claude makes /tmp/claude by default; srt keeps it read-only unless it pre-exists → silent exit 0.
        CLAUDE_CODE_TMPDIR: work,
        ANTHROPIC_BASE_URL: mock.url,
        ANTHROPIC_API_KEY: "sk-ant-dummy",
        DISABLE_AUTOUPDATER: "1",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      },
    });
    let out = "";
    c.stdout.on("data", (d) => (out += String(d)));
    c.stderr.on("data", (d) => (out += String(d)));
    const t = setTimeout(() => c.kill("SIGKILL"), 120_000);
    c.on("close", (code) => {
      clearTimeout(t);
      ok({ code, out });
    });
  });
  console.log(
    `[srt-claude] ${process.platform} exit=${String(r.code)} ms=${String(Date.now() - t0)} mockRequests=${String(mock.requests.length)} out=${r.out.trim().slice(0, 400).replace(/\s+/g, " ")}`,
  );
  expect(r.out).toContain("SRT-MOCK-REPLY");
  expect(r.code).toBe(0);
}, 180_000);
