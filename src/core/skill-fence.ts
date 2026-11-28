/**
 * The skill FENCE, harness-neutral half: decide whether a skill spec that
 * declares `access` compiles to a fenced pair, or is refused.
 *
 * WHY A PAIR. On a harness where a skill runs as a forked subagent, the tools
 * that subagent holds come from the agent the skill names — and naming none, or
 * a name the harness cannot resolve, falls back to an agent with every tool,
 * silently. A promise like `access: "read-only"` therefore cannot live in the
 * skill file alone; it needs a companion agent whose tool list IS the promise.
 * vigiles writes both files, so the two cannot drift apart by hand.
 *
 * WHAT LIVES WHERE. This module knows no harness: it holds the refusal rules
 * every harness shares (fields that would fight the fence, duplicate targets, a
 * reader of the file that cannot be fenced, a name collision, a hand-written
 * file in the way). How a promise is LOWERED — which frontmatter keys, which
 * directory the companion goes in, which homes have a mechanism at all — is the
 * adapter's {@link SkillFencePort}. An adapter with no port has no mechanism,
 * and the skill is refused rather than written weaker than it promises.
 *
 * Every function here is pure; the composition root reads the disk and passes
 * what it found in {@link SkillFenceContext}.
 */
import { basename } from "node:path";

import type { AgentSpec, SkillAccess, SkillSpec, SkillTarget } from "./spec.js";
import { parseIntegrityHeader } from "./integrity.js";

/** An agent file found in the repository, for the collision check. */
export interface AgentFileOnDisk {
  /** Repo-relative path. */
  readonly path: string;
  /** Its `name:` frontmatter value, when it has one. */
  readonly name: string | null;
  /** The file's bytes — read to tell our own earlier output from a hand-written file. */
  readonly content: string;
}

/**
 * What a harness's lowering is asked to fence.
 *
 * @beta
 */
export interface SkillFenceRequest {
  /** The skill's `name`, which the companion's name is derived from. */
  readonly skillName: string;
  /** Repo-relative path of the SKILL.md the compiler writes. */
  readonly skillPath: string;
  /** The promise to keep. */
  readonly access: SkillAccess;
  /** The options the author passed to that harness's target builder. */
  readonly options: SkillTarget["options"];
}

/**
 * A harness's answer: the skill fields that point the skill at its companion,
 * plus the companion itself — or a refusal naming why this harness cannot keep
 * the promise here.
 *
 * @beta
 */
export type SkillFenceLowering =
  | {
      readonly kind: "fenced";
      readonly skill: Pick<SkillSpec, "context" | "agent">;
      /** Repo-relative path the companion agent is written to. */
      readonly companionPath: string;
      readonly companion: AgentSpec;
    }
  | { readonly kind: "refused"; readonly message: string };

/**
 * The port an adapter implements when its harness has a fence mechanism.
 *
 * @beta
 */
export interface SkillFencePort {
  /**
   * Repo-relative globs of every agent file this harness could resolve a
   * companion's name against. The collision check reads exactly these.
   */
  readonly agentGlobs: readonly string[];
  /** Fence one skill, or say why this harness cannot keep its promise there. */
  lower(request: SkillFenceRequest): SkillFenceLowering;
}

/** What the composition root found, passed into the compiler. */
export interface SkillFenceContext {
  /** Every registered harness that HAS a fence mechanism, by name. */
  readonly ports: ReadonlyMap<string, SkillFencePort>;
  /** Every registered harness whose layout reads this SKILL.md. */
  readonly readers: readonly string[];
  /** Repo-relative path of the SKILL.md being compiled. */
  readonly skillPath: string;
  /** The spec file, as the stamp names it — how our own earlier output is recognised. */
  readonly specFile: string;
  /** Agent files found under every port's {@link SkillFencePort.agentGlobs}. */
  readonly agentsOnDisk: readonly AgentFileOnDisk[];
}

export type SkillFencePlan =
  | { readonly kind: "none" }
  | { readonly kind: "refused"; readonly messages: readonly string[] }
  | {
      readonly kind: "fenced";
      readonly spec: SkillSpec;
      readonly companionPath: string;
      readonly companion: AgentSpec;
    };

/** Fields the fence sets itself; an author value beside it would fight it. */
const FENCE_OWNED = [
  "context",
  "agent",
  "tools",
  "disallowedTools",
  "purity",
] as const;

/**
 * Plan the fence for one skill spec. A spec without `access`/`harnesses` gets
 * `none` and compiles exactly as before.
 */
export function planSkillFence(
  spec: SkillSpec,
  context: SkillFenceContext | undefined,
): SkillFencePlan {
  if (spec.access === undefined && spec.harnesses === undefined) {
    return { kind: "none" };
  }
  const shape = shapeErrors(spec);
  if (shape.length > 0) return { kind: "refused", messages: shape };
  if (context === undefined) {
    return {
      kind: "refused",
      messages: [
        "This compile path cannot write a fenced skill (no harness context was supplied); compile it with `vigiles compile`.",
      ],
    };
  }
  return lowerFor(spec, context);
}

function shapeErrors(spec: SkillSpec): readonly string[] {
  const clashing = FENCE_OWNED.filter((k) => spec[k] !== undefined).map(
    (k) =>
      `\`${k}\` cannot be set beside \`access\`: the fence sets it for each harness. Put tools in the harness entry, e.g. claudeCodeAdapter.experimental_skillTarget({ tools: [...] }).`,
  );
  const noAccess =
    spec.access === undefined
      ? [
          "`harnesses` needs `access`: it lists how each harness keeps a promise, and none was made.",
        ]
      : [];
  const noTargets =
    spec.harnesses === undefined || spec.harnesses.length === 0
      ? [
          "`access` needs at least one entry in `harnesses`: with none, nothing would keep the promise.",
        ]
      : [];
  return [...clashing, ...noAccess, ...noTargets];
}

function lowerFor(spec: SkillSpec, context: SkillFenceContext): SkillFencePlan {
  const targets = spec.harnesses ?? [];
  const request = (t: SkillTarget): SkillFenceRequest => ({
    skillName: spec.name,
    skillPath: context.skillPath,
    access: spec.access ?? "read-only",
    options: t.options,
  });
  const lowerings = targets.map((t) => lowerOne(t, request(t), context.ports));
  const messages = [
    ...duplicateErrors(targets),
    ...unfencedReaderErrors(targets, context.readers),
    ...lowerings.flatMap((l) => (l.kind === "refused" ? [l.message] : [])),
  ];
  const fenced = lowerings.filter((l) => l.kind === "fenced");
  if (messages.length > 0) return { kind: "refused", messages };
  return fenced.length === 1
    ? fencedPlan(spec, fenced[0], context)
    : {
        kind: "refused",
        messages: [
          `${String(fenced.length)} harnesses would each write their own fence for one SKILL.md; this version writes one.`,
        ],
      };
}

function duplicateErrors(targets: readonly SkillTarget[]): readonly string[] {
  const names = targets.map((t) => t.harness);
  return [...new Set(names.filter((n, i) => names.indexOf(n) !== i))].map(
    (n) => `\`harnesses\` lists "${n}" more than once.`,
  );
}

/** A harness that reads the file but is not fenced would run it without the promise. */
function unfencedReaderErrors(
  targets: readonly SkillTarget[],
  readers: readonly string[],
): readonly string[] {
  const listed = new Set(targets.map((t) => t.harness));
  return readers
    .filter((r) => !listed.has(r))
    .map(
      (r) =>
        `"${r}" also reads this SKILL.md and is not in \`harnesses\`, so it would run the skill without the fence.`,
    );
}

function lowerOne(
  target: SkillTarget,
  request: SkillFenceRequest,
  ports: SkillFenceContext["ports"],
): SkillFenceLowering {
  const port = ports.get(target.harness);
  return port === undefined
    ? {
        kind: "refused",
        message: `"${target.harness}" has no fence mechanism in vigiles, so \`access\` cannot be kept there.`,
      }
    : port.lower(request);
}

function fencedPlan(
  spec: SkillSpec,
  lowering: Extract<SkillFenceLowering, { kind: "fenced" }>,
  context: SkillFenceContext,
): SkillFencePlan {
  const messages = companionClashes(lowering, context);
  if (messages.length > 0) return { kind: "refused", messages };
  return {
    kind: "fenced",
    spec: { ...spec, ...lowering.skill },
    companionPath: lowering.companionPath,
    companion: lowering.companion,
  };
}

/**
 * The companion's name must resolve to the companion and nothing else. Any
 * other agent file answering to it — by `name:` or by file name, anywhere the
 * harness looks — could win the lookup, and a stamp proves nothing about which
 * one wins. The companion's own path may hold only our earlier output.
 */
function companionClashes(
  lowering: Extract<SkillFenceLowering, { kind: "fenced" }>,
  context: SkillFenceContext,
): readonly string[] {
  const name = lowering.companion.name;
  return context.agentsOnDisk.flatMap((a) => {
    if (a.path === lowering.companionPath) {
      return stampedFrom(a.content) === context.specFile
        ? []
        : [
            `${a.path} exists and was not written from ${context.specFile}; vigiles will not overwrite it. Rename that agent or this skill.`,
          ];
    }
    const answers = a.name === name || basename(a.path, ".md") === name;
    return answers
      ? [
          `${a.path} also answers to the agent name "${name}", so the skill could start it instead of its fence. Rename one of them.`,
        ]
      : [];
  });
}

function stampedFrom(content: string): string | null {
  return parseIntegrityHeader(content)?.specFile ?? null;
}

// ---------------------------------------------------------------------------
// What the composition root needs around the plan. Pure: the root reads the
// disk (src/host/skill-fence.io.ts) and passes the bytes in.
// ---------------------------------------------------------------------------

/** The slice of a registered harness the fence reads. */
export interface FenceHarness {
  readonly name: string;
  readonly skillFence?: SkillFencePort;
  claims(path: string): boolean;
}

/** Every agent glob a registered fence port could resolve a companion against. */
export function fenceAgentGlobs(
  harnesses: readonly FenceHarness[],
): readonly string[] {
  return [...new Set(harnesses.flatMap((h) => h.skillFence?.agentGlobs ?? []))];
}

/** Assemble the context {@link planSkillFence} reads. */
export function fenceContext(input: {
  readonly harnesses: readonly FenceHarness[];
  readonly skillPath: string;
  readonly specFile: string;
  readonly agentsOnDisk: readonly AgentFileOnDisk[];
}): SkillFenceContext {
  return {
    ports: new Map(
      input.harnesses.flatMap((h) =>
        h.skillFence === undefined ? [] : [[h.name, h.skillFence] as const],
      ),
    ),
    readers: input.harnesses
      .filter((h) => h.claims(input.skillPath))
      .map((h) => h.name),
    skillPath: input.skillPath,
    specFile: input.specFile,
    agentsOnDisk: input.agentsOnDisk,
  };
}

/**
 * What `lint` reports about a compiled companion against the file on disk
 * (`null` = absent). The agent a skill names must be there and be what the spec
 * compiles to today, or the skill runs with other tools than it promises.
 * Compared WITHOUT the stamp line, whose spec path depends on how the CLI was
 * invoked.
 */
export function companionDrift(
  companion: { readonly path: string; readonly markdown: string },
  onDisk: string | null,
): readonly string[] {
  if (onDisk === null) {
    return [
      `fence agent ${companion.path} is missing, so the skill runs with every tool. Run \`vigiles compile\`.`,
    ];
  }
  return bodyOf(onDisk) === bodyOf(companion.markdown)
    ? []
    : [
        `fence agent ${companion.path} differs from what the spec compiles to, so its tools may not be the ones the skill promises. Run \`vigiles compile\`.`,
      ];
}

function bodyOf(markdown: string): string {
  return parseIntegrityHeader(markdown)?.body ?? markdown;
}

/**
 * Agent files stamped as compiled from `specFile`. When a skill spec stops
 * loading it can no longer be re-checked, and a fence it wrote would sit on
 * disk unverified, so `lint` names each one instead of staying silent.
 */
export function agentsStampedFrom(
  agents: readonly AgentFileOnDisk[],
  specFile: string,
): readonly string[] {
  return agents
    .filter((a) => stampedFrom(a.content) === specFile)
    .map((a) => a.path);
}
