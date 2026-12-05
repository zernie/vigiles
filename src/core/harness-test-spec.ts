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
  /**
   * User-level settings, written into the throwaway HOME's user layer (Claude
   * Code `~/.claude/settings.json`; Codex `$CODEX_HOME/config.toml`), never into
   * the project copy — so the project's own settings still override them.
   */
  readonly settings?: Readonly<Record<string, unknown>>;
  /** Per-run wall-clock timeout in ms. Default 60000. */
  readonly timeoutMs?: number;
  /**
   * Confinement for the code this run executes (sandbox-runtime: Seatbelt on
   * macOS, bubblewrap on Linux). `"auto"` confines a run that loads an
   * extension; `false` opts out; `"strict"` confines every run. A confined
   * run needs an adapter that declares `harnessTest.confined`.
   */
  readonly sandbox?: "auto" | "strict" | false;
  /** An output style file to switch on for this run, then proven delivered. */
  readonly outputStyle?: string;
} & ToolsField<A>;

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
    "HOME is always a throwaway beside the copy; user-level settings go in `settings`",
  ],
  ["transcript", "the stream is always captured; drop transcript"],
]);

const SPEC_REFUSAL_KINDS = [
  "retired-key",
  "not-a-project",
  "extension-not-supported",
  "tools-not-supported",
  "tool-turn-not-supported",
  "sandbox-not-supported",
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
    settings: z.record(z.string(), z.unknown()).optional(),
    timeoutMs: z.number().int().positive().optional(),
    sandbox: sandboxSchema(caps, harness).optional(),
    outputStyle: z.string().optional(),
    tools: toolsSchema(caps, harness).optional(),
  };
}

/** The way out every confinement refusal names. */
const UNCONFINED_CURE =
  "pass sandbox: false to run it unconfined (you audited the code, or trust the outer container)";

/**
 * `"strict"` asks for a confined run, which only an adapter declaring
 * `harnessTest.confined` has. Undeclared is "no": a confined run of a harness
 * nobody has driven through the confiner is refused, as it was before the key.
 */
function sandboxSchema(caps: HarnessTestCaps, harness: string) {
  return z
    .union([z.literal("auto"), z.literal("strict"), z.literal(false)])
    .refine(
      (mode) => mode !== "strict" || caps.confined === true,
      refusal(
        "sandbox-not-supported",
        `sandbox: 'strict' needs a confined run, and ${harness} does not declare harnessTest.confined; ${UNCONFINED_CURE}`,
      ),
    );
}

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

/**
 * The whole spec. `"auto"` (the default) confines a run that loads an
 * extension, foreign code; on an adapter without `harnessTest.confined` that
 * run cannot happen, so it is refused here, by the same kind as `"strict"`,
 * before any backend is asked.
 */
function specSchema(caps: HarnessTestCaps, harness: string) {
  return z
    .object(specShape(caps, harness))
    .strict()
    .refine(
      (spec) =>
        caps.confined === true ||
        spec.sandbox === false ||
        spec.sandbox === "strict" || // refused by its own field
        (spec.extensions ?? []).length === 0,
      {
        ...refusal(
          "sandbox-not-supported",
          `an extension is foreign code, which sandbox: 'auto' confines, and ${harness} does not declare harnessTest.confined; ${UNCONFINED_CURE}`,
        ),
        path: ["sandbox"],
      },
    );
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
  raw: unknown,
  // eslint-disable-next-line functional/prefer-immutable-types -- effect/Result is a library class instance; its shape is not ours to freeze.
): Result.Result<HarnessTestSpec, readonly SpecIssue[]> {
  const retired = retiredKeys(raw);
  if (retired.length > 0) return Result.fail(retired);
  const r = specSchema(caps, harness).safeParse(raw);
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
