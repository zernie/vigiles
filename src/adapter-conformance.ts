/**
 * Adapter conformance kit — the reusable check every `HarnessAdapter` runs, so
 * authoring one is guided and safe rather than "hope it's wired right". It
 * verifies each port is populated AND a behavioural invariant: the adapter's
 * dialect actually drives tool-contract verification (its own built-in tool is
 * accepted). A third-party adapter author runs `conformance.assert(myAdapter)`
 * in their test suite. See `docs/authoring-an-adapter.md`.
 */
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname, basename } from "node:path";

import { keys } from "remeda";
import { z } from "zod";

import type { HarnessAdapter, HarnessTestCaps } from "./core/adapter.js";
import type {
  HarnessTestSpec,
  SpecRefusalKind,
  TestableAdapter,
} from "./core/harness-test-spec.js";
import type { HarnessTestResult } from "./harness-test.js";
import { check } from "./check.js";
import { authoringIssues, verifyToolContract } from "./core/tool-contract.js";
import { loadPlugin } from "./plugin-loader.js";
import type { ViewOf } from "./core/file-view.js";
import {
  dialectVocabularyProblems,
  vocabularyProjectionProblems,
} from "./core/vocabulary-consistency.js";
import { injectableEventsOf } from "./core/event-capability.js";
import { RENDERABLE_SKILL_FRONTMATTER_KEYS } from "./core/dialect.js";
import {
  FRONTMATTER_LENIENCIES,
  type FrontmatterLoadRules,
} from "./core/frontmatter-read.js";
import { SURFACE_KINDS, surfaceDirs } from "./core/layout.js";
import { hookMatcherSubjectProblems } from "./core/matcher-subjects.js";
import { agentFileRuleProblems } from "./core/agent-files.js";
import { makeTmpDir } from "./core/tmp-root.js";
import type { HookProtocol, InitHookCommand } from "./core/hook-protocol.js";
import { normalizeHooks } from "./core/hook-normalize.js";
import {
  initHookCommands,
  mergeInitHooksWith,
  ownedInitCommands,
  type InitHookPlan,
} from "./core/init-hooks.js";

/** The cross-tool instruction file (agents.md) that no one harness owns. */
const CROSS_TOOL_INSTRUCTIONS = "AGENTS.md";

/**
 * The verdict of an adapter conformance check: `ok` is true when the adapter honours every port contract,
 * otherwise `failures` lists one message per broken contract. Returned by the kit's check functions so a
 * third-party adapter's test can assert on it or print it.
 *
 * @public
 */
export interface ConformanceResult {
  readonly ok: boolean;
  readonly failures: readonly string[];
}

/** Every optional path a layout names, with the field it sits in. */
function optionalPaths(
  layout: HarnessAdapter["layout"],
): readonly (readonly [string, string | undefined])[] {
  return [
    ["rulesDir", layout.rulesDir],
    ["outputStyles.dir", layout.outputStyles?.dir],
    ["hookScriptsDir", layout.hookScriptsDir],
    ["hooksConventionPath", layout.hooksConventionPath],
    ["userSurfaceRoot", layout.userSurfaceRoot],
    ["surfaces.skill", layout.surfaces.skill],
    ["surfaces.agent", layout.surfaces.agent],
    ["surfaces.command", layout.surfaces.command],
    ["lspServers.manifestKey", layout.lspServers?.manifestKey],
    ["lspServers.configFile", layout.lspServers?.configFile],
  ];
}

type SettingsValue = Readonly<Record<string, unknown>>;

/** A value as the adapter's codec writes it and reads it back. */
const roundTrip = (
  codec: Readonly<HarnessAdapter["layout"]["settings"]>,
  value: SettingsValue,
): SettingsValue => codec.parse(codec.render(value));

/** Settings holding a user's command, a look-alike, the legacy lines and a foreign key. */
function initHookFixture(
  protocol: HookProtocol,
  first: InitHookCommand,
): SettingsValue {
  const at = (command: string): readonly unknown[] =>
    protocol.registration(first.event, first.matcher, command).hooks[
      first.event
    ] ?? [];
  const commands = [
    "echo mine",
    `${first.command} # mine`,
    ...(protocol.legacyInitHooks ?? []),
  ];
  return {
    unknownKey: { kept: true },
    hooks: { [first.event]: commands.flatMap(at) },
  };
}

/** What the checks read off one merge. */
interface MergeFacts {
  readonly once: SettingsValue;
  readonly idempotent: boolean;
  readonly plan: InitHookPlan;
  readonly first: InitHookCommand;
  readonly legacy: readonly string[];
}

/** One problem per broken promise of the merge. */
function mergeVerdicts(f: MergeFacts): readonly string[] {
  const commands = normalizeHooks(f.once.hooks).map((r) => r.command);
  const count = (c: string): number => commands.filter((x) => x === c).length;
  const checks: readonly (readonly [boolean, string])[] = [
    [f.idempotent, "a second merge changed the settings"],
    [count("echo mine") === 1, "it dropped a user's command"],
    [
      count(`${f.first.command} # mine`) === 1,
      "it dropped a command that only resembles a row",
    ],
    [
      JSON.stringify(f.once.unknownKey) === '{"kept":true}',
      "it dropped a settings key it does not own",
    ],
    [f.legacy.every((l) => count(l) === 0), "it kept a legacy line"],
    [
      f.plan.rows.every((r) => count(r.command) === 1),
      "it did not write each row exactly once",
    ],
  ];
  return checks
    .filter(([ok]) => !ok)
    .map(([, problem]) => `mergeInitHooks: ${problem}`);
}

/**
 * The `init` rows' merge, through the adapter's own settings codec: it is
 * idempotent, it drops a legacy line, and it keeps a look-alike command, a
 * user's command under the same matcher and every key it does not own. Nothing
 * to check for an adapter that declares no rows.
 */
function initHookProblems(
  adapter: HarnessAdapter,
  protocol: HookProtocol,
): readonly string[] {
  const site = {
    harness: adapter.name,
    packageDir: "node_modules/testbud",
    packageManager: "npm",
  };
  const plan = {
    rows: initHookCommands(protocol, site),
    owned: ownedInitCommands(adapter.name, protocol, 1),
  };
  const first = plan.rows.at(0);
  if (first === undefined) return [];
  const codec = adapter.layout.settings;
  const merge = (value: SettingsValue): SettingsValue =>
    roundTrip(codec, mergeInitHooksWith(protocol, value, plan));
  const once = merge(roundTrip(codec, initHookFixture(protocol, first)));
  const idempotent = codec.render(merge(once)) === codec.render(once);
  const legacy = protocol.legacyInitHooks ?? [];
  return mergeVerdicts({ once, idempotent, plan, first, legacy });
}

/**
 * The conformance kit for a harness adapter: `testbud/harness/kit` exports it
 * as `conformance`. `assert` throws naming every port that does not hold, and
 * `run` returns the same findings for you to print.
 *
 * @public
 */
export interface ConformanceKit {
  /** Throws, naming every port of `adapter` that does not hold. Call it in your adapter's test. */
  readonly assert: (adapter: HarnessAdapter) => void;
  /** Returns the findings `assert` would throw, so you can print or filter them yourself. */
  readonly run: (adapter: HarnessAdapter) => ConformanceResult;
  /**
   * Writes a minimal settings file with the adapter's own codec, loads it
   * through its `layout`, and throws unless the hooks came back. Catches a
   * layout that points at the right file in the wrong format. Does file IO.
   */
  readonly assertLoadsHooks: (adapter: HarnessAdapter) => void;
}

/**
 * Check an adapter against the port contracts; returns the (possibly empty) failure list.
 *
 * @public
 */
/**
 * A canary table may name only events the dialect has: a listed event that the
 * harness never fires would be a canary for nothing, and an event missing from
 * the table silently gets no canary at all.
 */
function canaryProblems(
  adapter: HarnessAdapter,
  protocol: NonNullable<HarnessAdapter["hookProtocol"]>,
): readonly string[] {
  const t = protocol.canary;
  if (t === undefined) return [];
  const known = new Set(adapter.dialect.hookEvents);
  return [
    ...t.toolEvents,
    ...t.postToolEvents,
    ...t.promptEvents,
    ...t.stopEvents,
  ]
    .filter((e) => !known.has(e))
    .map(
      (e) =>
        `hookProtocol.canary names "${e}", which is not in dialect.hookEvents`,
    );
}

/**
 * What is wrong with a dialect's frontmatter-load declaration. A `retry` claims
 * the harness reads blocks a strict parser rejects, so it must name what it
 * relaxes (each a leniency the reader implements, once) and the evidence: an
 * empty or unsourced claim would turn every broken block into a quiet warning.
 */
function frontmatterLoadProblems(
  rules: FrontmatterLoadRules | undefined,
): readonly string[] {
  if (rules === undefined || rules.kind === "strict") return [];
  const known: readonly string[] = FRONTMATTER_LENIENCIES;
  return [
    ...(rules.leniencies.length === 0
      ? ["a retry names no leniency; declare `strict` instead"]
      : []),
    ...rules.leniencies
      .filter((l) => !known.includes(l))
      .map(
        (l) => `names "${l}", which the frontmatter reader does not implement`,
      ),
    ...(new Set(rules.leniencies).size === rules.leniencies.length
      ? []
      : ["names a leniency twice"]),
    ...(rules.capturedFrom.trim() === ""
      ? [
          "a retry needs `capturedFrom`: the probe that proved the harness reads these blocks",
        ]
      : []),
  ];
}

export function runAdapterConformance(
  adapter: HarnessAdapter,
): ConformanceResult {
  const failures: string[] = [];
  const need = (cond: boolean, msg: string): void => {
    if (!cond) failures.push(msg);
  };

  // 🔴 THE KIT IS THE EXPLANATION, THE TYPE IS THE GATE. Every check below is
  // now unreachable for an adapter authored in TypeScript: `HarnessAdapter` is
  // an intersection of discriminated unions, so "declares the capability, ships
  // no port" and "denies the capability, ships the port" are both compile
  // errors. The checks stay for the two cases the type does not reach — a
  // third-party adapter authored in JavaScript, and an object crossing a
  // package boundary through a cast — and because a TypeScript error against a
  // 4-member intersection reads badly next to a sentence naming the field.
  //
  // `capabilities.referenceVerification` was checked here and is gone. It was
  // typed as the literal `true` on every adapter, so the check could not fail;
  // a field that can hold one value carries no information.
  need(adapter.name.length > 0, "name is empty");

  // --- Pillar 1 (always required): dialect + layout ---
  need(
    adapter.dialect.builtinAgentTools.length > 0,
    "dialect has no builtinAgentTools",
  );
  // The dialect's several name lists describe ONE vocabulary from different
  // angles, and nothing used to check they agreed — which is how `Agent` came to
  // sit in `neverAvailableTools` while its own alias `Task` sat in the built-in
  // catalog, undetected, for every consumer of the adapter. Cheap, total, and it
  // runs for every adapter including third-party ones.
  for (const problem of dialectVocabularyProblems(adapter.dialect))
    need(false, `dialect self-contradiction: ${problem}`);
  // When a dialect ships the richer vocabulary AND the flat lists, the flat ones
  // must be exactly its projections — else the two drift apart again, one level
  // down.
  if (adapter.dialect.subagentToolVocabulary !== undefined)
    for (const problem of vocabularyProjectionProblems(
      adapter.dialect.subagentToolVocabulary,
      adapter.dialect.builtinAgentTools,
      adapter.dialect.neverAvailableTools,
    ))
      need(false, `subagentToolVocabulary: ${problem}`);
  if (adapter.dialect.hookEventVocabulary !== undefined)
    for (const problem of vocabularyProjectionProblems(
      adapter.dialect.hookEventVocabulary,
      adapter.dialect.hookEvents,
      [],
    ))
      need(false, `hookEventVocabulary: ${problem}`);
  need(
    adapter.dialect.instructionTargets.length > 0,
    "dialect has no instructionTargets",
  );
  // A redirect is a file with NOTHING but imports; a port that claims one for a
  // file of plain prose, or for an empty file, exempts real instructions from
  // the spec demand — the silent wrong green #765 guards against.
  ["", "Run the tests before every commit.\n"].forEach((text) => {
    need(
      adapter.layout.experimental_redirectTargets?.(text) === undefined,
      `layout.experimental_redirectTargets claims ${JSON.stringify(text)} is a redirect`,
    );
  });
  // The key set replaced a two-valued profile enum, which means a dialect can
  // now declare a set that no code path honours. Both halves are checkable:
  // a key the compiler cannot render is a declaration nothing acts on, and a
  // dialect that drops `name` or `description` emits a SKILL.md with no identity.
  for (const key of adapter.dialect.skillFrontmatterKeys)
    need(
      (RENDERABLE_SKILL_FRONTMATTER_KEYS as readonly string[]).includes(key),
      `dialect.skillFrontmatterKeys names "${key}", which the compiler cannot render`,
    );
  for (const required of ["name", "description"])
    need(
      adapter.dialect.skillFrontmatterKeys.includes(required),
      `dialect.skillFrontmatterKeys omits "${required}" — a SKILL.md without it has no identity`,
    );
  frontmatterLoadProblems(adapter.dialect.experimental_frontmatterLoad).forEach(
    (problem) => {
      need(false, `dialect.experimental_frontmatterLoad: ${problem}`);
    },
  );
  // A matcher-subject row is a claim about what the harness compares a matcher
  // with: an event it does not fire, or an empty or repeating source list,
  // would make the hook-matcher check judge a matcher against nothing (#1124).
  hookMatcherSubjectProblems(
    adapter.dialect.experimental_hookMatcherSubjects,
    adapter.dialect.hookEvents,
  ).forEach((problem) => {
    need(false, `dialect.experimental_hookMatcherSubjects: ${problem}`);
  });
  // Agent-file rules say which agents-directory files register, by scope: rules
  // on a layout with no agents, or a project rule with no project scope, would
  // say nothing true about any file (#1123).
  agentFileRuleProblems(
    adapter.dialect.experimental_agentFiles,
    adapter.layout,
  ).forEach((problem) => {
    need(false, `dialect.experimental_agentFiles: ${problem}`);
  });
  need(
    adapter.layout.instructionFile.length > 0,
    "layout.instructionFile is empty",
  );
  // `AGENTS.md` is a cross-tool standard: tools the registry does not model
  // read it too, which only the layout can say. Undeclared, an AGENTS.md-only
  // repository is read as this harness alone (#1025).
  need(
    adapter.layout.instructionFile !== CROSS_TOOL_INSTRUCTIONS ||
      (adapter.layout.sharedPaths ?? []).includes(CROSS_TOOL_INSTRUCTIONS),
    `layout.instructionFile is "${CROSS_TOOL_INSTRUCTIONS}", a cross-tool standard, but layout.sharedPaths does not list it`,
  );
  need(adapter.layout.manifestPath.length > 0, "layout.manifestPath is empty");
  need(
    surfaceDirs(adapter.layout).length > 0,
    "layout.surfaces names no surface — at least one kind is required",
  );
  // A manifest key that lists a surface's paths materializes them under that
  // surface's directory, so a key for a kind the layout has no directory for
  // would read files into nowhere.
  SURFACE_KINDS.forEach((kind) => {
    const key = adapter.layout.manifestSurfaces?.[kind];
    need(
      key === undefined ||
        (key.key.length > 0 && adapter.layout.surfaces[kind] !== undefined),
      `layout.manifestSurfaces.${kind} needs a non-empty key and a layout.surfaces.${kind} to load into`,
    );
  });
  // A2: TypeScript has no non-empty-string type worth the ceremony (the
  // template-literal `${string}${string}` trick matches `""` too), so the "no
  // second spelling of absent" rule is a test for every optional path. An
  // absent key already means "this harness has no such thing"; `""` would be a
  // second one, and every reader would have to remember to test for both.
  for (const [field, value] of optionalPaths(adapter.layout))
    need(
      value === undefined || value.length > 0,
      `layout.${field} is "" — absence is spelled by omitting the key, never by an empty string`,
    );
  // A7: `hooksConventionPath` names a FILE, and every reader treats it as one
  // (dirname it, parse it, round-trip it). `opencodeLayout` used to name the
  // DIRECTORY `.opencode/plugin` there, so each of those readers was wrong
  // about it in its own way. A basename with an extension is the cheapest
  // statement of "this is a file" that does not touch the disk.
  if (adapter.layout.hooksConventionPath !== undefined)
    need(
      /\.[^./]+$/.test(basename(adapter.layout.hooksConventionPath)),
      `layout.hooksConventionPath "${adapter.layout.hooksConventionPath}" has no file extension — it names a standalone hooks FILE, not a directory (omit it when the harness has none)`,
    );
  need(typeof adapter.detect === "function", "detect is not a function");

  // --- Pillar 2 transport ports: required ONLY for the capabilities the
  // adapter declares. A pillar-1-only adapter (harnessTesting:false) may omit
  // runtime/modelMock; a code-module-hook adapter (shellHooks:false) may omit
  // hookProtocol — and conformance must NOT demand a fake one. The flip side:
  // if it CLAIMS the capability, the port must be there and populated.
  const portNames: [string, string][] = [
    ["dialect", adapter.dialect.name],
    ["layout", adapter.layout.name],
  ];
  if (adapter.harnessTesting) {
    need(
      adapter.runtime !== undefined,
      "harnessTesting is true but runtime is missing",
    );
    need(
      adapter.modelMock !== undefined,
      "harnessTesting is true but modelMock is missing",
    );
    if (adapter.runtime) {
      need(
        adapter.runtime.agentBinary.length > 0,
        "runtime.agentBinary is empty",
      );
      need(
        adapter.runtime.modelBaseUrlEnv.length > 0,
        "runtime.modelBaseUrlEnv is empty",
      );
      portNames.push(["runtime", adapter.runtime.name]);
    }
    if (adapter.modelMock) {
      need(
        adapter.modelMock.modelEndpoint.length > 0,
        "modelMock.modelEndpoint is empty",
      );
      portNames.push(["modelMock", adapter.modelMock.name]);
    }
    // 🔴 THE CHECK THAT WAS MISSING, AND THE STATE IT MISSED WAS SHIPPING.
    // This block checked `runtime` and `modelMock` and not the DRIVER, so
    // `opencodeAdapter` — `harnessTesting: true`, both ports present, no thunk
    // — passed conformance and threw at run time inside `runHarnessTest`. The
    // type now makes that shape unwritable in TypeScript; this is the same
    // statement for an adapter the type never saw.
    need(
      typeof adapter.harnessTestDriver === "function",
      "harnessTesting is true but harnessTestDriver is missing — the runner has nothing to dispatch through",
    );
    // ⚠️ AND THE SAME STATEMENT FOR THE PORT ADDED BY #263, because the comment
    // above describes a gap that has now recurred once. `liveDriver` is
    // REQUIRED in this arm of the type, so TypeScript covers every adapter it
    // compiles — and this function exists for the adapters it does not: a
    // third-party JavaScript one, or a cast object. Without this line such an
    // adapter passed conformance and threw later inside `modelAccessFor` or a
    // behavioral probe, which is exactly how `opencodeAdapter` shipped.
    need(
      typeof adapter.liveDriver === "function",
      "harnessTesting is true but liveDriver is missing — the executing tiers have no model access or probe to read",
    );
  } else {
    need(
      adapter.runtime === undefined &&
        adapter.modelMock === undefined &&
        adapter.harnessTestDriver === undefined &&
        adapter.liveDriver === undefined,
      "harnessTesting is false — omit runtime/modelMock/harnessTestDriver/liveDriver (a pillar-1-only adapter must not ship a half-wired transport)",
    );
  }
  if (adapter.shellHooks) {
    need(
      adapter.hookProtocol !== undefined,
      "shellHooks is true but hookProtocol is missing",
    );
    if (adapter.hookProtocol) {
      need(
        Number.isInteger(adapter.hookProtocol.blockExitCode),
        "hookProtocol.blockExitCode is not an integer",
      );
      // A shell-hook harness must declare WHICH events can inject developer
      // context (`additionalContext`). Encoding it makes "can this harness
      // deliver an inject hook?" a tested contract — the gap that let Codex's
      // inject support sit unverified in prose. Empty would mean the harness
      // can't inject context from a hook at all; every harness we support can.
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- the legacy list is the FALLBACK for an adapter with no capability table, and the thing checked for drift below
      const declaredInject = adapter.hookProtocol.injectableEvents;
      need(
        injectableEventsOf(adapter.dialect, declaredInject).length > 0,
        "hookProtocol.injectableEvents is empty — a shell-hook harness must declare the events that honor additionalContext injection (or it can't deliver an inject/nudge hook)",
      );
      // …and when an adapter declares BOTH, they must agree. Without this the
      // table silently COVERS FOR a broken list: an adapter could ship
      // `injectableEvents: []` and still pass, because the effective answer came
      // from the dialect. Two sources that disagree are worse than one, and this
      // is the assertion that keeps the deprecation honest rather than lossy.
      if (adapter.dialect.eventCapabilities) {
        const derived = [...injectableEventsOf(adapter.dialect, [])].sort();
        need(
          derived.join("|") === [...declaredInject].sort().join("|"),
          `hookProtocol.injectableEvents disagrees with dialect.eventCapabilities — the list says [${[...declaredInject].sort().join(", ")}], the table says [${derived.join(", ")}]; they describe the same fact and must match`,
        );
      }
      canaryProblems(adapter, adapter.hookProtocol).forEach((problem) => {
        need(false, problem);
      });
      initHookProblems(adapter, adapter.hookProtocol).forEach((problem) => {
        need(false, problem);
      });
      portNames.push(["hookProtocol", adapter.hookProtocol.name]);
    }
  } else {
    need(
      adapter.hookProtocol === undefined,
      "shellHooks is false — omit hookProtocol (hooks are code modules, not shell processes)",
    );
  }

  // Cross-port invariants — the kind of mismatch a copy-paste authoring slip
  // produces, that no single-port check would catch. Only the present ports.
  for (const [port, name] of portNames) {
    need(
      name === adapter.name,
      `${port}.name "${name}" != adapter.name "${adapter.name}"`,
    );
  }
  need(
    adapter.layout.pluginRootToken === adapter.dialect.pluginRootToken,
    "layout.pluginRootToken and dialect.pluginRootToken disagree",
  );
  need(
    adapter.dialect.instructionTargets.includes(adapter.layout.instructionFile),
    `layout.instructionFile "${adapter.layout.instructionFile}" is not one of dialect.instructionTargets`,
  );
  // 🔴 THE ENUM CHECK THAT USED TO BE HERE IS DELETED, and its deletion is the
  // ratchet rather than a loosening. It asserted
  // `layout.settingsFormat === "json" || === "toml"` — the core re-checking a
  // closed set it had itself declared, which is the tell that the "data" field
  // was a hidden switch. With a CODEC there is no set to be outside of, so a
  // third-party adapter whose settings are YAML is legal and every reader
  // already handles it. What IS checked is the round trip, below: a codec has
  // to be able to read back what it wrote.
  need(
    adapter.layout.settings.label.length > 0,
    "layout.settings has no label",
  );
  try {
    const probe = { testbudConformance: { n: 1 } };
    const back = adapter.layout.settings.parse(
      adapter.layout.settings.render(probe),
    );
    need(
      JSON.stringify(back) === JSON.stringify(probe),
      `layout.settings ("${adapter.layout.settings.label}") does not round-trip: rendered then parsed gave ${JSON.stringify(back)}`,
    );
  } catch (e) {
    need(
      false,
      `layout.settings ("${adapter.layout.settings.label}") threw on its own output: ${String(e)}`,
    );
  }

  // Behavioural: the dialect drives the subagent tool-contract check — its own built-in tool
  // must pass that check under this dialect. This calls the SAME validator `compileAgent` uses
  // (`verifyToolContract` + `authoringIssues`) rather than `compileAgent` itself: the tool
  // contract is what this line claims to check, and compiling a whole agent would tie this
  // synchronous public kit to the compiler's (async) reference validation for nothing.
  const tool = adapter.dialect.builtinAgentTools[0];
  if (tool) {
    const issues = authoringIssues(
      verifyToolContract([tool], adapter.dialect, "subagent"),
    );
    need(
      issues.length === 0,
      `dialect rejects its own built-in tool "${tool}"` +
        (issues.length ? `: ${issues.map((i) => i.message).join("; ")}` : ""),
    );
  }

  return { ok: failures.length === 0, failures };
}

/**
 * Throw if the adapter fails conformance — drop this in an adapter's test suite.
 *
 * @public
 */
export function assertAdapterConformance(adapter: HarnessAdapter): void {
  const r = runAdapterConformance(adapter);
  if (!r.ok) {
    throw new Error(
      `Adapter "${adapter.name}" failed conformance:\n  - ${r.failures.join("\n  - ")}`,
    );
  }
}

/**
 * Guard for the pillar-2 entry points (runHarnessTest/runEval): a pillar-1-only
 * adapter (Cursor, Devin, Amp, Amazon Q) has no mockable transport, so driving
 * the deterministic/eval tiers against it would hang or spawn nothing. Calling
 * this up front turns that into a clear, immediate error. Returns the narrowed
 * runtime+modelMock so the caller can use them without re-checking for undefined.
 */
export function assertHarnessTestable(adapter: HarnessAdapter): {
  runtime: NonNullable<HarnessAdapter["runtime"]>;
  modelMock: NonNullable<HarnessAdapter["modelMock"]>;
} {
  if (!adapter.harnessTesting || !adapter.runtime || !adapter.modelMock) {
    throw new Error(
      `Adapter "${adapter.name}" does not support harness testing (pillar 2): it is reference-verification-only (no mockable runtime). Use it for compile/scan/lint, not runHarnessTest/runEval.`,
    );
  }
  return { runtime: adapter.runtime, modelMock: adapter.modelMock };
}

/**
 * Behavioural conformance the pure checks can't reach: write a minimal settings
 * file using the adapter's OWN codec and registration shape, load it through
 * the adapter's `layout`, and assert the hooks actually came back. This is what
 * catches a layout that points at the right file but in the wrong format (the
 * JSON-vs-TOML trap) — the pure checker would pass it, the agent would silently
 * run with zero hooks. Does filesystem IO, so it's a separate opt-in assert.
 *
 * `viewOf` is how the written directory is read back: the public
 * `conformance.assertLoadsHooks` (`testbud/harness/kit`) passes the disk view.
 */
export function assertAdapterLoadsHooksWith(
  adapter: HarnessAdapter,
  viewOf: ViewOf,
): void {
  // Only a shell-hook harness has a hooks file to round-trip; the caller
  // (`adapter-contract.test.ts`) already skips the others loudly, and the type
  // is what says so — `hookProtocol` is `?: never` on the `shellHooks: false`
  // arm, so this narrowing is the union doing its job rather than a guard.
  if (!adapter.shellHooks) {
    throw new Error(
      `Adapter "${adapter.name}" declares shellHooks:false — there is no shell-hook settings round-trip to assert.`,
    );
  }
  const dir = makeTmpDir("conformance");
  try {
    const settingsAbs = join(dir, adapter.layout.settingsPath);
    mkdirSync(dirname(settingsAbs), { recursive: true });
    // 🔴 THE FIXTURE IS NOW BUILT FROM THE PORTS, not from a format branch.
    // It used to be `settingsFormat === "toml" ? <TOML text> : <JSON text>`,
    // which tested the two encodings the CHECK knew about rather than the ones
    // the ADAPTER declares — a third encoding would have been handed JSON and
    // failed for the wrong reason. `registration` supplies the harness's entry
    // SHAPE and `settings.render` its ENCODING, which is exactly the pair this
    // assertion exists to prove is wired to the same file.
    const content = adapter.layout.settings.render(
      adapter.hookProtocol.registration(
        "PreToolUse",
        undefined,
        "echo conformance",
      ) as unknown as Record<string, unknown>,
    );
    writeFileSync(settingsAbs, content);
    const loaded = loadPlugin(viewOf(dir), adapter.layout);
    if (!loaded.settings.hooks) {
      throw new Error(
        `Adapter "${adapter.name}": loadPlugin read no hooks from a ${adapter.layout.settings.label} settings file at ${adapter.layout.settingsPath} — the settings codec / registration wiring is broken.`,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Capability probes: every key of `HarnessTestCaps` is proven on the adapter.
// ---------------------------------------------------------------------------

/**
 * A capability a harness-test run can be asked for: one key of the adapter's
 * `harnessTest` record.
 *
 * @beta
 */
export type CapabilityKey = keyof HarnessTestCaps;

/**
 * What a capability probe found, read against what the adapter declares:
 *
 * - `proven`: the adapter declares the capability, and the real agent binary
 *   showed it working; `evidence` says what the run showed.
 * - `refused`: the adapter declares the capability absent, and the runner
 *   refused it with its named refusal; `refusal` is that refusal.
 * - `failed`: the declaration and the behaviour disagree, or the probe could
 *   not run; `why` names which.
 *
 * @beta
 */
export type CapabilityProbeResult =
  | { readonly kind: "proven"; readonly evidence: string }
  | { readonly kind: "refused"; readonly refusal: string }
  | { readonly kind: "failed"; readonly why: string };

/**
 * The harness-test runner a probe drives: pass `runHarnessTest` from
 * `testbud`. Injected rather than imported, so the kit does not import the
 * runner that imports the kit.
 *
 * @beta
 */
export type CapabilityRunner = (
  adapter: TestableAdapter,
  spec: HarnessTestSpec,
) => Promise<HarnessTestResult>;

/** One capability's probe. */
interface CapabilityProbe {
  /** Does the probe spawn the agent binary for an adapter that declares `caps`? */
  readonly drivesBinary: (caps: HarnessTestCaps) => boolean;
  readonly run: (
    adapter: TestableAdapter,
    runner: CapabilityRunner,
  ) => Promise<CapabilityProbeResult>;
}

/** The adapter a probe runs on and the runner it drives. */
interface ProbeRun {
  readonly adapter: TestableAdapter;
  readonly runner: CapabilityRunner;
}

const PROBE_TIMEOUT_MS = 120_000;
const PROBE_SKILL = "testbud-capability-probe";

const proven = (evidence: string): CapabilityProbeResult => ({
  kind: "proven",
  evidence,
});
const refused = (refusal: string): CapabilityProbeResult => ({
  kind: "refused",
  refusal,
});
const failed = (why: string): CapabilityProbeResult => ({
  kind: "failed",
  why,
});

const messageOf = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

/**
 * The fields every probe spec shares: a project of `files`, run direct. A probe
 * runs testbud's own fixture, never a user's code, and must answer on a machine
 * with no sandbox and for an adapter that declares no confined run.
 */
const probeSpec = (
  fields: Omit<HarnessTestSpec, "project" | "sandbox" | "timeoutMs">,
  files: Readonly<Record<string, string>> = {},
): HarnessTestSpec => ({
  project: { files },
  sandbox: {
    dangerouslyUnsandboxed: "a capability probe runs testbud's own fixture",
  },
  timeoutMs: PROBE_TIMEOUT_MS,
  ...fields,
});

/**
 * Run `spec` and judge the result, removing the run's directory afterwards. A
 * run that throws is a failure: a declared capability must run.
 */
async function judgeRun(
  run: ProbeRun,
  spec: HarnessTestSpec,
  judge: (r: HarnessTestResult) => CapabilityProbeResult,
): Promise<CapabilityProbeResult> {
  const ran = await run.runner(run.adapter, spec).then(
    (r) => ({ ok: true as const, r }),
    (e: unknown) => ({ ok: false as const, why: messageOf(e) }),
  );
  if (!ran.ok) return failed(`${run.adapter.name}: the run threw: ${ran.why}`);
  try {
    return judge(ran.r);
  } finally {
    ran.r.cleanup();
  }
}

/** The shape of the runner's boundary refusal (`WorkspaceRefusalError`). */
const specRefusal = z.object({
  refusal: z.object({
    kind: z.literal("spec-invalid"),
    issues: z.array(z.object({ kind: z.string(), message: z.string() })),
  }),
});

/** `refused` when `e` is the runner's refusal of kind `kind`, else `failed`. */
function refusalOf(e: unknown, kind: SpecRefusalKind): CapabilityProbeResult {
  const parsed = specRefusal.safeParse(e);
  const issue = parsed.success
    ? parsed.data.refusal.issues.find((i) => i.kind === kind)
    : undefined;
  return issue === undefined
    ? failed(
        `expected the runner to refuse with ${kind}; it threw: ${messageOf(e)}`,
      )
    : refused(`${kind}: ${issue.message}`);
}

/**
 * The runner must REFUSE `spec` with `kind` before anything runs. A run that
 * comes back means the runner accepted a capability the adapter declares
 * absent.
 */
function expectRefusal(
  run: ProbeRun,
  spec: HarnessTestSpec,
  kind: SpecRefusalKind,
): Promise<CapabilityProbeResult> {
  return run.runner(run.adapter, spec).then(
    (r) => {
      r.cleanup();
      return failed(
        `${run.adapter.name}: the runner accepted a spec it should refuse with ${kind}, and ran it`,
      );
    },
    (e: unknown) => refusalOf(e, kind),
  );
}

/** The first built-in tool, the one every tool probe calls. */
const firstTool = (adapter: TestableAdapter): string | undefined =>
  adapter.dialect.builtinAgentTools[0];

/** `scriptedToolCalls`: a scripted tool turn reaches the run as a tool call. */
function probeToolTurn(
  adapter: TestableAdapter,
  runner: CapabilityRunner,
): Promise<CapabilityProbeResult> {
  const tool = firstTool(adapter);
  if (tool === undefined)
    return Promise.resolve(failed("dialect has no builtinAgentTools"));
  const spec = probeSpec({ model: [{ tool, input: {} }, { text: "done" }] });
  if (!adapter.harnessTest.scriptedToolCalls)
    return expectRefusal({ adapter, runner }, spec, "tool-turn-not-supported");
  return judgeRun({ adapter, runner }, spec, (r) => {
    const called = r.toolCalls.some((c) => c.name === tool);
    // Guards: a mock that drops the tool turn serves one turn and records no
    // call, which is what a text-only mock does with it.
    return called && r.turns === 2
      ? proven(`the run recorded a call to ${tool} and the mock served 2 turns`)
      : failed(
          `${adapter.name} declares scriptedToolCalls, but the run recorded [${r.toolCalls.map((c) => c.name).join(", ")}] over ${String(r.turns)} turn(s); expected a call to ${tool} over 2`,
        );
  });
}

/** What the agent's first main-loop request offered, judged against `[tool]`. */
function judgeOffer(
  adapter: TestableAdapter,
  tool: string,
): (r: HarnessTestResult) => CapabilityProbeResult {
  const builtins = new Set(adapter.dialect.builtinAgentTools);
  return (r) => {
    const offered = r.modelRequests.find((q) => q.sideChannel !== true)?.tools;
    if (offered === undefined)
      return failed(
        `${adapter.name}: the mock recorded no offered tools on the agent's request, so the selection cannot be read`,
      );
    const offeredBuiltins = offered.filter((t) => builtins.has(t));
    // Guards: the built-ins offered are exactly the selection; a flag that
    // changes nothing, or applies only in part, offers one more.
    return offeredBuiltins.length === 1 && offeredBuiltins[0] === tool
      ? proven(`tools: [${tool}] offered ${tool} and no other built-in`)
      : failed(
          `${adapter.name} declares toolSelection, but tools: [${tool}] offered the built-ins [${offeredBuiltins.join(", ")}]`,
        );
  };
}

/** `toolSelection`: `tools: [T]` offers T to the model and withholds another built-in. */
function probeToolSelection(
  adapter: TestableAdapter,
  runner: CapabilityRunner,
): Promise<CapabilityProbeResult> {
  const tool = firstTool(adapter);
  const withheld = adapter.dialect.builtinAgentTools.find((t) => t !== tool);
  if (tool === undefined || withheld === undefined)
    return Promise.resolve(
      failed(
        "the probe needs two built-in tools: one to offer, one to withhold",
      ),
    );
  const spec = probeSpec({ tools: [tool], model: [{ text: "done" }] });
  if (!adapter.harnessTest.toolSelection)
    return expectRefusal({ adapter, runner }, spec, "tools-not-supported");
  return judgeRun({ adapter, runner }, spec, judgeOffer(adapter, tool));
}

/**
 * An extension built from the adapter's own layout: a JSON manifest at
 * `manifestPath` and one skill under `surfaces.skill`. False when the layout
 * has no skill surface to put one in.
 */
function writeExtensionFixture(
  layout: HarnessAdapter["layout"],
  dir: string,
): boolean {
  const skills = layout.surfaces.skill;
  if (skills === undefined) return false;
  const write = (rel: string, text: string): void => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  };
  write(
    layout.manifestPath,
    JSON.stringify({ name: PROBE_SKILL, version: "0.0.0" }) + "\n",
  );
  write(
    join(skills, PROBE_SKILL, "SKILL.md"),
    `---\nname: ${PROBE_SKILL}\ndescription: Loaded by the testbud capability probe to show an extension reached the run.\n---\n\nReply with the word probe.\n`,
  );
  return true;
}

/** One declared extension kind: its skill shows in what the run loaded. */
function probeKind(
  run: ProbeRun,
  kind: string,
  dir: string,
): Promise<CapabilityProbeResult> {
  const spec = probeSpec({
    extensions: [{ kind, dir }],
    model: [{ text: "done" }],
  });
  return judgeRun(run, spec, (r) => {
    const skills = r.loaded.skills;
    if (!skills.observable)
      return failed(
        `${run.adapter.name} declares extension kind "${kind}", but the run cannot report loaded skills (${skills.why})`,
      );
    return skills.items.some((s) => s.includes(PROBE_SKILL))
      ? proven(`a "${kind}" extension's skill ${PROBE_SKILL} was loaded`)
      : failed(
          `${run.adapter.name}: a "${kind}" extension's skill was not loaded; the run loaded [${skills.items.join(", ")}]`,
        );
  });
}

/** Every declared kind proven, in order; the first failure otherwise. */
async function probeKinds(
  run: ProbeRun,
  dir: string,
): Promise<CapabilityProbeResult> {
  const results = await run.adapter.harnessTest.extensionKinds.reduce<
    Promise<readonly CapabilityProbeResult[]>
  >(
    async (acc, kind) => [...(await acc), await probeKind(run, kind, dir)],
    Promise.resolve([]),
  );
  const bad = results.find((r) => r.kind !== "proven");
  if (bad !== undefined) return bad;
  return proven(
    results.map((r) => (r.kind === "proven" ? r.evidence : "")).join("; "),
  );
}

/** A kind no adapter declares, for the refusal half of the extension probe. */
const UNDECLARED_KIND = "testbud-probe-undeclared-kind";

/** `extensionKinds`: each declared kind loads its skill; none declared is refused. */
async function probeExtensions(
  adapter: TestableAdapter,
  runner: CapabilityRunner,
): Promise<CapabilityProbeResult> {
  const dir = makeTmpDir("capability-probe");
  try {
    if (!writeExtensionFixture(adapter.layout, dir))
      return failed(
        `${adapter.name}: layout.surfaces.skill is not set, so no extension skill can show it loaded`,
      );
    if (adapter.harnessTest.extensionKinds.length > 0)
      return await probeKinds({ adapter, runner }, dir);
    const spec = probeSpec({
      extensions: [{ kind: UNDECLARED_KIND, dir }],
      model: [{ text: "done" }],
    });
    return await expectRefusal(
      { adapter, runner },
      spec,
      "extension-not-supported",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const REPLY_ONE = "R_ONE";
const REPLY_TWO = "R_TWO";

/**
 * A project whose Stop hook blocks the agent's first attempt to stop, once,
 * so the run takes two turns and writes two replies. Written through the
 * adapter's own registration shape and settings codec; undefined for an
 * adapter without shell hooks.
 */
function stopOnceProject(
  adapter: TestableAdapter,
): Readonly<Record<string, string>> | undefined {
  if (!adapter.shellHooks) return undefined;
  const protocol = adapter.hookProtocol;
  const command = `test -f .stopped-once && exit 0; touch .stopped-once; echo "say more" >&2; exit ${String(protocol.blockExitCode)}`;
  const settings = protocol.registration("Stop", undefined, command);
  return {
    [adapter.layout.settingsPath]: adapter.layout.settings.render(settings),
  };
}

/** A two-turn run reports exactly its two replies, in order. */
function judgeTwoReplies(
  adapter: TestableAdapter,
): (r: HarnessTestResult) => CapabilityProbeResult {
  const want = JSON.stringify([REPLY_ONE, REPLY_TWO]);
  return (r) => {
    const got = r.replies.observable
      ? JSON.stringify(r.replies.items)
      : "its replies as unobservable";
    // Guards: both replies, in order, and nothing else; the final output
    // alone would hold only the second.
    return got === want
      ? proven(`a two-turn run reported the replies ${want}`)
      : failed(
          `${adapter.name} declares replies, but a two-turn run reported ${got}; expected ${want}`,
        );
  };
}

/** `replies: true`: a run a Stop hook keeps going for one more turn reports both replies. */
function probeRepliesObservable(
  adapter: TestableAdapter,
  runner: CapabilityRunner,
): Promise<CapabilityProbeResult> {
  const files = stopOnceProject(adapter);
  if (files === undefined)
    return Promise.resolve(
      failed(
        `${adapter.name}: the replies probe needs a Stop hook to make the agent reply twice, and the adapter declares no shell hooks`,
      ),
    );
  const model = [{ text: REPLY_ONE }, { text: REPLY_TWO }];
  const spec = probeSpec({ model }, files);
  return judgeRun({ adapter, runner }, spec, judgeTwoReplies(adapter));
}

/** The reply check's verdict on a run whose replies are unobservable. */
function judgeHiddenReplies(
  adapter: TestableAdapter,
): (r: HarnessTestResult) => CapabilityProbeResult {
  return (r) => {
    if (r.replies.observable)
      return failed(
        `${adapter.name} declares replies: false, but the run reported its replies as observable`,
      );
    // Guards: "cannot tell" counts only after a run that happened: a binary
    // that dies before the mock also reports its replies as unobservable.
    if (r.exitCode !== 0 || r.turns !== 1 || !r.output.includes(REPLY_ONE))
      return failed(
        `${adapter.name}: the replies probe needs a clean one-turn run ending in ${REPLY_ONE}; got exit ${String(r.exitCode)}, ${String(r.turns)} turn(s), output ${JSON.stringify(r.output.slice(0, 80))}`,
      );
    const verdict = check.output(REPLY_ONE, { eachReply: true }).eval(r);
    // Guards: a reply check on this harness says it cannot tell, naming the
    // harness, rather than pass or fail on a fact the run does not hold.
    const cannotTell =
      verdict.verdict === "unknown" &&
      verdict.message.startsWith("cannot tell") &&
      verdict.message.includes(`on ${adapter.name}`);
    return cannotTell
      ? refused(verdict.message)
      : failed(
          `${adapter.name}: a reply check on a run with unobservable replies said "${verdict.message}" (${verdict.verdict}); expected "cannot tell … on ${adapter.name}"`,
        );
  };
}

/** `replies`: declared observable or not, and the run agrees. Undeclared fails. */
function probeReplies(
  adapter: TestableAdapter,
  runner: CapabilityRunner,
): Promise<CapabilityProbeResult> {
  const declared = adapter.harnessTest.replies;
  if (declared === undefined)
    return Promise.resolve(
      failed(
        `${adapter.name} does not declare harnessTest.replies; declare true or false`,
      ),
    );
  if (declared) return probeRepliesObservable(adapter, runner);
  const spec = probeSpec({ model: [{ text: REPLY_ONE }] });
  return judgeRun({ adapter, runner }, spec, judgeHiddenReplies(adapter));
}

/**
 * One probe per capability key. The mapped type makes a key added to
 * `HarnessTestCaps` without a probe a compile error.
 */
const CAPABILITY_PROBES: {
  readonly [K in CapabilityKey]-?: CapabilityProbe;
} = {
  scriptedToolCalls: {
    drivesBinary: (caps) => caps.scriptedToolCalls,
    run: probeToolTurn,
  },
  toolSelection: {
    drivesBinary: (caps) => caps.toolSelection,
    run: probeToolSelection,
  },
  extensionKinds: {
    drivesBinary: (caps) => caps.extensionKinds.length > 0,
    run: probeExtensions,
  },
  replies: {
    drivesBinary: (caps) => caps.replies !== undefined,
    run: probeReplies,
  },
};

/** Every capability key, read off the probe table, so none is listed twice. */
export const CAPABILITY_KEYS: readonly CapabilityKey[] =
  keys(CAPABILITY_PROBES);

/** Does probing `key` on `adapter` spawn its agent binary? */
export function probeDrivesBinary(
  adapter: TestableAdapter,
  key: CapabilityKey,
): boolean {
  return CAPABILITY_PROBES[key].drivesBinary(adapter.harnessTest);
}

/**
 * Prove one capability an adapter declares in its `harnessTest` record, on
 * the adapter itself. Run it for every key in your adapter's test suite, with
 * `runHarnessTest` from `testbud` as the runner.
 *
 * A capability declared PRESENT is driven on the real agent binary against the
 * scripted mock, and must work: a scripted tool turn is recorded as a tool
 * call, `tools` offers only what it names, each extension kind loads a skill
 * built from the adapter's layout, and a two-turn run reports both replies. A
 * capability declared ABSENT must be refused by the runner itself, with its
 * named refusal, before anything is spawned; for `replies`, the run says
 * replies are unobservable and a reply check says it cannot tell.
 *
 * What it does not probe: UNDER-claiming. A harness that could serve a
 * capability but declares it absent passes, because the runner then refuses
 * the capability loudly and no test passes over it silently.
 *
 * @experimental The probe set grows with the capability record, and the
 * evidence strings are for people, not for matching.
 * @beta
 */
export function experimental_runCapabilityProbe(
  adapter: HarnessAdapter,
  key: CapabilityKey,
  runner: CapabilityRunner,
): Promise<CapabilityProbeResult> {
  if (!adapter.harnessTesting)
    return Promise.resolve(
      failed(
        `${adapter.name} declares harnessTesting: false, so it has no harness-test capability to probe`,
      ),
    );
  return CAPABILITY_PROBES[key].run(adapter, runner);
}
