/**
 * Does real `codex` RUN the hook rows vigiles writes? (#1040, harness tier.)
 *
 * Every other Codex hook test checks the TOML vigiles writes, or pipes an
 * event to the hook by hand (`runHook`). Neither runs a vigiles-written row
 * under the real binary, so a shape Codex ignores stayed green: measured on
 * codex-cli 0.153.0 and 0.174.0, a flat `[[hooks.E]] command = …` row never
 * runs, while the nested `[[hooks.E]]` + `[[hooks.E.hooks]] type = "command"`
 * row does, with the same command and the same scripted run.
 *
 * Both writers are driven through the adapter's own port, so the row under
 * test is byte-for-byte the one `init` (`registration`) and `compile`
 * (`mergeRegistrations`) put in a user's `.codex/config.toml`.
 */
import { expect } from "vitest";
import { runHarnessTest } from "../../entries/index.js";
import { codexAdapter } from "./adapter.js";
import { codexHookProtocol } from "./hook-protocol.js";
import { codexLayout } from "./layout.js";
import { codexRuntime } from "./runtime.js";
import { testWithBinary } from "../../testing/binaries.test-support.js";

// Guards: vigiles#984 — where CI requires codex, a missing codex fails these
// tests by name instead of skipping them.
const maybe = testWithBinary(codexRuntime.agentBinary);

/** One scripted shell call under real codex, with `config` as the project's settings. */
async function firedUnder(
  config: Readonly<Record<string, unknown>>,
  marker: string,
): Promise<string | null> {
  const r = await runHarnessTest(codexAdapter, {
    project: {
      files: {
        [codexLayout.settingsPath]: codexLayout.settings.render(config),
      },
    },
    model: [
      { tool: "shell", input: { command: "echo ran" } },
      { text: "done" },
    ],
    sandbox: false,
    timeoutMs: 60_000,
  });
  try {
    return r.file(marker);
  } finally {
    r.cleanup();
  }
}

maybe(
  "a row init writes (registration) runs under real codex",
  async () => {
    const config = codexHookProtocol.registration(
      "PreToolUse",
      "^Bash$",
      "printf FIRED > init-row.txt",
    );
    // Guards: #1040 — the row is in a shape codex actually runs.
    expect(await firedUnder(config, "init-row.txt")).toBe("FIRED");
  },
  90_000,
);

maybe(
  "a row compile installs (mergeRegistrations) runs under real codex",
  async () => {
    const hook = ".vigiles/hooks/probe.hook.mjs";
    const config = codexHookProtocol.mergeRegistrations(
      {},
      {
        PreToolUse: [
          {
            matcher: "^Bash$",
            hooks: [
              {
                type: "command",
                command: `printf FIRED > compiled-row.txt # ${hook}`,
              },
            ],
          },
        ],
      },
      hook,
    );
    // Guards: #1040 — the merged row is in a shape codex actually runs.
    expect(await firedUnder(config, "compiled-row.txt")).toBe("FIRED");
  },
  90_000,
);
