/**
 * claudeCodeAdapter — the Claude Code `HarnessAdapter`: the five port
 * implementations bundled, plus a `detect` that recognizes a Claude Code repo
 * (a `.claude-plugin/` manifest, a `.claude/settings.json`, or a `CLAUDE.md`).
 * This is the reference adapter a second harness (Codex, Gemini, …) mirrors.
 */
import type {
  DetectSignal,
  HarnessAdapter,
  InstallReader,
} from "../../core/adapter.js";
import type { SkillFencePort } from "../../entries/harness/kit.js";
import { checkDialectDrift, formatDialectDrift } from "./dialect-drift.js";
import {
  checkSkillReachability,
  formatSkillReachability,
} from "./skill-reachability.js";
import {
  claudeCodeBuiltinAgentTools,
  claudeCodeDialect,
  claudeCodeSideEffectingTools,
  claudeCodeUnboundedTools,
} from "./dialect.js";
import { claudeCodeLayout } from "./layout.js";
import {
  claudeCodeSkillFence,
  experimental_skillTarget,
  type ClaudeCodeSkillOptions,
} from "./skill-fence.js";
import type { SkillTarget } from "../../core/spec.js";
import { layoutClaims } from "../../core/surface-discovery.js";
import { claudeCodeRuntime } from "./runtime.js";
import { claudeCodeHookProtocol } from "./hook-protocol.js";
import { claudeCodeModelMock } from "./model-mock.js";

const claudeCodePorts = {
  name: "claude-code",
  // The reference harness: every tier. Mockable transport (Anthropic SSE) and
  // shell hooks (exit 2 / decision JSON) — both pillars, all tiers.
  //
  // The flags are FLAT, not nested under `capabilities`, because TypeScript
  // narrows a union by a discriminant on the object itself and never by
  // `a.capabilities.x` — nesting them is what made "declares the capability,
  // ships no port" expressible at all.
  harnessTesting: true,
  // `--plugin-dir` loads a plugin for one run; `--tools` selects which tools
  // exist; `--allowedTools` pre-approves; the Anthropic mock serves tool-call
  // turns.
  harnessTest: {
    extensionKinds: ["plugin"],
    toolSelection: true,
    toolApproval: true,
    scriptedToolCalls: true,
    replies: true,
  },
  shellHooks: true,
  subagents: true,
  dialect: claudeCodeDialect,
  layout: claudeCodeLayout,
  // A forked skill plus a companion agent — see ./skill-fence.ts.
  skillFence: claudeCodeSkillFence,
  runtime: claudeCodeRuntime,
  hookProtocol: claudeCodeHookProtocol,
  modelMock: claudeCodeModelMock,
  // Imported inside the thunk, not at the top: a top-level import runs at module
  // init and would pull the whole test/compiler graph back in.
  // The transport (argv, mock, parse) is the app's; the world half
  // (`prepareWorld`, `declaredExtensions`, `observeHooks`) is this adapter's.
  // The world half is thunked too: it reaches the runtime and the layout's
  // parsers, which a compiled hook must never load (hook-runtime-graph.test.ts).
  /** Loads the driver `runHarnessTest` uses to run Claude Code against a scripted mock model; called only by the test tier. */
  harnessTestDriver: async () => {
    const [{ claudeCodeTransport, parseHooks }, world] = await Promise.all([
      import("../../harness-test.js"),
      import("./harness-world.js"),
    ]);
    const { declaredExtensions, observeHooksWith, prepareWorld } = world;
    return {
      ...claudeCodeTransport,
      /** Builds the throwaway project and home a harness-test run executes in. */
      prepareWorld,
      /** Lists the plugins a test asked to load, so the run can pass them to the CLI. */
      declaredExtensions,
      /** Reads which hooks fired during a run, for hook assertions on the result. */
      observeHooks: observeHooksWith(parseHooks),
    };
  },
  // The executing tiers' driver, thunked for the same reason: it reaches the
  // real-model graph, which an adapter READ (the hook runtime) must not pay for.
  /** Loads the driver `runEval` uses to run Claude Code against a real model on your own login. */
  liveDriver: async () => (await import("../../eval.js")).claudeCodeLiveDriver,
  // Derived from the layout, never listed again here — see `claims` on
  // `HarnessAdapter` for why this method takes a PATH and not a root.
  /** Answers whether Claude Code reads the file at `path`, so a file no harness reads is reported rather than skipped. */
  claims(path: string): boolean {
    return layoutClaims(claudeCodeLayout, path);
  },
  // Takes the domain's `exists`, never a root: this adapter cannot enumerate
  // anything, and it asks only about the three paths its own `claims` covers.
  /** Scores how strongly a repository looks like a Claude Code project, so the CLI can pick the harness without a flag. */
  detect(exists: (repoRelative: string) => boolean): DetectSignal {
    // Most specific signal wins: a plugin manifest (3) > repo settings or a
    // marketplace listing (2) > a bare CLAUDE.md (1, weak — many tools also
    // read it / AGENTS.md). The listing scores 2, not 3: it outranks a shared
    // AGENTS.md (#1011) but not another harness's own config, since a Codex
    // repo may also publish a listing for Claude Code users.
    if (exists(claudeCodeLayout.manifestPath))
      return { specificity: 3, via: "manifest" };
    if (exists(claudeCodeLayout.settingsPath))
      return { specificity: 2, via: "settings" };
    if (
      claudeCodeLayout.marketplacePath !== undefined &&
      exists(claudeCodeLayout.marketplacePath)
    )
      return { specificity: 2, via: "manifest" };
    if (exists(claudeCodeLayout.instructionFile))
      return { specificity: 1, via: "instruction-file" };
    return { specificity: 0, via: "instruction-file" };
  },
  /**
   * The two install diagnostics that used to sit behind
   * `if (adapter.name === "claude-code")` in the CLI, now reached through the
   * port. Both are genuinely THIS harness's and both would MISLEAD on another
   * one — the reachability fix line is `claude plugin install`, which a Codex
   * user cannot run — which is why the gate was right and only its shape wrong.
   *
   * Never throws and never scores: each check degrades to "nothing to say".
   */
  advisories(read: InstallReader): readonly string[] {
    return [
      // Our hand-maintained tool/hook catalog vs the `@anthropic-ai/claude-code`
      // actually installed on this machine. A machine read, not a repo read.
      formatDialectDrift(checkDialectDrift()),
      // Can the agent SEE the skills vigiles ships here? `npm install` drops
      // them in node_modules, which Claude Code never scans; the plugin install
      // is what wires them, and until it runs the teaching surface is silently
      // absent.
      formatSkillReachability(checkSkillReachability(read)),
    ].filter((line): line is string => line !== null);
  },
} as const satisfies HarnessAdapter;

/**
 * The type of {@link claudeCodeAdapter}: a `HarnessAdapter` whose capability
 * flags are literals, plus the Claude Code tool catalog as data.
 *
 * The literals are the point. `runHarnessTest(claudeCodeAdapter, spec)` reads
 * the spec's type off `harnessTest`, so a plugin extension, a `tools` list and
 * a scripted tool-call turn compile here because this type says `true`, not
 * `boolean`. A wrapper that takes `ClaudeCodeAdapter` keeps that, where one
 * that takes `HarnessAdapter` gets the open spec.
 *
 * @public
 */
export type ClaudeCodeAdapter = HarnessAdapter & {
  readonly name: "claude-code";
  readonly harnessTesting: true;
  readonly harnessTest: {
    readonly extensionKinds: readonly ["plugin"];
    readonly toolSelection: true;
    readonly toolApproval: true;
    readonly scriptedToolCalls: true;
    readonly replies: true;
  };
  readonly shellHooks: true;
  readonly subagents: true;
  /** A forked skill plus a companion agent: Claude Code has a skill fence, so it is not optional here. */
  readonly skillFence: SkillFencePort;
  /**
   * The tools a Claude Code agent has built in: the vocabulary a typed
   * `experimental_agent` / `experimental_skill` from `vigiles/harness/claude-code`
   * checks `purity` against. The catalog tracks the CLI's tool list.
   */
  readonly builtinAgentTools: typeof claudeCodeBuiltinAgentTools;
  /** The built-in tools that change the world (write, run, fetch): the `purity` floor's subjects. */
  readonly sideEffectingTools: typeof claudeCodeSideEffectingTools;
  /** The built-in tools whose effect the name cannot bound: a shell, a script runner, an agent or skill spawner. */
  readonly unboundedTools: typeof claudeCodeUnboundedTools;
  /**
   * The Claude Code entry for a skill spec's `harnesses`: the tools the skill
   * may use, typed by this harness's read-only vocabulary.
   *
   * @experimental
   */
  readonly experimental_skillTarget: (
    options: ClaudeCodeSkillOptions,
  ) => SkillTarget;
};

/**
 * The Claude Code `HarnessAdapter` — the five ports above, plus the Claude
 * Code tool catalog as data. The catalog sits outside `satisfies HarnessAdapter`
 * because it is not a port: no other harness has to supply it.
 *
 * @public
 */
export const claudeCodeAdapter: ClaudeCodeAdapter = {
  ...claudeCodePorts,
  builtinAgentTools: claudeCodeBuiltinAgentTools,
  sideEffectingTools: claudeCodeSideEffectingTools,
  unboundedTools: claudeCodeUnboundedTools,
  experimental_skillTarget(options: ClaudeCodeSkillOptions): SkillTarget {
    return experimental_skillTarget(options);
  },
};
