/**
 * The Claude Code half of a harness-test world, all pure:
 *
 * - `prepareWorld`: the user-layer settings go into the throwaway HOME's
 *   `~/.claude/settings.json`, never into the project copy, so the project's
 *   own settings still override them. Nothing else is needed: Claude Code
 *   trusts a `-p` run's cwd.
 * - `declaredExtensions`: the plugins the copy's project settings enable
 *   (`enabledPlugins`) that no delivered plugin provides. Measured: Claude
 *   Code then loads nothing and says nothing (`plugins: []`, exit 0).
 * - `hookGate` / `loadFacts`: what the stream's init event lets a test tell.
 *   Hook events are observable only when init was seen and its
 *   `claude_code_version` is at least the first version that streams them;
 *   each load fact is observable only when init carried its key.
 */
import { join } from "node:path";

import type {
  Facts,
  FileRead,
  HarnessWorld,
  HookFacts,
  HookFire,
  HookSignals,
  LoadFacts,
  PreparedWorld,
} from "../../core/harness-driver.js";
import { versionAtLeast } from "../../core/version-check.js";
import { CLAUDE_HOOK_EVENTS_MIN } from "./runtime.js";

const HARNESS = "claude-code";

/**
 * Claude Code's own scratch directory (the Bash tool's output files),
 * inside the throwaway HOME. Unset, Claude Code uses `/tmp/claude-<uid>`
 * whatever TMPDIR says: outside the run, and not writable in the macOS
 * sandbox, where every Bash call then fails with EPERM before it runs.
 */
export const SCRATCH_ENV = "CLAUDE_CODE_TMPDIR";

/** Write user-layer settings into the throwaway HOME; `{cwd}` names the copy. */
export function prepareWorld(world: HarnessWorld): PreparedWorld {
  const scratch = join(world.homeDir, "tmp");
  const settings =
    world.settings === undefined
      ? []
      : [
          {
            path: join(world.homeDir, ".claude", "settings.json"),
            text: JSON.stringify(world.settings, null, 2).replaceAll(
              "{cwd}",
              world.projectDir,
            ),
          },
        ];
  // A file inside creates the directory: writes are the world's only mkdir.
  const writes = [...settings, { path: join(scratch, ".keep"), text: "" }];
  return { kind: "ready", writes, env: { [SCRATCH_ENV]: scratch } };
}

/** A JSON object read from `read(path)`, or undefined (absent or not an object). */
function jsonObject(
  read: FileRead,
  path: string,
): Readonly<Record<string, unknown>> | undefined {
  const text = read(path);
  if (text === undefined) return undefined;
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === "object" && v !== null && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v))
      : undefined;
  } catch {
    return undefined;
  }
}

/** The `name@marketplace` ids a settings file enables. */
function enabledIn(read: FileRead, path: string): readonly string[] {
  const enabled = jsonObject(read, path)?.["enabledPlugins"];
  if (typeof enabled !== "object" || enabled === null) return [];
  return Object.entries(enabled)
    .filter(([, on]) => on === true)
    .map(([id]) => id);
}

/** A delivered plugin's manifest name. */
function manifestName(read: FileRead): string | undefined {
  const name = jsonObject(read, ".claude-plugin/plugin.json")?.["name"];
  return typeof name === "string" ? name : undefined;
}

/** Enabled plugin ids no delivered snapshot provides (matched on the name before `@`). */
export function declaredExtensions(
  project: FileRead,
  delivered: readonly FileRead[],
): readonly string[] {
  const names = new Set(delivered.map((d) => manifestName(d)));
  const enabled = [
    ...enabledIn(project, ".claude/settings.json"),
    ...enabledIn(project, ".claude/settings.local.json"),
  ];
  return [...new Set(enabled)].filter((id) => !names.has(id.split("@")[0]));
}

/** The stream's init event, or undefined when none was seen. */
function initEvent(
  stdout: string,
): Readonly<Record<string, unknown>> | undefined {
  const events = stdout.split("\n").flatMap((line) => {
    if (!line.startsWith("{")) return [];
    const obj = jsonObject(() => line, "");
    return obj?.["type"] === "system" && obj["subtype"] === "init" ? [obj] : [];
  });
  return events[0];
}

/** Whether the stream can show hook events at all, from init alone. */
export type HookGate =
  | { readonly observable: true }
  | { readonly observable: false; readonly why: string };

/** Hook events are observable iff init was seen and its version streams them. */
export function hookGate(stdout: string): HookGate {
  const init = initEvent(stdout);
  if (init === undefined)
    return {
      observable: false,
      why: "the stream carried no init event, so hook events cannot be read",
    };
  const version = init["claude_code_version"];
  if (typeof version !== "string")
    return { observable: false, why: "init reports no claude_code_version" };
  return versionAtLeast(version, CLAUDE_HOOK_EVENTS_MIN)
    ? { observable: true }
    : {
        observable: false,
        why: `Claude Code ${version} does not stream hook events (${CLAUDE_HOOK_EVENTS_MIN} or newer does)`,
      };
}

const unobservable = (why: string) =>
  ({ observable: false, harness: HARNESS, why }) as const;

/** One init key as a fact: observable iff init carried it as a list. */
function factOf<T>(
  init: Readonly<Record<string, unknown>> | undefined,
  key: string,
  item: (v: unknown) => T | undefined,
): Facts<T> {
  const value = init?.[key];
  if (!Array.isArray(value))
    return unobservable(
      init === undefined
        ? "the stream carried no init event"
        : `init carries no ${key}`,
    );
  return {
    observable: true,
    items: value.flatMap((v: unknown) => {
      const it = item(v);
      return it === undefined ? [] : [it];
    }),
  };
}

const nameOf = (v: unknown): string | undefined => {
  if (typeof v === "string") return v;
  const name: unknown =
    typeof v === "object" && v !== null && "name" in v ? v.name : undefined;
  return typeof name === "string" ? name : undefined;
};

const pluginOf = (
  v: unknown,
): { readonly name: string; readonly path: string } | undefined => {
  const name = nameOf(v);
  const path: unknown =
    typeof v === "object" && v !== null && "path" in v ? v.path : "";
  return name === undefined ? undefined : { name, path: String(path) };
};

/** What init says Claude Code loaded, one fact per field. */
export function loadFacts(stdout: string): LoadFacts {
  const init = initEvent(stdout);
  return {
    plugins: factOf(init, "plugins", pluginOf),
    skills: factOf(init, "skills", nameOf),
    agents: factOf(init, "agents", nameOf),
  };
}

/**
 * `observeHooks` for Claude Code: the init gate decides observability, and
 * only then are the stream's hook events read (`parse`), so a run whose hooks
 * never streamed is never "none fired".
 */
export function observeHooksWith(
  parse: (stdout: string) => readonly HookFire[],
): (signals: HookSignals) => HookFacts {
  return ({ stdout, declared }) => {
    const gate = hookGate(stdout);
    return gate.observable
      ? { observable: true, declared, fired: parse(stdout) }
      : { observable: false, declared, harness: HARNESS, why: gate.why };
  };
}
