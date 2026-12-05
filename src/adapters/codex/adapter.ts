/**
 * codexAdapter — the OpenAI Codex `HarnessAdapter`. Bundles the five Codex ports
 * + a `detect`. SHIPPED: registered in `src/adapter-registry.ts` (the CLI
 * auto-detects a `.codex/config.toml` or `AGENTS.md` repo) and exported as
 * `vigiles/harness/codex`. It passes `conformance.assert`/`conformance.assertLoadsHooks`,
 * drives the compiler + loader against real Codex fixtures (codex.test.ts), and
 * its transport (`mock-model.ts`) is proven against the real `codex` binary.
 *
 * Caveat — pillar 1 (compile) is partial: the instruction/skill *renderers* still
 * emit the Claude-Code shape until the format-axis renderers land
 * (`research/code-adapter-architecture.md`). Pillar 2 (harness testing) is full.
 */
import type { DetectSignal } from "../../core/adapter.js";
import type { HarnessAdapter } from "../../entries/harness/kit.js";
import { codexDialect } from "./dialect.js";
import { codexLayout } from "./layout.js";
import { layoutClaims } from "../../core/surface-discovery.js";
import { codexRuntime } from "./runtime.js";
import { codexHookProtocol } from "./hook-protocol.js";
import { codexModelMock } from "./model-mock.js";

/**
 * The type of {@link codexAdapter}: a `HarnessAdapter` whose capability flags
 * are literals.
 *
 * The literals are the point. `runHarnessTest(codexAdapter, spec)` reads the
 * spec's type off `harnessTest`, so an extension, a `tools` list or a scripted
 * tool-call turn does not compile on Codex, because this type says `false` and
 * `[]`, not `boolean` and `string[]`.
 *
 * @public
 */
export type CodexAdapter = HarnessAdapter & {
  readonly name: "codex";
  readonly harnessTesting: true;
  readonly harnessTest: {
    readonly extensionKinds: readonly [];
    readonly toolSelection: false;
    readonly toolApproval: false;
    readonly scriptedToolCalls: true;
    readonly replies: false;
  };
  readonly shellHooks: true;
  readonly subagents: false;
};

/**
 * The OpenAI Codex harness adapter, bundling the dialect, layout, runtime, hook protocol and model mock for Codex.
 * Pass it as `{ adapter }` to the harness-testing runners to drive Codex instead of the Claude Code default;
 * it is also the reference for writing a third-party adapter.
 *
 * @public
 */
export const codexAdapter: CodexAdapter = {
  name: "codex",
  // Full convergence with Claude Code: mockable (Responses SSE) + shell hooks
  // with veto (permissionDecision/exit 2). Both pillars, all tiers.
  harnessTesting: true,
  // No per-run plugin flag (plugins need a marketplace and a trusted
  // config.toml) and no per-run tool availability (`buildCodexArgs` refuses
  // `tools`), and no per-run tool approval (`codex exec` forces approval to
  // never, so every tool is already approved and `allowedTools` is refused).
  // The Responses mock serves a scripted tool turn as the function call codex
  // executes (`./tool-turns.ts`), and the run reports the call with the result
  // codex sent back.
  harnessTest: {
    extensionKinds: [],
    toolSelection: false,
    toolApproval: false,
    scriptedToolCalls: true,
    replies: false,
  },
  shellHooks: true,
  // Codex `[agents]` is a concurrency table, not a subagent tool-contract file
  // — the subagent-surface rules report n/a here (a deliberate non-goal).
  subagents: false,
  dialect: codexDialect,
  layout: codexLayout,
  runtime: codexRuntime,
  hookProtocol: codexHookProtocol,
  modelMock: codexModelMock,
  /** Loads the driver `runHarnessTest` uses to run Codex against a scripted mock model; called only by the test tier. */
  harnessTestDriver: async () => (await import("./driver.js")).codexDriver,
  /** Loads the driver `runEval` uses to run Codex against a real model on your own login. */
  liveDriver: async () => (await import("./eval.js")).codexLiveDriver,
  // Derived from the layout, never listed again here — see `claims` on
  // `HarnessAdapter` for why this method takes a PATH and not a root.
  /** Answers whether Codex reads the file at `path`, so a file no harness reads is reported rather than skipped. */
  claims(path: string): boolean {
    return layoutClaims(codexLayout, path);
  },
  /** Scores how strongly a repository looks like a Codex project, so the CLI can pick the harness without a flag. */
  detect(exists: (repoRelative: string) => boolean): DetectSignal {
    // A `.codex/config.toml` is a strong signal; a bare AGENTS.md is weak (many
    // harnesses read it). The manifest path IS `.codex/config.toml` — asked for
    // by the layout field rather than respelled, so a layout that moves takes
    // its detection with it (the path used to be typed out here as
    // `join(root, ".codex", "config.toml")`).
    if (exists(codexLayout.manifestPath))
      return { specificity: 3, via: "manifest" };
    if (exists(codexLayout.instructionFile))
      return { specificity: 1, via: "instruction-file" };
    return { specificity: 0, via: "instruction-file" };
  },
  /**
   * Nothing to say about a Codex install today, and `[]` IS the answer rather
   * than a missing capability: the CLI prints whatever it is given, so an empty
   * list produces exactly the silence a `localAdvisories: false` flag would
   * have bought, without a second fact to keep in step with this method.
   *
   * What would go here: anything about THIS machine's `codex` install that bears
   * on how far the report can be trusted — a vendor version whose tool catalog
   * has drifted from ours, or a config the agent cannot read from this repo.
   */
  advisories(): readonly string[] {
    return [];
  },
};
