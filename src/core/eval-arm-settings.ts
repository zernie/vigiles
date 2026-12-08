/**
 * Whether an eval arm's `settings` can reach the agent: they go to the CLI as
 * a settings file on the runtime's own flag (`HarnessRuntime.settingsFlag`),
 * so a runtime that declares no such flag would run the arm without them and
 * measure a setup nobody asked for. Pure: the runtime comes in as a value.
 */
import type { HarnessRuntime } from "./runtime.js";

/** The refusal for arm `name`, or undefined when its settings can be delivered. */
export function armSettingsRefusal(
  name: string,
  arm: { readonly settings?: unknown },
  runtime: Pick<HarnessRuntime, "name" | "settingsFlag">,
): string | undefined {
  if (arm.settings === undefined || runtime.settingsFlag !== undefined)
    return undefined;
  return (
    `runEval: arm "${name}" sets \`settings\`, but ${runtime.name} takes no settings file ` +
    "for one run, so the arm would run without them. Remove `settings` from the arm, " +
    "or put what it holds in the arm's project."
  );
}
