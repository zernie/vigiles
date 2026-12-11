/**
 * The hook rows `testbud init` writes into a repo's own settings, and the merge
 * that puts them there — by IDENTITY, never by parsing a line (#751).
 *
 * A row runs the INSTALLED package's `dist/hook-entry.js`:
 *
 *     node "$CLAUDE_PROJECT_DIR"/node_modules/testbud/dist/hook-entry.js claude-code pre-edit || true
 *
 * The path is the unresolved `node_modules/testbud` link (never a realpath, so
 * a pnpm version bump does not move it). A deny is the harness's JSON decision
 * at exit 0, so `|| true` swallows only a failure to start: a fresh clone, an
 * uninstalled package, an older testbud without the entry. The session-start
 * row says so on stdout, which reaches the agent's context.
 *
 * WHICH LINES ARE OURS is a closed set computed here: every row as rendered for
 * any package manager and any ancestor `node_modules`, plus the lines older
 * `init` versions wrote (`HookProtocol.legacyInitHooks`). The merge drops an
 * entry string-equal to one of them and keeps every other entry and key.
 *
 * Pure and harness-agnostic: the harness name, its protocol and the paths come
 * from the caller.
 */
import type {
  HookProtocol,
  InitHookCommand,
  InitHookKind,
  InitRowFacts,
} from "./hook-protocol.js";

/** How many `../` a recorded row's package path may climb (workspace members). */
export const OWNED_ROW_DEPTH = 6;

/** The entry, relative to the installed package. */
export const HOOK_ENTRY_FILE = "dist/hook-entry.js";

/**
 * The package managers a session-start row may name. Closed, so every row an
 * earlier run could have written for another manager is recognised as ours.
 */
export const ROW_PACKAGE_MANAGERS = [
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "deno",
] as const;

/** What a row is rendered from. */
export interface RowSite {
  /** The harness name the entry is told (`HookProtocol.name`'s adapter). */
  readonly harness: string;
  /** The installed package, relative to the project root, `/`-separated. */
  readonly packageDir: string;
  /** The package manager the session-start fallback tells the user to run. */
  readonly packageManager: string;
}

/** The entry's path as the row spells it: anchored when the harness can. */
function entryPath(protocol: InitRowFacts, packageDir: string): string {
  const rel = `${packageDir}/${HOOK_ENTRY_FILE}`;
  return protocol.projectDirExpr === undefined
    ? rel
    : `${protocol.projectDirExpr}/${rel}`;
}

/**
 * One row's command. Only session-start prints on failure: its stdout reaches
 * the agent, and it never denies, so the `||` swallows no decision. The text is
 * single-quoted and cause-neutral: a failure to start and an error both land
 * here, so it names the cure for the first and how to see the second.
 */
export function initHookCommand(
  protocol: InitRowFacts,
  kind: InitHookKind,
  site: RowSite,
): string {
  const args = `${site.harness} ${kind}`;
  const run = `node ${entryPath(protocol, site.packageDir)} ${args}`;
  if (kind !== "session-start") return `${run} || true`;
  const see = `echo {} | node ${site.packageDir}/${HOOK_ENTRY_FILE} ${args}`;
  return `${run} || echo 'testbud: its hooks could not start here (not installed, or an error); run ${site.packageManager} install, then ${see} to see the error'`;
}

/** Every row the adapter declares, rendered for one site. */
export function initHookCommands(
  protocol: InitRowFacts,
  site: RowSite,
): readonly InitHookCommand[] {
  return (protocol.initHooks ?? []).map((row) => ({
    event: row.event,
    ...(row.matcher === undefined ? {} : { matcher: row.matcher }),
    command: initHookCommand(protocol, row.kind, site),
  }));
}

/**
 * `node_modules/testbud` as seen from a project `depth` directories below the
 * one holding it, for depth 0..`maxDepth` — every place the walk up can find it.
 */
function packageDirsUpTo(maxDepth: number): readonly string[] {
  return Array.from({ length: maxDepth + 1 }, (_, depth) =>
    [...Array.from({ length: depth }, () => ".."), "node_modules/testbud"].join(
      "/",
    ),
  );
}

/**
 * Every command line testbud owns in this harness's settings: the rows for any
 * package manager and any ancestor `node_modules` up to `maxDepth`, and the
 * legacy lines. A closed set, so the merge asks equality and nothing else.
 */
export function ownedInitCommands(
  harness: string,
  protocol: InitRowFacts,
  maxDepth: number = OWNED_ROW_DEPTH,
): ReadonlySet<string> {
  const rows = packageDirsUpTo(maxDepth).flatMap((packageDir) =>
    ROW_PACKAGE_MANAGERS.flatMap((packageManager) =>
      initHookCommands(protocol, { harness, packageDir, packageManager }).map(
        (r) => r.command,
      ),
    ),
  );
  return new Set([...rows, ...(protocol.legacyInitHooks ?? [])]);
}

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isOwned = (v: unknown, owned: ReadonlySet<string>): boolean =>
  isRecord(v) && typeof v.command === "string" && owned.has(v.command);

/**
 * One settings entry without the owned commands: a nested entry (`{matcher,
 * hooks: [...]}`) loses those handlers and disappears only when they were all
 * it had; a flat entry (`{matcher, command}`) disappears when it is one.
 */
function withoutOwned(
  entry: unknown,
  owned: ReadonlySet<string>,
): readonly unknown[] {
  if (isOwned(entry, owned)) return [];
  if (!isRecord(entry) || !Array.isArray(entry.hooks)) return [entry];
  const handlers: readonly unknown[] = entry.hooks;
  const kept = handlers.filter((h) => !isOwned(h, owned));
  if (kept.length === handlers.length) return [entry];
  return kept.length === 0 ? [] : [{ ...entry, hooks: kept }];
}

/** The settings' hooks table without the owned commands; emptied events dropped. */
function keptHooks(
  hooks: Readonly<Record<string, unknown>>,
  owned: ReadonlySet<string>,
): Readonly<Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(hooks).flatMap(([event, entries]) => {
      if (!Array.isArray(entries)) return [[event, entries]];
      const list: readonly unknown[] = entries;
      const kept = list.flatMap((e) => withoutOwned(e, owned));
      return kept.length === 0 && list.length > 0 ? [] : [[event, kept]];
    }),
  );
}

/** What the merge writes and what it may drop: the rows, every owned line. */
export interface InitHookPlan {
  readonly rows: readonly InitHookCommand[];
  readonly owned: ReadonlySet<string>;
}

/** The hooks table with one row appended in the harness's own entry shape. */
function withRow(
  protocol: HookProtocol,
  hooks: Readonly<Record<string, unknown>>,
  row: InitHookCommand,
): Readonly<Record<string, unknown>> {
  const added = protocol.registration(row.event, row.matcher, row.command)
    .hooks[row.event];
  const before: unknown = hooks[row.event];
  const prior: readonly unknown[] = Array.isArray(before) ? before : [];
  return { ...hooks, [row.event]: [...prior, ...(added ?? [])] };
}

/**
 * Core's merge, the default for `HookProtocol.mergeInitHooks`: drop every
 * entry equal to an owned command, append the rows once in the harness's own
 * entry shape (`registration`), keep everything else. When the settings
 * already hold exactly the rows and no other owned line, they are returned
 * unchanged, so a re-run rewrites nothing.
 */
export function mergeInitHooks(
  protocol: HookProtocol,
  existing: Readonly<Record<string, unknown>>,
  plan: InitHookPlan,
): Readonly<Record<string, unknown>> {
  const hooks = isRecord(existing.hooks) ? existing.hooks : {};
  if (holdsExactly(hooks, plan)) return existing;
  const merged = plan.rows.reduce(
    (acc, row) => withRow(protocol, acc, row),
    keptHooks(hooks, plan.owned),
  );
  return { ...existing, hooks: merged };
}

/** A registration's identity: where it fires (event, matcher) and what it runs. */
const slot = (event: string, matcher: unknown, command: string): string =>
  JSON.stringify([event, typeof matcher === "string" ? matcher : "", command]);

/** The commands of one entry with its matcher: itself, or its nested handlers. */
function entryCommands(
  entry: unknown,
): readonly { readonly matcher: unknown; readonly handler: unknown }[] {
  if (!isRecord(entry)) return [];
  if (!Array.isArray(entry.hooks))
    return [{ matcher: entry.matcher, handler: entry }];
  const handlers: readonly unknown[] = entry.hooks;
  return handlers.map((handler) => ({ matcher: entry.matcher, handler }));
}

const listOf = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);

/** Every owned registration in the table, as an (event, matcher, command) slot. */
function ownedIn(
  hooks: Readonly<Record<string, unknown>>,
  owned: ReadonlySet<string>,
): readonly string[] {
  return Object.entries(hooks).flatMap(([event, entries]) =>
    listOf(entries)
      .flatMap(entryCommands)
      .flatMap(({ matcher, handler }) =>
        isOwned(handler, owned) && isRecord(handler)
          ? [slot(event, matcher, String(handler.command))]
          : [],
      ),
  );
}

const sorted = (list: readonly string[]): readonly string[] =>
  [...list].sort((a, b) => a.localeCompare(b));

/**
 * The owned registrations present are exactly the rows, once each, on the
 * rows' own event and matcher: a row's command under another matcher does not
 * count as installed, since it would never fire where the row declares.
 */
function holdsExactly(
  hooks: Readonly<Record<string, unknown>>,
  plan: InitHookPlan,
): boolean {
  const present = sorted(ownedIn(hooks, plan.owned));
  const wanted = sorted(
    plan.rows.map((r) => slot(r.event, r.matcher, r.command)),
  );
  return (
    present.length === wanted.length && present.every((s, i) => s === wanted[i])
  );
}

/** The adapter's merge, or core's. */
export function mergeInitHooksWith(
  protocol: HookProtocol,
  existing: Readonly<Record<string, unknown>>,
  plan: InitHookPlan,
): Readonly<Record<string, unknown>> {
  return protocol.mergeInitHooks === undefined
    ? mergeInitHooks(protocol, existing, plan)
    : protocol.mergeInitHooks(existing, plan.rows, plan.owned);
}
