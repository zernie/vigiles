/**
 * `testbud migrate` through the real built CLI, over a repository the last vigiles release set up
 * (`test/fixtures/vigiles-era/`: made by that release's `init` and `compile`, plus a compiled
 * hook, the user's own hook line in every harness, the plugin declaration and a marker in a
 * hand-written doc). The skill links are made here, as that `init` left them, because a fixture
 * holds no symlinks.
 *
 * WHAT IT GUARDS, by what breaks a user:
 * - after migrate no vigiles-era name is left that testbud reads: the config, the state dir, the
 *   stamps, the hook lines of EVERY registered adapter, the plugin id, the skill links; and
 *   `testbud lint` and `testbud compile` are clean on the result;
 * - each renamed hook line still runs: the compiled gate denies through the line in each harness;
 * - the user's own hook lines are left byte-equal, a look-alike of a line testbud wrote included;
 * - a second run writes nothing;
 * - the dependency is swapped by the package manager (a fake `npm` here), never edited by testbud;
 * - every other command names `npx testbud migrate` once while the old names are there.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { z } from "zod";
import { dirname, join, relative, resolve } from "node:path";
import { ADAPTERS } from "./adapter-registry.js";
import { checkHookStamp } from "./core/hook-stamp.js";
import { stampHook } from "./core/hook-program.js";
import { findIntegrityHeader } from "./core/integrity-header.js";
import { skillsHome } from "./core/layout.js";
import {
  LEGACY_CONFIG_FILE,
  LEGACY_NAME,
  LEGACY_PLUGIN_ID,
  LEGACY_STATE_DIR,
  hasLegacyMarkers,
} from "./core/legacy-names.js";
import { removeLegacyPackageCommand } from "./core/migrate.js";
import {
  appendUserHooks,
  brokenLinks,
  commandsAt,
  runRow,
  settingsAt,
} from "./host/init-e2e.io.js";
import {
  calls,
  run,
  scratch,
  tree,
  type Scratch,
} from "./host/install-e2e.io.js";
import {
  TESTBUD_MARKETPLACE_ENTRY,
  TESTBUD_PLUGIN_ID,
} from "./plugin-declaration.js";
import { SHIPPED_SKILLS } from "./setup-plan.js";

const REPO = resolve(import.meta.dirname, "..");
const CLI = join(REPO, "dist", "cli.js");
const FIXTURE = join(REPO, "test", "fixtures", "vigiles-era");
const HOOK = "no-force-push.hook.mjs";
const USER_LINE = "echo user-hook";
const NUDGE = "npx testbud migrate";

let work = "";
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "testbud-migrate-"));
});
afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

/** The skill homes of every harness that has one. */
const SKILL_HOMES = ADAPTERS.flatMap((a) => {
  const home = skillsHome(a.layout);
  return home === null ? [] : [home];
});

/** A shipped skill's link as an old `init` committed it: into the old package. */
function oldSkillLink(dir: string, home: string, name: string): void {
  const link = join(dir, home, name);
  const old = join(dir, "node_modules", LEGACY_NAME, "skills", name);
  mkdirSync(dirname(link), { recursive: true });
  if (!existsSync(link)) symlinkSync(relative(dirname(link), old), link);
}

/** The fixture in a fresh git repo, testbud installed, the old skill links in every harness. */
function eraRepo(label: string): Scratch {
  const s = scratch(work, label, ["claude", "npm"]);
  cpSync(FIXTURE, s.dir, { recursive: true });
  mkdirSync(join(s.dir, "node_modules"), { recursive: true });
  symlinkSync(REPO, join(s.dir, "node_modules", "testbud"));
  SKILL_HOMES.forEach((home) => {
    SHIPPED_SKILLS.forEach((name) => {
      oldSkillLink(s.dir, home, name);
    });
  });
  return s;
}

const testbud = (s: Scratch, ...args: string[]) =>
  run(s, [process.execPath, CLI, ...args]);
const said = (r: Readonly<{ stdout: string; stderr: string }>) =>
  `${r.stdout}${r.stderr}`;
const countOf = (text: string, part: string) => text.split(part).length - 1;

/** The event a harness pipes to a PreToolUse hook before a shell command. */
const shellEvent = (s: Scratch, command: string) =>
  JSON.stringify({
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    cwd: s.dir,
    tool_input: { command },
  });

const configShape = z.object({ extends: z.unknown() });

/** How often each harness's settings hold `command`, in registry order. */
const copiesOf = (dir: string, command: string): readonly number[] =>
  ADAPTERS.map(
    (a) => commandsAt(dir, a.layout).filter((c) => c === command).length,
  );

/** One repo, migrated once, read by the cases of the next three blocks. */
let full: Scratch;
let beforeLint = "";
let migrated = "";
beforeAll(() => {
  full = eraRepo("full");
  beforeLint = said(testbud(full, "lint"));
  const r = testbud(full, "migrate");
  migrated = said(r);
  // Guards: every case below reading a repo the run refused or failed on.
  expect(r.status, migrated).toBe(0);
});

describe("testbud migrate: names and files", () => {
  it("every other command names migrate once, before it runs", () => {
    // Guards: a normal command silently falling back to defaults in a vigiles-era repo.
    expect(countOf(beforeLint, NUDGE)).toBe(1);
  });

  it("moves the config, its presets and the state directory", () => {
    // Guards: an old name left where testbud never reads it.
    expect(existsSync(join(full.dir, LEGACY_CONFIG_FILE))).toBe(false);
    expect(existsSync(join(full.dir, LEGACY_STATE_DIR))).toBe(false);
    const config = configShape.parse(
      JSON.parse(readFileSync(join(full.dir, ".testbudrc.json"), "utf-8")),
    );
    // Guards: a preset name the new binary does not know.
    expect(JSON.stringify(config.extends)).not.toContain(LEGACY_NAME);
  });
});

describe("testbud migrate: each harness", () => {
  it.each(ADAPTERS.map((a) => [a.name, a] as const))(
    "%s: renames the lines testbud wrote and keeps the user's own",
    (_, adapter) => {
      const commands = commandsAt(full.dir, adapter.layout);
      // Guards: a hook line still running the old package or reading the old state dir.
      expect(commands.filter((c) => c.includes(LEGACY_NAME))).toEqual([]);
      // Guards: the user's own line lost or doubled.
      expect(commands.filter((c) => c === USER_LINE)).toHaveLength(1);
    },
  );

  it.each(ADAPTERS.map((a) => [a.name, a] as const))(
    "%s: the renamed gate line still runs its hook",
    (_, adapter) => {
      const gates = commandsAt(full.dir, adapter.layout).filter((c) =>
        c.includes(HOOK),
      );
      // Guards: the loop below passing over no gate line.
      expect(gates).not.toEqual([]);
      gates.forEach((line) => {
        const ran = runRow(full, line, {
          stdin: shellEvent(full, "git push --force origin main"),
        });
        // Guards: a renamed line that no longer resolves its runtime or its hook (exit 1).
        expect(ran.status, said(ran)).toBe(2);
      });
    },
  );

  it.each(SKILL_HOMES)("%s: skill links point into testbud", (home) => {
    const at = { home, packageDir: "node_modules/testbud" };
    // Guards: a skill link left pointing into the old package.
    expect(brokenLinks(full.dir, at, SHIPPED_SKILLS)).toEqual([]);
  });
});

describe("testbud migrate: stamps, package, and the binary afterwards", () => {
  it("declares the plugin under its new id", () => {
    const declared = ADAPTERS.map((a) =>
      JSON.stringify(settingsAt(full.dir, a.layout)),
    ).join("\n");
    // Guards: the plugin declared under the id the new plugin does not answer to.
    expect(declared).not.toContain(`"${LEGACY_PLUGIN_ID}"`);
    expect(declared).toContain(`"${TESTBUD_PLUGIN_ID}"`);
    // Guards: the marketplace left naming the old repository, so a later `init`
    // no longer recognises the declaration it wrote and leaves it in place.
    expect(declared).toContain(JSON.stringify(TESTBUD_MARKETPLACE_ENTRY));
  });

  it("re-stamps the compiled hook and files, and renames markers", () => {
    const hookDir = join(full.dir, ".testbud", "hooks");
    const verdict = checkHookStamp(
      readFileSync(join(hookDir, `${HOOK}.json`), "utf-8"),
      readFileSync(join(hookDir, HOOK), "utf-8"),
      stampHook,
    );
    // Guards: a compiled hook whose stamp no longer verifies after its import was renamed.
    expect(verdict.kind).toBe("matches");
    const texts = ["CLAUDE.md", "AGENTS.md", "docs/guide.md"].map((f) =>
      readFileSync(join(full.dir, f), "utf-8"),
    );
    // Guards: a marker testbud no longer reads.
    expect(texts.filter(hasLegacyMarkers)).toEqual([]);
    // Guards: a compiled file left without a stamp testbud verifies.
    expect(findIntegrityHeader(texts[0] ?? "")).not.toBeNull();
  });

  it("renames the import of a registered provider", () => {
    const provider = readFileSync(
      join(full.dir, ".testbud", "providers", "branch.provider.mjs"),
      "utf-8",
    );
    // Guards: a provider still importing the old package, which a testbud-only install cannot resolve.
    expect(provider).toContain(`from "testbud/hook"`);
    expect(provider).not.toContain(`from "${LEGACY_NAME}/hook"`);
  });

  it("swaps the dependency through the package manager, not by editing package.json", () => {
    // Guards: the dependency rewritten behind the package manager's back.
    expect(readFileSync(join(full.dir, "package.json"), "utf-8")).toContain(
      `"${LEGACY_NAME}"`,
    );
    const npm = calls(full, "npm");
    // Guards: testbud not added, or vigiles removed before testbud was in place.
    expect(npm.findIndex((c) => c.includes("testbud@"))).toBe(0);
    expect(npm.some((c) => c.endsWith(` ${LEGACY_NAME}`))).toBe(true);
    // Guards: a swap that ran but still left a `!` with the manual command.
    expect(migrated).not.toContain(removeLegacyPackageCommand("npm"));
    // Guards: migrate reaching for the machine's global plugin install.
    expect(calls(full, "claude")).toEqual([]);
  });

  it.each(["lint", "compile"])(
    "testbud %s is clean afterwards and no longer nudges",
    (verb) => {
      const after = testbud(full, verb);
      // Guards: a migrated repo that the new binary does not accept as clean.
      expect(after.status, said(after)).toBe(0);
      // Guards: the nudge still printed once nothing is left to migrate.
      expect(said(after)).not.toContain(NUDGE);
    },
  );
});

describe("testbud migrate, run again and refused", () => {
  it("a second run writes nothing and reports no change", () => {
    const s = eraRepo("twice");
    expect(testbud(s, "migrate").status).toBe(0);
    // What the real package manager writes for the swap the fake npm was asked for.
    writeFileSync(
      join(s.dir, "package.json"),
      `${JSON.stringify({ name: "era-fixture", private: true, devDependencies: { testbud: "^71.0.0" } }, null, 2)}\n`,
    );
    const first = tree(s.dir, [".git"]);
    const again = testbud(s, "migrate");
    expect(again.status, said(again)).toBe(0);
    // Guards: a migration that is not idempotent.
    expect(tree(s.dir, [".git"])).toEqual(first);
    expect(again.stdout.split("\n").filter((l) => l.startsWith("✓"))).toEqual(
      [],
    );
  });

  it("leaves a hand-written vigiles line alone and reports it", () => {
    const s = eraRepo("user-lines");
    const handWritten = `npx ${LEGACY_NAME} lint`;
    ADAPTERS.forEach((adapter) => {
      appendUserHooks(s.dir, adapter, [handWritten]);
    });
    const r = testbud(s, "migrate");
    expect(r.status, said(r)).toBe(0);
    // Guards: a line testbud did not write being rewritten by a pattern.
    expect(copiesOf(s.dir, handWritten)).toEqual(ADAPTERS.map(() => 1));
    // Guards: a line left as it was without a word to the user.
    expect(said(r)).toContain(handWritten);
  });

  it("refuses, and writes nothing, when both the old and the new config exist", () => {
    const s = eraRepo("both");
    writeFileSync(join(s.dir, ".testbudrc.json"), "{}\n");
    const before = tree(s.dir, [".git"]);
    const r = testbud(s, "migrate");
    // Guards: one config silently overwriting the other.
    expect(r.status).not.toBe(0);
    expect(tree(s.dir, [".git"])).toEqual(before);
  });
});
