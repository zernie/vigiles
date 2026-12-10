/**
 * The export-surface gates: what keeps the public API from growing back.
 *
 * One test file for the gates a unit test can decide (`scripts/check.mjs` runs
 * the two that need a build: API Extractor's release-tag check and
 * `check-dist-types.mjs`, each proved here against a fixture that must FAIL):
 *
 *   1. every export carries a release tag   — the fixture below fails untagged
 *   2. one name, one entry                  — no name in two entries' exports
 *   3. a function budget per entry          — api-surface/budget.json
 *   4. the entry table lists every entry   — docs/api/README.md equals package.json exports
 *
 * Exports are read from the SOURCE with the TypeScript checker
 * (scripts/lib/entry-exports.mjs): runtime and type exports of each key of
 * package.json `exports`, `export *` included.
 */
import { beforeAll, describe, test } from "vitest";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Extractor } from "@microsoft/api-extractor";

import { entryExports, stableBudgetNames } from "./lib/entry-exports.mjs";
import { configFor } from "./lib/api-extractor-config.mjs";

const ROOT = resolve(__dirname, "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf-8")) as {
  exports: Record<string, unknown>;
};

type Entries = ReturnType<typeof entryExports>;
let entries: Entries;
beforeAll(() => {
  entries = entryExports(ROOT);
}, 120_000);

describe("gate 2: one name, one entry", () => {
  /**
   * Names that are deliberately reachable from two entries, each with its
   * reason. This list may only SHRINK: a name that stops colliding must be
   * deleted from it (the second test), and a new collision is never added here
   * without a reviewer reading the reason.
   */
  const SHARED: Readonly<Record<string, string>> = {
    experimental_agent:
      "generic builder in testbud/spec; testbud/harness/claude-code re-exports it typed against Claude Code's tool catalog. Goes away with #517 (tools typed from the declared harnesses, not from the import path).",
    experimental_skill: "same pair as experimental_agent; goes away with #517.",
  };

  function homes(): Map<string, string[]> {
    const byName = new Map<string, string[]>();
    for (const [key, e] of entries) {
      for (const name of new Set([...e.values.keys(), ...e.types])) {
        byName.set(name, [...(byName.get(name) ?? []), key]);
      }
    }
    return byName;
  }

  test("no runtime or type name is exported by two entries (bar the reasoned list)", () => {
    const collisions = [...homes()]
      .filter(([name, keys]) => keys.length > 1 && !(name in SHARED))
      .map(([name, keys]) => `${name}: ${keys.join(", ")}`);
    assert.deepEqual(
      collisions,
      [],
      "a name has ONE home: move it to its audience's entry and delete the other export",
    );
  });

  test("every name on the shared list still collides (delete it when it stops)", () => {
    const byName = homes();
    for (const name of Object.keys(SHARED)) {
      assert.ok(
        (byName.get(name) ?? []).length > 1,
        `${name} is exported by one entry now: delete it from SHARED`,
      );
    }
  });

  test("the matcher entries export nothing, so they cannot collide", () => {
    for (const key of ["./vitest", "./jest"]) {
      const e = entries.get(key);
      assert.ok(e, `${key} is an entry`);
      assert.equal(e.values.size + e.types.size, 0, `${key} re-exports a name`);
    }
  });
});

describe("gate 3: a function budget per entry", () => {
  interface Budget {
    entries: Record<
      string,
      { ceiling: number; grandfathered: string[]; unnameable?: number }
    >;
  }
  const budget = JSON.parse(
    readFileSync(join(ROOT, "api-surface", "budget.json"), "utf-8"),
  ) as Budget;

  test("budget.json has exactly one row per entry", () => {
    assert.deepEqual(
      Object.keys(budget.entries).sort(),
      Object.keys(pkg.exports).sort(),
    );
  });

  test("an entry with ten functions or fewer has no grandfather list; its ceiling is its count", () => {
    for (const [key, e] of entries) {
      const n = stableBudgetNames(e).length;
      const row = budget.entries[key];
      assert.ok(row, `${key} has a budget row`);
      if (n <= 10) {
        assert.deepEqual(
          row.grandfathered,
          [],
          `${key}: nothing to grandfather`,
        );
      }
    }
  });

  test("each entry's runtime exports fit ceiling + grandfathered, and the lists only shrink", () => {
    for (const [key, e] of entries) {
      const row = budget.entries[key];
      assert.ok(row, `${key} has a budget row`);
      const names = stableBudgetNames(e);
      const exported = new Set(names);

      const gone = row.grandfathered.filter((n) => !exported.has(n));
      assert.deepEqual(
        gone,
        [],
        `${key}: ${gone.join(", ")} no longer exported: delete from grandfathered in api-surface/budget.json`,
      );

      const counted = names.filter((n) => !row.grandfathered.includes(n));
      assert.ok(
        counted.length <= row.ceiling,
        `${key} exports ${String(counted.length)} functions past its grandfathered ones, over its ceiling of ${String(row.ceiling)}: ` +
          `a new export must move to its audience's entry or replace one (${counted.slice(-3).join(", ")}...). ` +
          `Do not grow the grandfather list; raise the ceiling only for a move between entries, recorded as "raise" on the row.`,
      );
      assert.ok(
        counted.length >= row.ceiling,
        `${key} is under its ceiling (${String(counted.length)} < ${String(row.ceiling)}): lower the ceiling to ${String(counted.length)} in api-surface/budget.json so the room is not spent later`,
      );
    }
  });

  test("a grandfather list never holds more names than the entry is over its ceiling", () => {
    // Together with the test above this is "the list may only shrink": growing it
    // means un-grandfathering a name that is still exported, which lands it back
    // in the count and trips the ceiling.
    for (const [key, e] of entries) {
      const row = budget.entries[key];
      assert.ok(row, `${key} has a budget row`);
      const over = Math.max(0, stableBudgetNames(e).length - row.ceiling);
      assert.ok(
        row.grandfathered.length <= over,
        `${key}: ${String(row.grandfathered.length)} grandfathered but only ${String(over)} over the ceiling`,
      );
    }
  });

  test("each entry's unnameable types equal its budget count", () => {
    // A type a public signature uses but no entry exports: api-extractor writes
    // one `ae-forgotten-export` line per such type into the committed report.
    // The count may only fall (scripts/check-budget-shrink.mjs); here it must
    // also equal the report, so a fall is banked and cannot be spent later.
    for (const key of Object.keys(pkg.exports)) {
      const row = budget.entries[key];
      assert.ok(row, `${key} has a budget row`);
      const report = join(
        ROOT,
        "api-surface",
        `${key === "." ? "testbud" : `testbud-${key.slice(2).replaceAll("/", "-")}`}.api.md`,
      );
      assert.ok(existsSync(report), `${key}: its report ${report} exists`);
      const n = readFileSync(report, "utf-8")
        .split("\n")
        .filter((l) => l.includes("(ae-forgotten-export)")).length;
      assert.equal(
        row.unnameable,
        n,
        `${key}: ${String(n)} unnameable types in its report, budget says ${String(row.unnameable)}. ` +
          (n > (row.unnameable ?? 0)
            ? "Export the new type from the entry whose signature uses it."
            : `Lower "unnameable" to ${String(n)} in api-surface/budget.json.`),
      );
    }
  });

  test("the members of check count toward the root", () => {
    const root = entries.get(".");
    assert.ok(root);
    const names = stableBudgetNames(root);
    assert.ok(names.includes("check.tool"), "check.tool is counted");
    assert.ok(
      !names.includes("check"),
      "the object itself is the door, not a function",
    );
  });
});

describe("gate 4: the entry table lists every entry", () => {
  // The one list of entries: the table in docs/api/README.md.
  const md = readFileSync(join(ROOT, "docs/api/README.md"), "utf-8");
  const rows = md
    .split("\n")
    .filter((l) => /^\|\s*`testbud/.test(l))
    .map((l) => l.split("|").map((c) => c.trim()))
    .flatMap((cells) =>
      (cells[1] ?? "").split(",").map((entry) => ({
        entry: entry.replace(/`/g, "").trim(),
        audience: cells[2] ?? "",
        page: /\]\(([^)#]+)\)/.exec(cells[3] ?? "")?.[1] ?? "",
        stability: cells.at(-2) ?? "",
      })),
    );

  test("the table's entries equal package.json exports", () => {
    const subpath = (e: string): string =>
      e === "testbud" ? "." : "./" + e.replace(/^testbud\//, "");
    assert.deepEqual(
      rows.map((r) => subpath(r.entry)).sort(),
      Object.keys(pkg.exports).sort(),
      "the entry table in docs/api/README.md and package.json `exports` must list the same entries",
    );
  });

  test("every row names an audience and one of stable / beta / internal", () => {
    for (const r of rows) {
      assert.ok(r.audience.length > 0, `${r.entry}: audience`);
      assert.match(
        r.stability,
        /^(stable|beta|internal)$/,
        `${r.entry}: stability`,
      );
    }
  });

  test("a beta entry's own page says so under its title", () => {
    for (const r of rows) {
      const top = readFileSync(join(ROOT, "docs/api", r.page), "utf-8")
        .split("\n")
        .slice(0, 5)
        .join("\n");
      // Guards: a reader landing on a beta entry's page from search is told it is beta.
      assert.equal(
        top.includes("**Beta.**"),
        r.stability === "beta",
        `docs/api/${r.page}: a **Beta.** banner under the title iff ${r.entry} is beta`,
      );
    }
  });
});

describe("gate 1: every export carries a release tag", () => {
  function fixture(dts: string): { ok: boolean; messages: string[] } {
    const dir = mkdtempSync(join(tmpdir(), "release-tag-"));
    try {
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "fixture", version: "1.0.0" }),
      );
      writeFileSync(
        join(dir, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: { module: "Node16", moduleResolution: "Node16" },
          include: ["*.d.ts"],
        }),
      );
      writeFileSync(join(dir, "entry.d.ts"), dts);
      mkdirSync(join(dir, "temp"));
      mkdirSync(join(dir, "api-surface"));
      const messages: string[] = [];
      const result = Extractor.invoke(
        configFor(dir, { name: "fixture", dts: "entry.d.ts" }),
        {
          localBuild: true,
          messageCallback: (m) => {
            if (m.logLevel === "error") messages.push(m.text);
          },
        },
      );
      return { ok: result.succeeded, messages };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test("an untagged export fails, naming the declaration", () => {
    const r = fixture(
      "/** Tagged. @public */\nexport declare function tagged(): void;\n" +
        "export declare function untagged(): void;\n",
    );
    assert.equal(r.ok, false);
    assert.ok(
      r.messages.some((m) => /untagged.*release tag/.test(m)),
      r.messages.join("\n"),
    );
  });

  test("@public, @beta and @alpha each satisfy it", () => {
    const r = fixture(
      "/** @public */\nexport declare const a: 1;\n" +
        "/** @beta */\nexport declare const experimental_b: 2;\n" +
        "/** @alpha */\nexport declare const experimental_c: 3;\n",
    );
    assert.deepEqual(r.messages, []);
    assert.equal(r.ok, true);
  });

  test("the built .d.ts of a public signature naming a stripped @internal type fails check-dist-types", () => {
    const run = (internal: boolean): number => {
      const dir = mkdtempSync(join(tmpdir(), "dist-types-"));
      try {
        mkdirSync(join(dir, "src"));
        writeFileSync(
          join(dir, "package.json"),
          JSON.stringify({ name: "fixture", exports: { ".": "./dist/b.js" } }),
        );
        writeFileSync(
          join(dir, "src", "a.ts"),
          `${internal ? "/** @internal */\n" : "/** @public */\n"}export type Hidden = { readonly x: 1 };\n`,
        );
        writeFileSync(
          join(dir, "src", "b.ts"),
          'import type { Hidden } from "./a.js";\n/** @public */\nexport function f(): Hidden {\n  return { x: 1 };\n}\n',
        );
        const tsc = join(ROOT, "node_modules", ".bin", "tsc");
        const built = spawnSync(
          tsc,
          [
            "--declaration",
            "--stripInternal",
            "--module",
            "node16",
            "--moduleResolution",
            "node16",
            "--target",
            "es2022",
            "--strict",
            // Skip checking lib .d.ts files (4 s -> 0.7 s); the fixture's own .ts is still checked and emitted.
            "--skipLibCheck",
            "--outDir",
            join(dir, "dist"),
            join(dir, "src", "a.ts"),
            join(dir, "src", "b.ts"),
          ],
          { encoding: "utf8" },
        );
        assert.equal(built.status, 0, built.stdout + built.stderr);
        return (
          spawnSync(
            process.execPath,
            [join(dirname(__filename), "check-dist-types.mjs"), dir],
            { encoding: "utf8" },
          ).status ?? -1
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    assert.equal(
      run(true),
      1,
      "a stripped @internal type in a public signature must fail",
    );
    assert.equal(run(false), 0, "the same shape, tagged @public, passes");
  });
});

describe("entryExports: type-only re-exports are types, not runtime exports", () => {
  test("`export type { C }` of a class does not count against the budget, `export { C }` does", () => {
    const dir = mkdtempSync(join(tmpdir(), "type-only-"));
    try {
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({
          name: "fx",
          type: "module",
          exports: { "./a": "./a.ts", "./b": "./b.ts" },
        }),
      );
      writeFileSync(
        join(dir, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: { module: "nodenext", strict: true },
        }),
      );
      writeFileSync(
        join(dir, "impl.ts"),
        "export class C {}\nexport function f() {}\n",
      );
      writeFileSync(
        join(dir, "a.ts"),
        'export type { C } from "./impl.js";\nexport { f } from "./impl.js";\n',
      );
      writeFileSync(join(dir, "b.ts"), 'export { C } from "./impl.js";\n');
      const e = entryExports(dir);
      assert.deepEqual([...(e.get("./a")?.values.keys() ?? [])], ["f"]);
      assert.equal(e.get("./a")?.types.has("C"), true);
      assert.deepEqual([...(e.get("./b")?.values.keys() ?? [])], ["C"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
