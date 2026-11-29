/**
 * The shape a fenced skill spec must have, checked before any harness lowers it.
 *
 * The spec reaches compile UNTYPED: the spec host strips types and runs no
 * checker, so a spec the editor would underline still arrives here. Every
 * refusal the spec's type shows is therefore also made by this module — the
 * type is the early view, this is the authority. Pure; harness-neutral.
 */
import type { SkillSpec } from "./spec.js";

type KeyRole = "shared" | "promise" | "harness";

/**
 * Every top-level key of a skill spec, by what a fenced skill may do with it.
 * `satisfies` over `keyof SkillSpec` makes a new field a type error until it is
 * placed here, so the strict parse cannot fall behind the type.
 *
 * - `shared`: every harness reads it the same way; allowed beside the fence.
 * - `promise`: the fence itself.
 * - `harness`: a harness's own setting, which the fence sets per entry; at the
 *   top level it would fight the fence.
 */
const SKILL_KEYS = {
  _specType: "shared",
  name: "shared",
  description: "shared",
  argumentHint: "shared",
  inputs: "shared",
  disableModelInvocation: "shared",
  steps: "shared",
  postcondition: "shared",
  result: "shared",
  output: "shared",
  body: "shared",
  maxInlineCodeLines: "shared",
  purity: "promise",
  harnesses: "promise",
  context: "harness",
  agent: "harness",
  model: "harness",
  tools: "harness",
  disallowedTools: "harness",
} as const satisfies Record<keyof SkillSpec, KeyRole>;

const ROLE: ReadonlyMap<string, KeyRole> = new Map(Object.entries(SKILL_KEYS));

/** The first fence shape's field, still recognised so its refusal names the rewrite. */
export const RETIRED_ACCESS = "access";

/** Whether the spec object itself carries `key` (an explicit `undefined` counts). */
export const hasKey = (spec: SkillSpec, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(spec, key);

/** Every way the spec's shape is wrong for a fence; empty when it is right. */
export function fenceShapeErrors(spec: SkillSpec): readonly string[] {
  return [
    ...retiredAccess(spec),
    ...unknownKeys(spec),
    ...harnessKeysOnTop(spec),
    ...purityErrors(spec),
    ...noTargets(spec),
  ];
}

function retiredAccess(spec: SkillSpec): readonly string[] {
  return hasKey(spec, RETIRED_ACCESS)
    ? [
        '`access: "read-only"` is now `purity: "pure"`. In each harness entry the tools move under `agent`, with the fork named: `experimental_skillTarget({ context: "fork", agent: { tools: [...] } })`.',
      ]
    : [];
}

/** A key the spec type does not have would be dropped silently; refuse it instead. */
function unknownKeys(spec: SkillSpec): readonly string[] {
  return Object.keys(spec)
    .filter((k) => !ROLE.has(k) && k !== RETIRED_ACCESS)
    .map(
      (k) =>
        `\`${k}\` is not a skill field, so compile would drop it; remove it or fix its spelling.`,
    );
}

function harnessKeysOnTop(spec: SkillSpec): readonly string[] {
  return Object.entries(spec)
    .filter(([k, v]) => ROLE.get(k) === "harness" && v !== undefined)
    .map(
      ([k]) =>
        `\`${k}\` cannot be set at the top level beside \`harnesses\`: it is a harness setting, and the fence sets it for each harness. Put it in that harness's entry, built by its adapter's \`experimental_skillTarget\`.`,
    );
}

function purityErrors(spec: SkillSpec): readonly string[] {
  if (spec.purity === "pure") return [];
  if (spec.purity === undefined) {
    return hasKey(spec, RETIRED_ACCESS)
      ? []
      : [
          '`harnesses` needs `purity: "pure"`: it lists how each harness keeps a promise, and none was made.',
        ];
  }
  return [
    `A fenced skill can promise only \`purity: "pure"\` for now; "${spec.purity}" is not kept by any fence, because a fence holds a list of tools and no list makes a command safe.`,
  ];
}

function noTargets(spec: SkillSpec): readonly string[] {
  return spec.harnesses === undefined || spec.harnesses.length === 0
    ? [
        "`harnesses` needs at least one entry: with none, nothing would keep the promise.",
      ]
    : [];
}
