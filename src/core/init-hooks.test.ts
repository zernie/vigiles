/**
 * `core/init-hooks.ts` over a FAKE protocol in each entry shape (nested and
 * flat), so the merge is proven harness-neutral. The two shipped adapters run
 * the same contract through the conformance kit (`src/adapter-conformance.ts`).
 */
import { describe, expect, test } from "vitest";
import type { HookProtocol } from "./hook-protocol.js";
import { normalizeHooks } from "./hook-normalize.js";
import {
  initHookCommand,
  initHookCommands,
  mergeInitHooks,
  mergeInitHooksWith,
  ownedInitCommands,
  type InitHookPlan,
} from "./init-hooks.js";

const base = {
  name: "fake",
  blockExitCode: 2,
  denyDecisionValues: ["deny"],
  eventEnvVars: [],
  injectableEvents: [],
  mergeRegistrations: (existing: Readonly<Record<string, unknown>>) => ({
    ...existing,
  }),
} as const;

/** Nested entries: `{matcher, hooks: [{type, command}]}`. */
const nested: HookProtocol = {
  ...base,
  registration: (on, matcher, command) => ({
    hooks: {
      [on]: [
        {
          ...(matcher === undefined ? {} : { matcher }),
          hooks: [{ type: "command", command }],
        },
      ],
    },
  }),
  initHooks: [
    { event: "Pre", matcher: "Edit", kind: "pre-edit" },
    { event: "Start", kind: "session-start" },
  ],
  projectDirExpr: '"$ROOT"',
  legacyInitHooks: ["npx old-hook"],
};

/** Flat entries: `{matcher, command}`, no project-dir expression. */
const flat: HookProtocol = {
  ...base,
  registration: (on, matcher, command) => ({
    hooks: {
      [on]: [{ ...(matcher === undefined ? {} : { matcher }), command }],
    },
  }),
  initHooks: [{ event: "Post", matcher: "^patch$", kind: "post-edit" }],
};

const site = {
  harness: "fake",
  packageDir: "node_modules/testbud",
  packageManager: "pnpm",
};

/** Every command in a settings object, in either entry shape, sorted. */
const commands = (settings: Readonly<Record<string, unknown>>) =>
  normalizeHooks(settings.hooks)
    .map((r) => r.command)
    .sort((a, b) => a.localeCompare(b));

const planFor = (protocol: HookProtocol, at = site): InitHookPlan => ({
  rows: initHookCommands(protocol, at),
  owned: ownedInitCommands("fake", protocol, 1),
});

const rowCommands = (plan: InitHookPlan) =>
  plan.rows.map((r) => r.command).sort((a, b) => a.localeCompare(b));

describe("the row", () => {
  test("runs the installed entry, anchored when the harness has a project dir", () => {
    // Guards: a row that does not run the entry, or whose path moves with the cwd.
    expect(initHookCommand(nested, "pre-edit", site)).toBe(
      'node "$ROOT"/node_modules/testbud/dist/hook-entry.js fake pre-edit || true',
    );
    expect(initHookCommand(flat, "post-edit", site)).toBe(
      "node node_modules/testbud/dist/hook-entry.js fake post-edit || true",
    );
  });

  test("only session-start prints on failure, naming the manager's install", () => {
    const row = initHookCommand(nested, "session-start", site);
    // Guards: a silent fresh clone, or a pre-edit `||` that could print over a decision.
    expect(row).toContain("|| echo '");
    expect(row).toContain("pnpm install");
    expect(initHookCommand(nested, "pre-edit", site)).not.toContain("echo");
  });
});

describe("ownership is a closed set", () => {
  test("holds the rows for every package manager and ancestor, plus the legacy lines", () => {
    const owned = ownedInitCommands("fake", nested, 2);
    const member = {
      harness: "fake",
      packageDir: "../../node_modules/testbud",
      packageManager: "bun",
    };
    // Guards: a row an earlier run wrote for another manager or member read as foreign, so kept twice.
    for (const row of initHookCommands(nested, member))
      expect(owned.has(row.command)).toBe(true);
    expect(owned.has("npx old-hook")).toBe(true);
    expect(owned.has("npx old-hook --flag")).toBe(false);
  });
});

describe.each([
  ["nested", nested],
  ["flat", flat],
] as const)("the merge writes, %s entries", (_shape, protocol) => {
  const plan = planFor(protocol);

  test("appends each row once into empty settings", () => {
    // Guards: a missing or doubled row.
    expect(commands(mergeInitHooks(protocol, {}, plan))).toEqual(
      rowCommands(plan),
    );
  });

  test("is idempotent and returns the same object when nothing changes", () => {
    const once = mergeInitHooks(protocol, {}, plan);
    // Guards: a re-run rewriting (and reformatting) a file it does not change.
    expect(mergeInitHooks(protocol, once, plan)).toBe(once);
  });

  test("moves a row's command registered under another matcher", () => {
    const fresh = mergeInitHooks(protocol, {}, plan);
    const misplaced = plan.rows.reduce<Record<string, readonly unknown[]>>(
      (acc, row) => ({
        ...acc,
        [row.event]: [
          ...(acc[row.event] ?? []),
          ...(protocol.registration(row.event, "^Bash$", row.command).hooks[
            row.event
          ] ?? []),
        ],
      }),
      {},
    );
    // Guards: the right command on the wrong matcher read as installed, so
    // the declared hook never fires and a re-run never repairs it.
    expect(mergeInitHooks(protocol, { hooks: misplaced }, plan)).toEqual(fresh);
  });

  test("replaces a row written for another manager", () => {
    const old = planFor(protocol, { ...site, packageManager: "yarn" });
    const before = mergeInitHooks(protocol, {}, old);
    // Guards: an upgrade leaving the old row beside the new one.
    expect(commands(mergeInitHooks(protocol, before, plan))).toEqual(
      rowCommands(plan),
    );
  });
});

describe.each([
  ["nested", nested],
  ["flat", flat],
] as const)("the merge keeps, %s entries", (_shape, protocol) => {
  const plan = planFor(protocol);
  const first = plan.rows[0]?.command ?? "";
  const at = (command: string) =>
    protocol.registration("Pre", "Edit", command).hooks.Pre ?? [];
  const start = {
    model: "x",
    hooks: {
      Pre: [
        ...at("echo mine"),
        ...at(`${first} # mine`),
        ...at("npx old-hook"),
      ],
      Other: "not a list",
    },
  };
  const merged = mergeInitHooks(protocol, start, plan);
  const pre = commands({ hooks: { Pre: preEntries(merged) } });

  test("every foreign key and entry", () => {
    // Guards: a merge dropping what it does not own.
    expect(merged.model).toBe("x");
    expect(JSON.stringify(merged.hooks)).toContain('"Other":"not a list"');
    expect(pre).toContain("echo mine");
  });

  test("a look-alike, and drops only a line equal to a legacy one", () => {
    // Guards: a substring merge deleting a command that resembles a row.
    expect(pre).toContain(`${first} # mine`);
    expect(pre.includes("npx old-hook")).toBe(
      !(protocol.legacyInitHooks ?? []).includes("npx old-hook"),
    );
  });
});

/** The `Pre` entries of a merged settings object. */
function preEntries(settings: Readonly<Record<string, unknown>>): unknown {
  const hooks: unknown = settings.hooks;
  return typeof hooks === "object" && hooks !== null && "Pre" in hooks
    ? hooks.Pre
    : [];
}

test("an adapter's own merge replaces core's", () => {
  const own: HookProtocol = {
    ...flat,
    mergeInitHooks: () => ({ mine: true }),
  };
  // Guards: the port's override never called.
  expect(mergeInitHooksWith(own, {}, { rows: [], owned: new Set() })).toEqual({
    mine: true,
  });
});
