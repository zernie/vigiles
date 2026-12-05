/**
 * Writes the start-of-session check described in `src/hook-check.ts` and adds its
 * entry to each harness's settings. `vigiles compile` calls this once, after it
 * has merged the hooks.
 *
 * The list of files comes from the settings as they are now, not from the hooks
 * this run compiled. So compiling one hook does not make the check forget the
 * others, and compiling twice changes nothing. The entry is found again by the
 * script's path, so a recompile replaces it in place and leaves any
 * `SessionStart` hook the user wrote alone.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import type { HarnessAdapter } from "./core/adapter.js";
import { checkPaths, commandsIn, renderHookCheck } from "./hook-check.js";
import { HOOK_CHECK_REF, sessionCheckCommand } from "./core/hook-command.js";
import { readHookRuntime } from "./hook-install.js";
import { renderSettings } from "./core/settings-codec.js";

/** A harness whose hooks are shell commands listed in a settings file. */
type ShellAdapter = Extract<HarnessAdapter, { readonly shellHooks: true }>;

function isShellAdapter(adapter: HarnessAdapter): adapter is ShellAdapter {
  return adapter.shellHooks;
}

/** One harness's settings as a plain object, or `undefined` if the file does not exist yet. */
function readSettings(
  adapter: ShellAdapter,
  cwd: string,
): Record<string, unknown> | undefined {
  const file = resolve(cwd, adapter.layout.settingsPath);
  return existsSync(file)
    ? adapter.layout.settings.parse(readFileSync(file, "utf-8"))
    : undefined;
}

/** Add the check's `SessionStart` entry to one harness's settings, or replace it where it already is. */
function registerCheck(
  adapter: ShellAdapter,
  existing: Record<string, unknown>,
  cwd: string,
): void {
  const merged = adapter.hookProtocol.mergeRegistrations(
    existing,
    {
      SessionStart: [
        {
          hooks: [
            {
              type: "command",
              command: sessionCheckCommand(adapter.layout.projectRootTokens),
            },
          ],
        },
      ],
    },
    HOOK_CHECK_REF,
  );
  const path = resolve(cwd, adapter.layout.settingsPath);
  // Over the file as it is, so the user's comments survive (#1039).
  const previous = existsSync(path) ? readFileSync(path, "utf-8") : undefined;
  writeFileSync(
    path,
    renderSettings(adapter.layout.settings, merged, previous),
  );
}

export function installHookCheck(
  adapters: readonly HarnessAdapter[],
  cwd: string = process.cwd(),
): void {
  const found = adapters.filter(isShellAdapter).flatMap((adapter) => {
    const settings = readSettings(adapter, cwd);
    return settings === undefined ? [] : [{ adapter, settings }];
  });
  const { paths, unsafe } = checkPaths(
    found.flatMap((f) => commandsIn(f.settings.hooks)),
  );
  for (const path of unsafe) {
    console.warn(
      `⚠ hook-check: ${path} has characters the check cannot quote safely, so it is NOT covered.`,
    );
  }
  if (paths.length === 0) return;

  const script = resolve(cwd, HOOK_CHECK_REF);
  mkdirSync(dirname(script), { recursive: true });
  // The cure the notice names depends on WHICH runtime this project starts: a
  // consumer installs it, the vigiles package itself builds it (`hookRuntimeFor`).
  writeFileSync(script, renderHookCheck(paths, readHookRuntime(cwd).cure));
  for (const { adapter, settings } of found)
    registerCheck(adapter, settings, cwd);
  console.log(
    `✓ ${HOOK_CHECK_REF} → SessionStart notice for ${paths.length} wired hook file(s)`,
  );
}
