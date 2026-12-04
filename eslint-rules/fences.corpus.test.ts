/**
 * The rule-layer fences, run through the REAL `eslint.config.mjs` over planted
 * files — the proof that the config wires each fence onto the paths it claims,
 * which a RuleTester case (the rule with options handed to it) cannot show.
 *
 * Each case plants one file at a path and asserts which fence fires. The
 * planted code never exists on disk: `lintText` with a `filePath` classifies it
 * by path, the type-aware parser service is switched off (no fence needs types)
 * and `ruleFilter` keeps only the fences, so the suite runs in seconds rather
 * than the full lint's minutes. The IMPORT fence (`boundaries`) needs the files
 * it resolves to exist, so its planted matrix lives with `layers()` in
 * `packages/eslint-config/index.test.ts`; the last case here checks that this
 * repo's config hands `layers()` the rule layer at all.
 */
import { ESLint } from "eslint";
import { minimatch } from "minimatch";
import { describe, expect, it } from "vitest";

const FENCES = new Set([
  "local/no-rule-ids",
  "local/no-group-names",
  "local/no-kit-names",
  "local/frame-mint",
  "local/harness-scope",
  "no-restricted-syntax",
  "no-restricted-imports",
]);

const eslint = new ESLint({
  overrideConfig: [
    {
      files: ["src/**/*.ts"],
      languageOptions: {
        parserOptions: { projectService: false, project: null },
      },
    },
  ],
  ruleFilter: ({ ruleId }) => FENCES.has(ruleId),
});

/** The fence findings a planted file at `path` gets, as `rule: name` lines. */
async function fired(path: string, code: string): Promise<readonly string[]> {
  const [result] = await eslint.lintText(code, { filePath: path });
  return (result?.messages ?? []).map(
    (m) => `${m.ruleId ?? "fatal"}: ${m.message.split('"')[1] ?? m.message}`,
  );
}

const SPELLS_ID = 'export const on = (id: string) => id === "hook-events";\n';
const OWN_ID = 'export const id = "skill-resource-resolves";\n';
const GROUP_TYPE =
  "export interface ExperimentalRuleResult { readonly n: number }\n";

describe("local/no-rule-ids — where an id may be spelled", () => {
  it.each([
    ["the domain", "src/core/planted.ts"],
    ["an app file", "src/planted.ts"],
    ["the composition root (roots are not exempt)", "src/cli-main.ts"],
    ["a test of generic code (tests are not exempt)", "src/planted.test.ts"],
    ["another rule's module", "src/rules/skill-resource-resolves.ts"],
    ["the group record", "src/rules/groups.ts"],
  ])("refused in %s", async (_where, path) => {
    expect(await fired(path, SPELLS_ID)).toContain(
      "local/no-rule-ids: hook-events",
    );
  });

  it.each([
    ["the rule's own module", "src/rules/skill-resource-resolves.ts"],
    [
      "the rule's own colocated test",
      "src/rules/skill-resource-resolves.test.ts",
    ],
    ["the set, which still holds the unmigrated rows", "src/rules/index.ts"],
  ])("allowed in %s", async (_where, path) => {
    expect(await fired(path, OWN_ID)).toEqual([]);
  });

  it("an identifier named after a rule is refused in a contract file", async () => {
    expect(
      await fired("src/scan.ts", "export const skillResourceResolvesN = 1;\n"),
    ).toContain("local/no-rule-ids: skill-resource-resolves");
  });

  it("…and left to review in a domain detector, which is named after what it detects", async () => {
    expect(
      await fired(
        "src/core/planted.ts",
        "export const lethalTrifectaIssues = 1;\n",
      ),
    ).toEqual([]);
  });

  it("an English-word id is left out of the string half", async () => {
    expect(
      await fired("src/core/planted.ts", 'export const s = "coverage";\n'),
    ).toEqual([]);
  });
});

describe("local/no-group-names — generic code never names a group", () => {
  it.each([
    ["the domain", "src/core/planted.ts"],
    ["an app file (the PR #387 shape)", "src/audit-report.ts"],
    ["the composition root", "src/cli-main.ts"],
  ])("refused in %s", async (_where, path) => {
    expect(await fired(path, GROUP_TYPE)).toContain(
      "local/no-group-names: ExperimentalRuleResult",
    );
  });

  it.each([
    ["the rule layer, where groups are data", "src/rules/groups.ts"],
    ["a test", "src/planted.test.ts"],
  ])("allowed in %s", async (_where, path) => {
    expect(await fired(path, GROUP_TYPE)).toEqual([]);
  });
});

describe("local/frame-mint — only applyRules mints a FilteredScan", () => {
  const MINT = "export const f = (s: object) => s as FilteredScan<object>;\n";

  it("an `as FilteredScan` in a renderer is refused", async () => {
    expect(await fired("src/audit-report.ts", MINT)).toEqual([
      expect.stringMatching(/^local\/frame-mint/),
    ]);
  });

  it("…and allowed in the one file that mints it", async () => {
    expect(await fired("src/core/apply-rules.ts", MINT)).toEqual([]);
  });
});

describe("no-restricted-syntax — a scorer never reads `.ungraded`", () => {
  const READ =
    "export const n = (r: { ungraded: unknown[] }) => r.ungraded.length;\n";

  it("refused in a scorer", async () => {
    expect(await fired("src/score-core.ts", READ)).toEqual([
      expect.stringMatching(/^no-restricted-syntax/),
    ]);
  });

  it("allowed in a renderer", async () => {
    expect(await fired("src/audit-report.ts", READ)).toEqual([]);
  });
});

describe("boundaries — this repo's config declares the rule layer", () => {
  it("a file in src/rules/ is in the `rule` category, and the set files in `ruleset`", async () => {
    const config = (await eslint.calculateConfigForFile(
      "src/rules/index.ts",
    )) as { settings: Record<string, unknown> };
    expect(config.settings["boundaries/files"]).toContainEqual(
      expect.objectContaining({ category: "rule", pattern: "src/rules/*.ts" }),
    );
    expect(config.settings["boundaries/files"]).toContainEqual(
      expect.objectContaining({
        category: "ruleset",
        pattern: "src/rules/{index,groups}.ts",
      }),
    );
  });
});

describe("local/no-kit-names — rule-proof's generic files spell no linter kit", () => {
  const BRANCH =
    'export const pick = (r: { linter: string }) => r.linter === "eslint";\n';
  const TABLE = "export const ruffKitTable = {};\n";

  it.each([
    ["the steps", "src/core/rule-proof/run.ts", BRANCH],
    ["a port", "src/core/rule-proof/port.ts", TABLE],
  ])("refused in %s", async (_where, path, code) => {
    expect(await fired(path, code)).toEqual([
      expect.stringMatching(/^local\/no-kit-names/),
    ]);
  });

  it.each([
    ["the kit itself", "src/core/rule-proof/kits/eslint.ts"],
    ["the kit set", "src/core/rule-proof/kits/index.ts"],
    ["the entry root", "src/entries/rule-proof.ts"],
  ])("allowed in %s", async (_where, path) => {
    expect(await fired(path, BRANCH)).toEqual([]);
  });
});

describe("boundaries — a package entry is a composition root", () => {
  it("src/entries/**/*.ts is in the `root` category", async () => {
    const config = (await eslint.calculateConfigForFile(
      "src/entries/rule-proof.ts",
    )) as { settings: Record<string, unknown> };
    const files = config.settings["boundaries/files"] as readonly {
      category: string;
      pattern: string;
    }[];
    const root = files.find((f) => f.category === "root");
    // Guards: every entry module, one or two levels deep, is a composition
    // root (the contract), whatever else the root pattern also names.
    expect(root).toBeDefined();
    for (const entry of [
      "src/entries/rule-proof.ts",
      "src/entries/hook/testing.ts",
    ]) {
      expect(minimatch(entry, root?.pattern ?? "")).toBe(true);
    }
  });
});

describe("local/harness-scope — a test reaches a harness only through the suite", () => {
  const PICKS =
    'import { defaultAdapter } from "./adapter-registry.js";\n' +
    'import { ADAPTERS } from "./adapter-registry.js";\n' +
    "export const a = ADAPTERS[0];\n" +
    "export const [b] = ADAPTERS;\n" +
    "export const c = ADAPTERS.find((x) => x.shellHooks);\n";
  const OWN = 'import { codexAdapter } from "./adapter.js";\n';
  const FOREIGN =
    'import { claudeCodeAdapter } from "../claude-code/adapter.js";\n';

  it("refuses each pick in a generic test, one finding per site", async () => {
    // Guards: four sites, four findings — not one per file.
    expect(await fired("src/planted.test.ts", PICKS)).toEqual(
      Array.from({ length: 4 }, () =>
        expect.stringMatching(/^local\/harness-scope/),
      ),
    );
  });

  it("refuses a concrete adapter outside its own directory", async () => {
    expect(await fired("src/planted.test.ts", OWN)).toEqual([
      expect.stringMatching(/^local\/harness-scope/),
    ]);
    expect(await fired("src/adapters/codex/planted.test.ts", FOREIGN)).toEqual([
      expect.stringMatching(/^local\/harness-scope/),
    ]);
  });

  it.each([
    ["the adapter's own directory", "src/adapters/codex/planted.test.ts", OWN],
    ["the registry binding", "src/testing/harnesses.test-support.ts", PICKS],
    [
      "a test iterating the registry",
      "src/planted.test.ts",
      'import { ADAPTERS } from "./adapter-registry.js";\nexport const n = ADAPTERS.map((a) => a.name);\n',
    ],
  ])("allowed in %s", async (_where, path, code) => {
    expect(await fired(path, code)).toEqual([]);
  });
});

describe("boundaries — a harness adapter imports vigiles only through the kit (#993)", () => {
  // The import fences need the files a planted import resolves to, so every
  // planted import below points at a real module; the planted file itself is
  // only a path.
  const imports = new ESLint({
    overrideConfig: [
      {
        files: ["src/**/*.ts"],
        languageOptions: {
          parserOptions: { projectService: false, project: null },
        },
      },
    ],
    ruleFilter: ({ ruleId }) =>
      ruleId === "boundaries/dependencies" ||
      ruleId === "no-restricted-imports",
  });
  const findings = async (path: string, code: string) => {
    const [result] = await imports.lintText(code, { filePath: path });
    return (result?.messages ?? []).map((m) => m.ruleId ?? "fatal");
  };
  const ADAPTER = "src/adapters/codex/planted.ts";
  const APP_IMPORT = 'import { scanPlugin } from "../../scan.js";\n';
  const CORE_TYPE =
    'import type { HarnessAdapter } from "../../core/adapter.js";\n';
  const KIT_VALUE =
    'import { layoutClaims } from "../../entries/harness/kit.js";\n';
  const KIT_TYPE =
    'import type { PluginLayout } from "../../entries/harness/kit.js";\n';

  it.each([
    ["an app module", APP_IMPORT],
    ["a core type (import type is no exception)", CORE_TYPE],
  ])("an adapter importing %s is refused", async (_what, code) => {
    // Guards: one finding per import, from the boundaries policy.
    expect(await findings(ADAPTER, code)).toEqual(["boundaries/dependencies"]);
  });

  it.each([
    ["a kit value", ADAPTER, KIT_VALUE],
    ["a kit type", ADAPTER, KIT_TYPE],
    [
      "an app module from an adapter's test",
      "src/adapters/codex/planted.test.ts",
      APP_IMPORT,
    ],
    [
      "a core type from the host adapter",
      "src/host/planted.ts",
      CORE_TYPE.replace("../../", "../"),
    ],
  ])("%s passes", async (_what, path, code) => {
    expect(await findings(path, code)).toEqual([]);
  });

  it("the kit never imports a harness adapter", async () => {
    expect(
      await findings(
        "src/entries/harness/kit.ts",
        'export { codexAdapter } from "../../adapters/codex/adapter.js";\n',
      ),
    ).toEqual(["boundaries/dependencies"]);
  });
});

describe("the rule port carries facts, not verdicts", () => {
  const PORT = "src/core/rule.ts";

  it("refuses a detector's finding type in the port", async () => {
    // Guards: a verdict type in ScanInput is refused at its import.
    expect(
      await fired(
        PORT,
        'import type { AllowedToolTypo } from "./skill-allowed-tools.js";\nexport type T = AllowedToolTypo;\n',
      ),
    ).toEqual([
      expect.stringMatching(
        /^no-restricted-imports: '\.\/skill-allowed-tools\.js'/,
      ),
    ]);
  });

  it("refuses a port field named after a rule", async () => {
    // Guards: the port is a contract file, so the identifier half of the id fence covers it.
    expect(
      await fired(PORT, "export const skillAllowedToolsTypoCount = 0;\n"),
    ).toEqual(["local/no-rule-ids: skill-allowed-tools-typo"]);
  });

  it("allows a model module's type", async () => {
    // Guards: a fact about the loaded harness may cross into the port.
    expect(
      await fired(
        PORT,
        'import type { AllowedToolEntry } from "./allowed-tools.js";\nexport type T = AllowedToolEntry;\n',
      ),
    ).toEqual([]);
  });

  it("leaves other core files alone", async () => {
    // Guards: the fence is the port's, not core's: a rule module may import a detector.
    expect(
      await fired(
        "src/core/planted.ts",
        'import type { AllowedToolTypo } from "./skill-allowed-tools.js";\nexport type T = AllowedToolTypo;\n',
      ),
    ).toEqual([]);
  });
});
