/**
 * The spec of one harness-test run, typed by the adapter it runs on.
 *
 * `runHarnessTest(adapter, spec)` reads `HarnessTestSpec<A>` off the adapter's
 * own `harnessTest` capability record. While the adapter keeps its literal type
 * (`as const satisfies HarnessAdapter`, as both shipped adapters do), a field
 * the harness cannot honour does not compile: an extension on Codex, `tools`
 * on Codex, a scripted tool-call turn on a text-only mock. Where the adapter is
 * widened (`: HarnessAdapter`, a helper's parameter, a registry lookup) the
 * type is OPEN, not wrong, and the same record builds the run-time schema
 * below, which refuses the same things for JS callers and widened adapters.
 *
 * One record, two checkers: the TYPE is the gate, the SCHEMA is the
 * explanation and the backstop.
 */
import * as Result from "effect/Result";
import { z } from "zod";

import type { HarnessAdapter, HarnessTestCaps } from "./adapter.js";
import type { Extension, Project } from "./project.js";
import { projectSchema } from "./project.js";
import type { SandboxOption } from "./confinement.js";
import { ownFields } from "./own-fields.js";
import { sandboxOptionProblem } from "./script-options.js";

/**
 * An adapter that can drive a harness test.
 *
 * @public
 */
export type TestableAdapter = Extract<
  HarnessAdapter,
  { readonly harnessTesting: true }
>;

declare const noValue: unique symbol;
/**
 * A refused field: its type carries the reason, and no value satisfies it, so
 * the reason string cannot be written as the value either.
 *
 * @public
 */
export interface Refused<Why extends string> {
  readonly [noValue]: Why;
}

type FlagKey = "toolSelection" | "scriptedToolCalls";

/** Per adapter: its literal flag, or "open" when the flag was widened to `boolean`. */
type Flag<
  A extends TestableAdapter,
  K extends FlagKey,
> = A extends TestableAdapter
  ? boolean extends A["harnessTest"][K]
    ? "open"
    : A["harnessTest"][K]
  : never;

/** Allowed unless SOME adapter in `A` says a literal `false`. */
type Allowed<A extends TestableAdapter, K extends FlagKey> =
  false extends Flag<A, K> ? false : true;

/**
 * The extension kinds EVERY adapter in `A` supports: one box per adapter,
 * intersected through a contravariant position. A widened member's `string`
 * intersects away harmlessly (`string & "plugin"` is `"plugin"`).
 */
type ExtensionKind<A extends TestableAdapter> = (
  A extends TestableAdapter
    ? (k: { readonly kind: A["harnessTest"]["extensionKinds"][number] }) => void
    : never
) extends (k: infer I) => void
  ? I extends { readonly kind: infer K }
    ? K
    : never
  : never;

/**
 * A scripted text turn.
 *
 * @public
 */
export interface TextTurn {
  readonly text: string;
  readonly tool?: never;
  readonly input?: never;
}

/**
 * A scripted tool-call turn.
 *
 * @public
 */
export interface ToolTurn {
  readonly tool: string;
  readonly input: Record<string, unknown>;
  readonly text?: never;
}

/** The scripted turns `A` can serve. */
type ScriptedTurn<A extends TestableAdapter> =
  Allowed<A, "scriptedToolCalls"> extends true
    ? TextTurn | ToolTurn
    : // A text-only mock drops a tool turn silently, so it is refused.
        | TextTurn
        | Refused<"scripted tool calls: a harness this spec runs on has a text-only mock">;

/** The `extensions` field `A` takes. */
type ExtensionsField<A extends TestableAdapter> = [ExtensionKind<A>] extends [
  never,
]
  ? readonly Refused<"no extension: a harness this spec runs on loads none in a test run">[]
  : readonly Extension<ExtensionKind<A>>[];

/**
 * The `userSettings` field `A` takes: a settings record is ONE harness's
 * format, so a spec typed over several harnesses cannot carry one. A widened
 * adapter (its name is `string`) stays open.
 *
 * @public
 */
export type UserSettingsField<
  A extends TestableAdapter,
  All extends TestableAdapter = A,
> =
  // `true` when `A` names two or more harnesses: the check distributes over
  // `A` and compares each member with `All`, the whole union. Inline, since a
  // helper type would be one more unnameable type in the public surface.
  true extends (
    A extends unknown
      ? [All["name"]] extends [A["name"]]
        ? false
        : true
      : never
  )
    ? {
        readonly userSettings?: Refused<"userSettings: a settings record is one harness's format; this spec runs on several harnesses">;
      }
    : { readonly userSettings?: Readonly<Record<string, unknown>> };

/** The `tools` field `A` takes. */
type ToolsField<A extends TestableAdapter> =
  Allowed<A, "toolSelection"> extends true
    ? { readonly tools?: readonly string[] }
    : {
        readonly tools?: Refused<"tools: a harness this spec runs on has no tool selection">;
      };

/**
 * One harness-test run, typed by the adapter (or adapters) it runs on.
 *
 * @public
 */
export type HarnessTestSpec<A extends TestableAdapter = TestableAdapter> = {
  /** The one project the agent runs in: `{ dir }` (a work-tree copy) or `{ files }`. */
  readonly project: Project;
  /** Extensions loaded for this run beside the project, each snapshotted. */
  readonly extensions?: ExtensionsField<A>;
  /** The scripted model turns the agent will take. */
  readonly model: readonly ScriptedTurn<A>[];
  /** The user prompt. Default: "go". */
  readonly prompt?: string;
  /**
   * Which tools are PRE-APPROVED (Claude Code `--allowedTools`); omitted, Read,
   * Edit, Write and Bash are. It never removes a tool.
   */
  readonly allowedTools?: readonly string[];
  /** Per-run wall-clock timeout in ms. Default 60000. */
  readonly timeoutMs?: number;
  /**
   * The sandbox for the agent this run starts (srt: Seatbelt on macOS,
   * bubblewrap on Linux). `"auto"` (the default) confines the run where the
   * sandbox works; where none does, your own inline world runs without it
   * (one line says so) and an extension is refused. `"strict"` refuses every
   * run it cannot confine. `{ dangerouslyUnsandboxed: "<why>" }` runs without
   * it and prints your reason; `{ external: "<what isolates it>" }` runs
   * without it because something else isolates the run. The same option, and
   * the same shape, as every other runner's.
   */
  readonly sandbox?: SandboxOption;
  /** An output style file to switch on for this run, then proven delivered. */
  readonly outputStyle?: string;
} & ToolsField<A> &
  /**
   * User-level settings, written into the throwaway HOME's user layer (Claude
   * Code `~/.claude/settings.json`; Codex `$CODEX_HOME/config.toml`), never into
   * the project copy — so the project's own settings still override them.
   */
  UserSettingsField<A>;

/**
 * Keys an older spec used, each with the line that replaces it. A spec held in
 * a variable escapes TypeScript's excess-property check, so the schema names
 * the migration instead of dropping the key.
 */
export const RETIRED_SPEC_KEYS: ReadonlyMap<string, string> = new Map([
  [
    "plugin",
    'the repo as it ships is `project: { dir: "." }`; a plugin alone is `project: { files: {} }, extensions: [{ kind: "plugin", dir }]`',
  ],
  ["pluginDir", 'use `extensions: [{ kind: "plugin", dir }]`'],
  [
    "skillsDir",
    "loose skills are part of a project: write them at the harness's skills path inside `project: { files: { … } }`",
  ],
  ["files", "use `project: { files }`, or `project: { dir, overlay }`"],
  ["cwd", "the agent starts in the project copy; there is no cwd"],
  [
    "home",
    "HOME is always a throwaway beside the copy; user-level settings go in `userSettings`",
  ],
  [
    "settings",
    "renamed to `userSettings` (the user layer of the throwaway HOME, never the project)",
  ],
  ["transcript", "the stream is always captured; drop transcript"],
]);

const SPEC_REFUSAL_KINDS = [
  "retired-key",
  "not-a-project",
  "extension-not-supported",
  "tools-not-supported",
  "tool-turn-not-supported",
  "invalid",
] as const;

/**
 * Why a spec was refused at the boundary: a stable code a caller (and a test)
 * reads, beside the message a human reads.
 */
export type SpecRefusalKind = (typeof SPEC_REFUSAL_KINDS)[number];

/** One reason a spec was refused at the boundary. */
export interface SpecIssue {
  readonly kind: SpecRefusalKind;
  readonly path: string;
  readonly message: string;
}

/** A refinement's issue, tagged with its refusal kind. */
const refusal = (kind: SpecRefusalKind, error: string) => ({
  error,
  params: { refusal: kind },
});

/**
 * The fields of the run-time twin of {@link HarnessTestSpec}, built from the
 * SAME capability record: a JS caller or a widened adapter gets the refusals
 * tsc gives a literal one. `harness` names the adapter in each message.
 */
function specShape(caps: HarnessTestCaps, harness: string) {
  return {
    project: projectSchema,
    extensions: extensionsSchema(caps, harness).optional(),
    model: z.array(turnSchema(caps, harness)),
    prompt: z.string().optional(),
    allowedTools: z.array(z.string()).optional(),
    userSettings: z.record(z.string(), z.unknown()).optional(),
    timeoutMs: z.number().int().positive().optional(),
    sandbox: sandboxField,
    outputStyle: z.string().optional(),
    tools: toolsSchema(caps, harness).optional(),
  };
}

/**
 * `sandbox`, refused in the words every other door uses (`false` and
 * `{ off }` by their replacement).
 */
const sandboxField = z
  .custom<SandboxOption | undefined>()
  .superRefine((raw, ctx) => {
    const problem = raw === undefined ? undefined : sandboxOptionProblem(raw);
    if (problem !== undefined)
      ctx.addIssue({ code: "custom", message: problem });
  })
  .optional();

function extensionsSchema(caps: HarnessTestCaps, harness: string) {
  const kinds = caps.extensionKinds;
  const loads =
    kinds.length === 0 ? "no extension" : `only ${kinds.join(", ")}`;
  return z.array(
    z
      .object({
        kind: z
          .string()
          .refine(
            (k) => kinds.includes(k),
            refusal(
              "extension-not-supported",
              `${harness} loads ${loads} in a test run`,
            ),
          ),
        dir: z.string(),
        includeIgnored: z.array(z.string()).optional(),
      })
      .strict(),
  );
}

function turnSchema(caps: HarnessTestCaps, harness: string) {
  const text = z.object({ text: z.string() }).strict();
  const tool = z
    .object({ tool: z.string(), input: z.record(z.string(), z.unknown()) })
    .strict()
    .refine(
      () => caps.scriptedToolCalls,
      refusal(
        "tool-turn-not-supported",
        `${harness}'s mock serves text turns only, and would drop a scripted tool call silently`,
      ),
    );
  return z.union([text, tool]);
}

function toolsSchema(caps: HarnessTestCaps, harness: string) {
  return z
    .array(z.string())
    .refine(
      () => caps.toolSelection,
      refusal(
        "tools-not-supported",
        `${harness} has no per-run tool selection, so a list that withheld nothing would let a test pass over a run where nothing was withheld`,
      ),
    );
}

const isRefusalKind = (x: unknown): x is SpecRefusalKind =>
  SPEC_REFUSAL_KINDS.some((k) => k === x);

/** The refusal kind a refinement carried on an issue, or `invalid`. */
function kindOf(issue: z.core.$ZodIssue): SpecRefusalKind {
  // The project's own schema words its issues; each is the one refusal.
  if (issue.path[0] === "project") return "not-a-project";
  if (issue.code !== "custom") return "invalid";
  const k: unknown = issue.params?.["refusal"];
  return isRefusalKind(k) ? k : "invalid";
}

/** The retired keys `raw` still carries, each a named refusal. */
function retiredKeys(raw: unknown): readonly SpecIssue[] {
  if (typeof raw !== "object" || raw === null) return [];
  return Object.keys(raw).flatMap((key) => {
    const line = RETIRED_SPEC_KEYS.get(key);
    return line === undefined
      ? []
      : [
          {
            kind: "retired-key" as const,
            path: key,
            message: `${key} is gone: ${line}`,
          },
        ];
  });
}

/**
 * Parse `raw` against `caps`: the typed spec, or every issue found. The
 * boundary of `runHarnessTest`.
 */
export function parseHarnessTestSpec(
  caps: HarnessTestCaps,
  harness: string,
  given: unknown,
  // eslint-disable-next-line functional/prefer-immutable-types -- effect/Result is a library class instance; its shape is not ours to freeze.
): Result.Result<HarnessTestSpec, readonly SpecIssue[]> {
  // First: the spec's own fields only, so a `sandbox` a prototype carries is
  // never read as the spec's choice.
  const own = ownFields(given);
  const retired = retiredKeys(own);
  if (retired.length > 0) return Result.fail(retired);
  const r = z.object(specShape(caps, harness)).strict().safeParse(own);
  if (r.success) {
    const spec: HarnessTestSpec = r.data;
    return Result.succeed(spec);
  }
  return Result.fail(
    r.error.issues.map((i) => ({
      kind: kindOf(i),
      path: i.path.map(String).join("."),
      message: i.message,
    })),
  );
}
