/**
 * Whether an eval arm's `settings` can reach the agent: they go to the CLI as
 * a settings file on the runtime's own flag (`HarnessRuntime.settingsFlag`),
 * so a runtime that declares no such flag would run the arm without them and
 * measure a setup nobody asked for. Pure: the runtime comes in as a value.
 */
import type { HarnessRuntime } from "./runtime.js";

/**
 * Throws a `TypeError` naming arm `name` when it sets `settings` the runtime
 * cannot deliver; returns when they can be delivered or there are none.
 */
export function refuseUndeliverableSettings(
  name: string,
  arm: { readonly settings?: unknown },
  runtime: Pick<HarnessRuntime, "name" | "settingsFlag">,
): void {
  if (arm.settings === undefined || runtime.settingsFlag !== undefined) return;
  throw new TypeError(
    `runEval: arm "${name}" sets \`settings\`, but ${runtime.name} takes no settings file ` +
      "for one run, so the arm would run without them. Remove `settings` from the arm, " +
      "or put what it holds in the arm's project.",
  );
}
