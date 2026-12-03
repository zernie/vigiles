/**
 * The machine side of `src/init-install.e2e.test.ts`: the files a consumer repo holds (its
 * package.json, a skill, a settings file read through its harness's codec), the skill links init
 * made, and a hook row run through `sh -c` as the harness runs it. Every function reports what it
 * found and leaves the verdict to the test. Test support only: no entry exports it.
 */
import type { SpawnSyncReturns } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { z } from "zod";
import type { HookProtocol } from "../core/hook-protocol.js";
import { findIntegrityHeader } from "../core/integrity-header.js";
import type { PluginLayout } from "../core/layout.js";
import {
  onPath,
  run,
  shimBin,
  versionOf,
  type Scratch,
} from "./install-e2e.io.js";

/** Everything a command said, with its exit code, for an assertion's message. */
export const said = (r: Readonly<SpawnSyncReturns<string>>): string =>
  `exit ${String(r.status)}\n${r.stdout}\n${r.stderr}`;

/** `value` as pretty JSON at `path`, creating the directory. */
export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** The parsed JSON at `path`, for the caller to give a shape. */
export const readJson = (path: string): unknown =>
  JSON.parse(readFileSync(path, "utf-8"));

/** Each of `files` (repo-relative path → text) under `dir`, creating directories. */
export function writeFiles(
  dir: string,
  files: Readonly<Record<string, string>>,
): void {
  Object.entries(files).forEach(([rel, text]) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  });
}

/** The repo's package.json (any `fields` on top) and an instruction file to adopt. */
export function writePackage(dir: string, fields: object): void {
  writeJson(join(dir, "package.json"), {
    name: "consumer",
    private: true,
    ...fields,
  });
  writeFileSync(join(dir, "CLAUDE.md"), "# Consumer\n");
}

/** A skill at `<dir>/<home>/<name>/SKILL.md` with `body`; returns its repo-relative path. */
export function writeSkill(
  dir: string,
  at: Readonly<{ home: string; name: string }>,
  body: string,
): string {
  const rel = `${at.home}/${at.name}/SKILL.md`;
  const front = `---\nname: ${at.name}\ndescription: Use when testing.\n---\n`;
  mkdirSync(join(dir, dirname(rel)), { recursive: true });
  writeFileSync(join(dir, rel), `${front}\n${body}`);
  return rel;
}

/** Whether `path` exists and carries the integrity header `vigiles compile` writes. */
export const stamped = (path: string): boolean =>
  existsSync(path) && findIntegrityHeader(readFileSync(path, "utf-8")) !== null;

/** Every `command` string anywhere in a parsed settings value. */
export function commandsIn(value: unknown): readonly string[] {
  if (Array.isArray(value)) return value.flatMap(commandsIn);
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([k, v]) =>
    k === "command" && typeof v === "string" ? [v] : commandsIn(v),
  );
}

type SettingsLayout = Pick<PluginLayout, "settingsPath" | "settings">;

/** A harness's settings parsed by its own codec; `{}` when the file is absent. */
export function settingsAt(
  dir: string,
  layout: SettingsLayout,
): Readonly<Record<string, unknown>> {
  const path = join(dir, layout.settingsPath);
  return existsSync(path)
    ? layout.settings.parse(readFileSync(path, "utf-8"))
    : {};
}

/** Every hook command in a harness's settings. */
export const commandsAt = (
  dir: string,
  layout: SettingsLayout,
): readonly string[] => commandsIn(settingsAt(dir, layout));

/** Whether `link` is a symlink whose SKILL.md is the installed skill's. */
const linksTo = (link: string, installed: string): boolean =>
  existsSync(join(link, "SKILL.md")) &&
  lstatSync(link).isSymbolicLink() &&
  realpathSync(join(link, "SKILL.md")) === realpathSync(installed);

/**
 * The skill links under `<dir>/<home>` that are NOT a symlink resolving to the skill installed at
 * `<dir>/<packageDir>/skills/<name>` (a copy, a dangling link, a link elsewhere).
 */
export function brokenLinks(
  dir: string,
  at: Readonly<{ home: string; packageDir: string }>,
  names: readonly string[],
): readonly string[] {
  return names.filter((name) => {
    const installed = join(dir, at.packageDir, "skills", name, "SKILL.md");
    return !linksTo(join(dir, at.home, name), installed);
  });
}

/** The event a harness pipes to a hook on an edit of `file`. */
export const editEvent = (s: Scratch, file: string, event: string): string =>
  JSON.stringify({
    hook_event_name: event,
    tool_name: "Edit",
    cwd: s.dir,
    tool_input: { file_path: file },
  });

const CLOSED_PORT = "http://127.0.0.1:9";

/** No network: any request goes to a closed port, and npm may not fetch. */
export const OFFLINE: Readonly<NodeJS.ProcessEnv> = {
  HTTP_PROXY: CLOSED_PORT,
  HTTPS_PROXY: CLOSED_PORT,
  http_proxy: CLOSED_PORT,
  https_proxy: CLOSED_PORT,
  npm_config_offline: "true",
};

/** Run one hook row's command string through `sh -c` in the repo, as the harness does. */
export function runRow(
  s: Scratch,
  command: string,
  input: Readonly<{ stdin: string; env?: NodeJS.ProcessEnv }>,
): Readonly<SpawnSyncReturns<string>> {
  return run(s, ["sh", "-c", command], {
    input: input.stdin,
    // The variable the harness sets for every hook, which a row's anchor reads.
    env: { CLAUDE_PROJECT_DIR: s.dir, ...input.env },
  });
}

/**
 * `yarn` as `corepack enable` makes it (a shim on the scratch PATH), or null when init would not
 * reach it: nypm runs the manager with node's own bin directory FIRST on PATH, so a global Yarn
 * installed beside node wins over the shim. The probe asks that same PATH, in a project under
 * `work` that pins the version corepack fetched.
 */
export function yarnThroughCorepack(s: Scratch, work: string): string | null {
  const corepack = onPath("corepack");
  const version = corepack && versionOf(s, [corepack, "yarn@4", "--version"]);
  if (!corepack || !version) return null;
  shimBin(s, "yarn", [corepack, "yarn"]);
  const probe = mkdtempSync(join(work, "yarn-probe-"));
  writeJson(join(probe, "package.json"), { packageManager: `yarn@${version}` });
  const path = [dirname(process.execPath), s.bin, process.env.PATH ?? ""];
  const env = { PATH: path.join(delimiter) };
  const seen = run(s, ["yarn", "--version"], { cwd: probe, env });
  return seen.stdout.trim() === version ? version : null;
}

const hooksTable = z.record(z.string(), z.array(z.unknown()));

/** A harness as far as writing a user's own hooks into its settings goes. */
interface HookSettings {
  readonly layout: Pick<PluginLayout, "settingsPath" | "settings">;
  readonly hookProtocol: Pick<HookProtocol, "registration">;
}

/** Append `commands` as the user's own PostToolUse hooks, in the harness's own shape. */
export function appendUserHooks(
  dir: string,
  harness: HookSettings,
  commands: readonly string[],
): void {
  const settings = settingsAt(dir, harness.layout);
  const hooks = hooksTable.parse(settings.hooks ?? {});
  const added = commands.flatMap(
    (c) =>
      harness.hookProtocol.registration("PostToolUse", undefined, c).hooks
        .PostToolUse ?? [],
  );
  const PostToolUse = [...(hooks.PostToolUse ?? []), ...added];
  const text = harness.layout.settings.render({
    ...settings,
    hooks: { ...hooks, PostToolUse },
  });
  writeFileSync(join(dir, harness.layout.settingsPath), text);
}
