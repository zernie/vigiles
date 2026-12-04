/**
 * The config SCHEMA and its messages (`src/core/config-schema.ts`).
 *
 * Two things are under test and they fail differently, so they are asserted
 * apart. The SHAPE decides what is accepted — every case here carries the
 * accepted spelling beside the rejected one, because a schema that rejects
 * everything and a schema that rejects the right thing look identical from the
 * failing side. The MESSAGES decide whether a rejection is usable, and they are
 * asserted on their exact text: the bar this replaced is a real line that was
 * already good (`✗ Unknown harness "claud-code". Known: claude-code, codex.`),
 * and a schema library's default output is worse than it on both counts — no
 * candidate list, and one line per union branch. Asserting the wording is how a
 * regression back to the library default is caught.
 *
 * Model-free, IO-free.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import * as Result from "effect/Result";

import {
  configFor,
  formatConfigIssues as formatIssues,
  parsePresetFlags as parsePresetNames,
  type ConfigIssue,
} from "./config-schema.js";
import { foldedRuleMessages } from "./config-migrations.js";
import { presetRulesOf } from "./presets.js";
import { defaultSeverities } from "./rule.js";
import { loadConfig as loadConfigFor } from "./validate.js";
import { RULES, RULE_GROUPS } from "../rules/index.js";

/** The config built over the shipped rule set, as the CLI builds it. */
const CONFIG = configFor(RULES, RULE_GROUPS);
const parseVigilesConfig = (raw: unknown, extra?: readonly string[]) =>
  CONFIG.parse(raw, extra);
const vigilesConfigSchema = {
  safeParse: (raw: unknown) => CONFIG.parse(raw),
  parse: (raw: unknown) => {
    const r = CONFIG.parse(raw);
    if (!r.success) throw new Error(formatConfigIssues(r.error.issues)[0]);
    return r.data;
  },
};
const formatConfigIssues = (issues: readonly ConfigIssue[]) =>
  formatIssues(CONFIG.schema, issues);
const parsePresetFlags = (values: readonly string[]) =>
  parsePresetNames(CONFIG.presetNames, values);
const loadConfig = (dir: string) => loadConfigFor(CONFIG, dir);
const presetRules = presetRulesOf(RULES, RULE_GROUPS);
/** The rules each preset sets, read off the groups. */
const idsIn = (preset: string) =>
  RULES.map((r) => r.id).filter((id) => id in presetRules(preset));
const RECOMMENDED_RULES = idsIn("vigiles:recommended");
/** Each rule's shipped default, as the parsed config spells it. */
const DEFAULT_OF = defaultSeverities(RULES);
const EXPERIMENTAL_RULES = idsIn("vigiles:experimental");
import { makeTmpDir, cleanupTmpDir } from "./test-utils.js";

/** A rule that takes a plain severity and no options. */
const PLAIN =
  RULES.find((r) => r.detector === "findDeprecatedKeyFiles")?.id ?? "";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

/** The formatted problems for a config, or `[]` when it parses. */
function problems(config: unknown): string[] {
  const r = vigilesConfigSchema.safeParse(config);
  return r.success ? [] : formatConfigIssues(r.error.issues);
}

// ---------------------------------------------------------------------------
// Shape
// ---------------------------------------------------------------------------

test("the new harness shape parses, with and without roots", () => {
  assert.deepEqual(
    vigilesConfigSchema.parse({
      harnesses: { "claude-code": { roots: [".ai"] }, codex: {} },
    }).harnesses,
    { "claude-code": { roots: [".ai"] }, codex: {} },
  );
});

/**
 * 🔴 THE KEY ORDER IS PRESERVED, and something depends on it: the first key is
 * the PRIMARY harness, the one whose dialect the report is rendered in. JS
 * preserves string-key insertion order, and this pins it rather than trusting a
 * language guarantee nobody re-reads.
 */
test("declaration order survives parsing", () => {
  const parsed = vigilesConfigSchema.parse({
    harnesses: { codex: {}, "claude-code": { roots: [".ai"] } },
  });
  assert.deepEqual(Object.keys(parsed.harnesses ?? {}), [
    "codex",
    "claude-code",
  ]);
});

test("an unknown key inside a harness declaration is refused", () => {
  // The accepted spelling first, so this cannot pass by refusing everything.
  assert.deepEqual(problems({ harnesses: { codex: { roots: [".ai"] } } }), []);
  assert.deepEqual(problems({ harnesses: { codex: { root: ".ai" } } }), [
    '.vigilesrc.json: unknown key "root" in harnesses.codex. Did you mean "roots"?',
  ]);
});

/**
 * 🔴 `$schema` IS ACCEPTED, AND STRICTNESS IS STILL ON — the two halves of one
 * fix, asserted together because either alone is a different bug.
 *
 * The first half is the defect: the tool publishes `dist/vigilesrc.schema.json`
 * for editors, whose own `$id` is the unpkg URL a reader pastes, and the
 * documented way to point a document at a JSON Schema — a `"$schema"` key —
 * exited 2 with `unknown key "$schema"`. The second half is what stops the fix
 * from being "turn strictness off": a key that really is unknown must still be
 * refused, with its message intact.
 */
test("$schema is accepted and ignored, while a genuinely unknown key still fails", () => {
  const withPointer = {
    $schema: "https://unpkg.com/vigiles/dist/vigilesrc.schema.json",
    harnesses: { "claude-code": { roots: [".ai"] } },
  };
  assert.deepEqual(problems(withPointer), []);
  // Accepted, not acted on: the rest parses exactly as it would without it.
  assert.deepEqual(vigilesConfigSchema.parse(withPointer).harnesses, {
    "claude-code": { roots: [".ai"] },
  });

  // The other half. A neighbouring `$`-prefixed key is NOT excused, and neither
  // is an ordinary typo — strictness is intact, exactly one key wider.
  assert.deepEqual(problems({ $schemas: "x" }), [
    '.vigilesrc.json: unknown key "$schemas" in (top level). Did you mean "$schema"?',
  ]);
  assert.deepEqual(problems({ harnessez: {} }), [
    '.vigilesrc.json: unknown key "harnessez" in (top level). Did you mean "harnesses"?',
  ]);
});

/**
 * The candidate list is derived from the schema's shape, so adding a key to the
 * shape edits every "Known: …" message. `$schema` is declared LAST for exactly
 * that reason — it lands past the display cap, so a misspelling of a real key
 * still gets the same twelve names it got before.
 */
test("declaring $schema does not push a real candidate out of the suggestion list", () => {
  const far = problems({ zzzzzzzzzzzz: 1 });
  assert.equal(far.length, 1);
  assert.match(far[0], /Known: ruleMarkers, rules, files/);
  assert.doesNotMatch(far[0], /\$schema/);
});

/**
 * ⚠️ THE HARNESS NAME IS NOT CHECKED HERE, and that is deliberate rather than a
 * gap. `resolveDeclaredHarnesses` resolves the key against the adapter registry
 * and throws the existing `Unknown harness "claud-code". Known: …` — a message
 * this schema cannot produce without `core/` importing the registry, which the
 * `core-not-adapter` boundary forbids. Two places deciding what an unknown
 * harness name means is how the two wordings would drift.
 */
test("an unknown harness NAME passes the schema — the registry owns that", () => {
  assert.deepEqual(problems({ harnesses: { "claud-code": {} } }), []);
});

test("a bare string is a one-element list, not a string spread char-by-char", () => {
  assert.deepEqual(
    vigilesConfigSchema.parse({ harnesses: { codex: { roots: ".ai" } } })
      .harnesses?.codex.roots,
    [".ai"],
  );
});

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

/**
 * 🔴 A NEAR-MISS REPLACES THE CANDIDATE LIST RATHER THAN JOINING IT.
 *
 * `rules` has 32 keys. Printing all of them beside `Did you mean "spec-refs"?`
 * buries the one line that is the answer, so the suggestion wins when there is
 * one — and the list is printed only when there is not, which is the case where
 * the list IS the answer.
 */
test("an unknown key suggests the near-miss instead of listing every candidate", () => {
  assert.deepEqual(problems({ rules: { "spec-ref": "error" } }), [
    '.vigilesrc.json: unknown key "spec-ref" in rules. Did you mean "spec-refs"?',
  ]);
  const far = problems({ rules: { zzzzzzzzzzzz: "warn" } });
  assert.equal(far.length, 1);
  assert.doesNotMatch(far[0], /Did you mean/);
  const shown = /Known: (.*), … and (\d+) more\.$/.exec(far[0]);
  assert.ok(shown, far[0]);
  // Capped, with the remainder COUNTED rather than dropped — a silently short
  // list would read as "these are all of them".
  assert.equal(shown[1].split(", ").length + Number(shown[2]), RULES.length);
});

test("an unknown top-level key names the near-miss", () => {
  assert.deepEqual(problems({ harnessez: {} }), [
    '.vigilesrc.json: unknown key "harnessez" in (top level). Did you mean "harnesses"?',
  ]);
});

/**
 * 🔴 ONE LINE PER PROBLEM, not one per union branch.
 *
 * Zod reports a failed union as eight nested branch errors — "expected
 * \"warn\"", "expected 0", "expected 1", … — which is the schema explaining its
 * own internals. What a reader needs is the set of things the key takes.
 */
test("a bad value collapses the union cascade into one line", () => {
  assert.deepEqual(problems({ rules: { [PLAIN]: "errr" } }), [
    `.vigilesrc.json: rules.${PLAIN} is not one of the accepted values ` +
      '("warn", "error", false, "off", 0, 1, 2, true).',
  ]);
});

test("two problems are two lines, neither hiding the other", () => {
  assert.deepEqual(problems({ harnessez: {}, bundels: "all" }), [
    '.vigilesrc.json: unknown key "harnessez" in (top level). Did you mean "harnesses"?',
    '.vigilesrc.json: unknown key "bundels" in (top level). Did you mean "bundles"?',
  ]);
});

test("a wrong TYPE says what was expected and what arrived", () => {
  assert.deepEqual(problems({ harnesses: ["claude-code"] }), [
    ".vigilesrc.json: harnesses — Invalid input: expected record, received array.",
  ]);
});

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

/**
 * Parsing `{}` IS the default config — that identity is what lets the type be
 * derived from the schema rather than a hand-written twin. If the schema and a
 * rule's declared default ever disagree, `src/rules/index.test.ts` (which
 * parses `{}` against every rule's `defaultSeverity`) is the second place it
 * shows.
 */
test("an empty config parses to the shipped defaults", () => {
  const d = vigilesConfigSchema.parse({});
  assert.deepEqual(d.files, ["CLAUDE.md"]);
  assert.deepEqual(d.ruleMarkers, ["headings", "checkboxes"]);
  assert.equal(d.rules["spec-refs"], "error");
  assert.equal(d.rules["doc-refs"], false);
  assert.equal(Object.keys(d.rules).length, 42);
  assert.equal(d.rules["deprecated-key-files"], "warn");
  assert.equal(d.harnesses, undefined, "no declaration means auto-detect");
});

// ---------------------------------------------------------------------------
// Presets — `"extends": "vigiles:recommended"` (the ESLint model)
// ---------------------------------------------------------------------------

/**
 * WHY A PRESET AND NOT NINE WRITTEN LINES. `init` used to make the structural
 * rules gate by WRITING each one at `error` into a new repo's config, because
 * every rule's built-in default is `warn`. A repo set up before a rule joined
 * that group therefore never got it from an upgrade: the nine lines were a
 * snapshot of the group on the day `init` ran (#338). A preset is read at load
 * time, so a repo that extends it follows the group as vigiles ships it.
 */
test("extends vigiles:recommended raises exactly the preset's rules, capped at their ceiling", () => {
  const r = parseVigilesConfig({ extends: "vigiles:recommended" });
  assert.ok(r.success, "the preset name parses");
  const set = presetRules("vigiles:recommended");
  for (const name of RECOMMENDED_RULES) {
    assert.equal(
      r.data.rules[name],
      set[name],
      `${name} is raised by the preset`,
    );
  }
  // Guards #950: the preset gates at error, but never a heuristic rule.
  assert.ok(Object.values(set).includes("error"), "the preset gates");
  // A rule outside the preset keeps its built-in default.
  assert.equal(r.data.rules["unmarked-refs"], "warn");
  assert.equal(r.data.rules["doc-refs"], false);
  assert.equal(r.data.extends, "vigiles:recommended");
});

test("an explicit rules entry overrides the preset, in both directions", () => {
  const r = parseVigilesConfig({
    extends: "vigiles:recommended",
    rules: { "hook-events": "warn", "description-overlap": "off" },
  });
  assert.ok(r.success);
  assert.equal(r.data.rules["hook-events"], "warn", "downgraded by the user");
  assert.equal(r.data.rules["description-overlap"], false, "turned off");
  assert.equal(r.data.rules["hook-script-exists"], "error", "rest stays gated");
});

test("without extends, no rule moves off its built-in default", () => {
  const r = parseVigilesConfig({});
  assert.ok(r.success);
  for (const name of RECOMMENDED_RULES) {
    assert.equal(
      r.data.rules[name],
      DEFAULT_OF[name],
      `${name} default is unchanged`,
    );
  }
});

test("an unknown preset name is refused, naming the ones that exist", () => {
  const r = parseVigilesConfig({ extends: "vigiles:recomended" });
  assert.ok(!r.success);
  assert.deepEqual(formatConfigIssues(r.error.issues), [
    '.vigilesrc.json: extends is not one of the accepted values ("vigiles:recommended", "vigiles:experimental", array).',
  ]);
});

// ---------------------------------------------------------------------------
// The experimental group — `vigiles:experimental` and `--preset=`
// ---------------------------------------------------------------------------

test("an experimental rule is OFF by default", () => {
  const r = parseVigilesConfig({});
  assert.ok(r.success);
  for (const name of EXPERIMENTAL_RULES)
    assert.equal(r.data.rules[name], false, `${name} is off by default`);
});

test("extends vigiles:experimental turns the group on at warn — never error", () => {
  const r = parseVigilesConfig({ extends: "vigiles:experimental" });
  assert.ok(r.success);
  for (const name of EXPERIMENTAL_RULES)
    assert.equal(r.data.rules[name], "warn", `${name} on at warn`);
  // It does not touch the structural group.
  for (const name of RECOMMENDED_RULES)
    assert.equal(
      r.data.rules[name],
      DEFAULT_OF[name],
      `${name} keeps its default`,
    );
});

test("extends takes a list: both presets apply, and rules still win", () => {
  const r = parseVigilesConfig({
    extends: ["vigiles:recommended", "vigiles:experimental"],
    rules: { "skill-resource-resolves": "off" },
  });
  assert.ok(r.success);
  assert.equal(r.data.rules["hook-events"], "error");
  assert.equal(r.data.rules["skill-resource-resolves"], false, "rules win");
  assert.deepEqual(r.data.extends, [
    "vigiles:recommended",
    "vigiles:experimental",
  ]);
});

test("a preset passed on top (--preset=) adds to the file's own, under its rules", () => {
  const onTop = parseVigilesConfig({ extends: "vigiles:recommended" }, [
    "vigiles:experimental",
  ]);
  assert.ok(onTop.success);
  assert.equal(onTop.data.rules["hook-events"], "error", "file's preset kept");
  assert.equal(onTop.data.rules["skill-resource-resolves"], "warn", "added");
  assert.equal(
    onTop.data.extends,
    "vigiles:recommended",
    "the parsed extends stays what the file says",
  );
  const userOff = parseVigilesConfig(
    { rules: { "skill-resource-resolves": "off" } },
    ["vigiles:experimental"],
  );
  assert.ok(userOff.success);
  assert.equal(
    userOff.data.rules["skill-resource-resolves"],
    false,
    "an explicit rules entry beats a command-line preset",
  );
  const userError = parseVigilesConfig(
    { rules: { "skill-resource-resolves": "error" } },
    ["vigiles:experimental"],
  );
  assert.ok(userError.success);
  assert.equal(
    userError.data.rules["skill-resource-resolves"],
    "error",
    "and is never downgraded by one either",
  );
});

test("parsePresetFlags: short or prefixed names, comma lists, repeats", () => {
  assert.deepEqual(
    parsePresetFlags(["experimental"]),
    Result.succeed(["vigiles:experimental"]),
  );
  assert.deepEqual(
    parsePresetFlags(["vigiles:experimental"]),
    Result.succeed(["vigiles:experimental"]),
  );
  assert.deepEqual(
    parsePresetFlags(["recommended,experimental"]),
    Result.succeed(["vigiles:recommended", "vigiles:experimental"]),
  );
  assert.deepEqual(
    parsePresetFlags(["experimental", "experimental"]),
    Result.succeed(["vigiles:experimental"]),
  );
  assert.deepEqual(parsePresetFlags([]), Result.succeed([]));
});

test("parsePresetFlags: an unknown or empty name is refused with the valid names", () => {
  const strict = parsePresetFlags(["strict"]);
  assert.ok(Result.isFailure(strict));
  assert.match(strict.failure, /--preset: unknown preset "strict"/);
  // The message is the SAME enum's as the config validator's.
  assert.match(strict.failure, /"vigiles:recommended"\|"vigiles:experimental"/);
  assert.match(strict.failure, /Known: recommended, experimental\./);
  const empty = parsePresetFlags([""]);
  assert.ok(Result.isFailure(empty));
  assert.match(empty.failure, /--preset: needs a name/);
});

test("a bad rule value under a preset is still the rule's own error", () => {
  const r = parseVigilesConfig({
    extends: "vigiles:recommended",
    rules: { "hook-events": "errr" },
  });
  assert.ok(!r.success);
  assert.match(
    formatConfigIssues(r.error.issues)[0] ?? "",
    /rules\.hook-events/,
  );
});

// ---------------------------------------------------------------------------
// context-creep options: per-part limits, and the opt-in absolute ceiling
// ---------------------------------------------------------------------------

test("context-creep takes a bare severity, or [severity, { limits, max }]", () => {
  for (const value of [
    "error",
    "warn",
    false,
    ["error", { max: 40_000 }],
    ["warn", {}],
    ["error", { limits: { instructions: 50_000, "skill-listing": 9_000 } }],
    ["error", { limits: {} }],
  ]) {
    assert.deepEqual(
      problems({ rules: { "context-creep": value } }),
      [],
      JSON.stringify(value),
    );
  }
  const parsed = vigilesConfigSchema.parse({
    rules: { "context-creep": ["error", { max: 40_000 }] },
  });
  assert.deepEqual(parsed.rules?.["context-creep"], ["error", { max: 40_000 }]);
});

test("context-creep keeps its default when unset", () => {
  assert.equal(vigilesConfigSchema.parse({}).rules?.["context-creep"], "error");
});

test("context-creep max and each limit must be a positive integer — each bad value names its key", () => {
  const options = (
    bad: unknown,
  ): readonly [Record<string, unknown>, RegExp][] => [
    [{ max: bad }, /\.1\.max/],
    [{ limits: { instructions: bad } }, /\.1\.limits\.instructions/],
    [{ limits: { "skill-listing": bad } }, /\.1\.limits\.skill-listing/],
  ];
  for (const bad of [0, -5, 1.5, "40000", null]) {
    for (const [opts, names] of options(bad)) {
      const lines = problems({ rules: { "context-creep": ["error", opts] } });
      assert.equal(lines.length, 1, JSON.stringify(opts));
      assert.match(lines[0] ?? "", names, JSON.stringify(opts));
    }
  }
});

test("context-creep options are strict: a misspelt key is refused", () => {
  for (const [opts, key] of [
    [{ maxx: 40_000 }, /maxx/],
    [{ limits: { listing: 9_000 } }, /listing/],
  ] as const) {
    const lines = problems({ rules: { "context-creep": ["error", opts] } });
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? "", key);
  }
});

test('[false, { max }] is refused — an "off" rule has no ceiling to hold', () => {
  assert.notDeepEqual(
    problems({ rules: { "context-creep": [false, { max: 40_000 }] } }),
    [],
  );
});

// ---------------------------------------------------------------------------
// `compile-budget` in `vigiles:recommended` (#350) — one preset, no second tier
// ---------------------------------------------------------------------------

test("compile-budget defaults to warn, and recommended gates it", () => {
  const plain = parseVigilesConfig({});
  assert.ok(plain.success);
  assert.equal(plain.data.rules["compile-budget"], "warn");
  const rec = parseVigilesConfig({ extends: "vigiles:recommended" });
  assert.ok(rec.success);
  assert.equal(rec.data.rules["compile-budget"], "error");
});

// `require-instructions-spec` in `vigiles:recommended`: a repo that extends
// the preset (what `init` writes) gates on a hand-written instruction file; one
// that opted into nothing keeps it off, since `lint` checks a hand-edited file
// as it is (#766); an explicit entry still wins.
test("require-instructions-spec is off by default, and recommended gates it", () => {
  const plain = parseVigilesConfig({});
  assert.ok(plain.success);
  // Guards: zero-config lint asks no hand-written file for a spec (#766).
  assert.equal(plain.data.rules["require-instructions-spec"], false);
  const rec = parseVigilesConfig({ extends: "vigiles:recommended" });
  assert.ok(rec.success);
  assert.equal(rec.data.rules["require-instructions-spec"], "error");
  const off = parseVigilesConfig({
    extends: "vigiles:recommended",
    rules: { "require-instructions-spec": "off" },
  });
  assert.ok(off.success);
  assert.equal(off.data.rules["require-instructions-spec"], false);
});

test("compile-budget takes its thresholds as rule options", () => {
  const r = parseVigilesConfig({
    rules: {
      "compile-budget": ["error", { maxRulesChars: 30000, maxSectionChars: 0 }],
    },
  });
  assert.ok(r.success);
  assert.deepEqual(r.data.rules["compile-budget"], [
    "error",
    { maxRulesChars: 30000, maxSectionChars: 0 },
  ]);
  const bad = parseVigilesConfig({
    rules: { "compile-budget": ["error", { maxRuleChars: 1 }] },
  });
  assert.ok(!bad.success, "a misspelled threshold is refused, not ignored");
});

test("a config naming a folded rule is told which rule reports it now (#361)", () => {
  const [inRules] = foldedRuleMessages({
    rules: { "prefer-compiled-hooks": "warn" },
  });
  assert.match(
    inRules ?? "",
    /rule "prefer-compiled-hooks" was folded into "hand-written-hook"/,
  );
  assert.deepEqual(
    foldedRuleMessages({
      overrides: [
        { files: ["x/**"], rules: { "prefer-compiled-hooks": "off" } },
      ],
    }).length,
    1,
    "an overrides entry names it too",
  );
  assert.deepEqual(
    foldedRuleMessages({ rules: { "hook-script-exists": "error" } }),
    [],
  );
  assert.equal(
    parseVigilesConfig({ rules: { "prefer-compiled-hooks": "warn" } }).success,
    false,
    "the schema itself no longer accepts it",
  );
});

test("loadConfig refuses a folded rule with that message, not 'unknown key'", () => {
  const dir = makeTmpDir("folded-rule");
  try {
    writeFileSync(
      join(dir, ".vigilesrc.json"),
      JSON.stringify({ rules: { "prefer-compiled-hooks": false } }),
    );
    assert.throws(() => loadConfig(dir), /folded into "hand-written-hook"/);
  } finally {
    cleanupTmpDir(dir);
  }
});

/**
 * `hand-written-hook`'s only cure is a compiled hook, written with the
 * `experimental_define*` API — lint must not push users onto an experimental
 * API. So the rule is OFF, in the base defaults and in the preset, until
 * compiled hooks leave experimental (docs/experimental.md, "When the prefix
 * comes off"). `hook-script-exists` is about lines vigiles wrote, so it gates.
 */
test("hand-written-hook is off by default and in vigiles:recommended; hook-script-exists gates", () => {
  assert.equal(vigilesConfigSchema.parse({}).rules["hand-written-hook"], false);
  const r = parseVigilesConfig({ extends: "vigiles:recommended" });
  assert.ok(r.success);
  assert.equal(r.data.rules["hand-written-hook"], false);
  assert.equal(r.data.rules["hook-script-exists"], "error");
});
