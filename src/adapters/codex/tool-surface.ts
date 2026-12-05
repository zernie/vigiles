/**
 * The built-in tools one `codex exec` test run offers, and how a run withholds
 * each — the facts behind `tools` on Codex. Pure.
 *
 * This is what the MOCK run offers, not the Codex vocabulary: a test run asks
 * for the model `gpt-5-codex`, which codex-cli 0.153.0 has no metadata for, so
 * it offers the tools of its fallback metadata. Real models offer a different
 * set (`gpt-5.5`: `apply_patch` and `tool_search`, no `multi_agent_v1`; see
 * `test/fixtures/codex-requests/`). What a user's sessions can name is the
 * dialect's (`./dialect.ts`); this table moves with the mock's model and the
 * pinned codex.
 *
 * Measured on codex-cli 0.153.0 against the Responses mock, one run per
 * switch: a withheld tool is gone from the request's `tools`, and a scripted
 * call to it comes back `unsupported call: <name>` without running. A switch
 * on the command line beats the project's and the user's `config.toml`.
 * `--disable` of a feature codex does not know fails the run, and so does
 * `--strict-config` on a `-c` key it does not know, so a renamed switch is a
 * red run, never a run that withheld nothing. What still could pass silently,
 * a switch that parses and no longer withholds, is caught after the run by
 * the runner's check of what the first request offered.
 */

/** One built-in a Codex test run can offer, by the name a script and `tools` use. */
export type CodexBuiltin =
  | {
      /** `tools` can keep it or withhold it. */
      readonly kind: "selectable";
      readonly name: string;
      /** The names it goes out under in a request (see `parseResponsesRequest`). */
      readonly wire: readonly string[];
      /** The `codex exec` arguments that withhold it for one run. */
      readonly withhold: readonly string[];
    }
  | {
      /** Withheld unless kept, but `tools` cannot keep it: `why` says so. */
      readonly kind: "withhold-only";
      readonly name: string;
      readonly wire: readonly string[];
      readonly withhold: readonly string[];
      readonly why: string;
    }
  | {
      /** Never offered to a test run, so there is nothing to keep or withhold. */
      readonly kind: "not-offered";
      readonly name: string;
      readonly why: string;
    };

const FALLBACK =
  "a Codex test run asks for gpt-5-codex, which codex-cli 0.153.0 runs on its fallback model metadata";

/** Every built-in of a Codex test run, measured on codex-cli 0.153.0. */
export const CODEX_BUILTINS: readonly CodexBuiltin[] = [
  {
    kind: "selectable",
    name: "shell",
    wire: ["exec_command", "write_stdin"],
    withhold: ["--disable", "shell_tool"],
  },
  {
    kind: "selectable",
    name: "view_image",
    wire: ["view_image"],
    withhold: ["--disable", "view_image"],
  },
  {
    kind: "selectable",
    name: "web_search",
    wire: ["web_search"],
    withhold: ["-c", 'web_search="disabled"'],
  },
  {
    kind: "withhold-only",
    name: "multi_agent_v1",
    wire: [
      "multi_agent_v1__close_agent",
      "multi_agent_v1__resume_agent",
      "multi_agent_v1__send_input",
      "multi_agent_v1__spawn_agent",
      "multi_agent_v1__wait_agent",
    ],
    withhold: ["--disable", "multi_agent"],
    why: "a sub-agent's requests reach the same scripted mock as the parent's, which serves turns in arrival order, so a script cannot say which agent takes which turn",
  },
  {
    kind: "not-offered",
    name: "apply_patch",
    why: `${FALLBACK}, which offers no apply_patch`,
  },
  {
    kind: "not-offered",
    name: "update_plan",
    why: "no model codex-cli 0.153.0 has metadata for offers it (measured: gpt-5-codex, gpt-5.1-codex, gpt-5.2-codex, gpt-5.5, codex-mini)",
  },
];

const builtinNamed = (name: string): CodexBuiltin | undefined =>
  CODEX_BUILTINS.find((b) => b.name === name);

const selectableNames = (): string =>
  CODEX_BUILTINS.flatMap((b) => (b.kind === "selectable" ? [b.name] : [])).join(
    ", ",
  );

/** Why `name` cannot be in a Codex `tools` list, or undefined when it can. */
function refusalFor(name: string): string | undefined {
  const builtin = builtinNamed(name);
  if (builtin === undefined)
    return `codex has no built-in tool "${name}" to keep; tools on codex takes: ${selectableNames()}`;
  return builtin.kind === "selectable"
    ? undefined
    : `tools cannot keep "${name}" on codex: ${builtin.why}`;
}

/**
 * The `codex exec` arguments that leave a test run with only the built-ins in
 * `tools`: `--strict-config`, then the switch of every built-in the list does
 * not keep. Throws, naming the tool, for a name the run cannot keep.
 */
export function codexToolArgs(tools: readonly string[]): readonly string[] {
  const kept = [...new Set(tools.map((t) => t.trim()).filter((t) => t !== ""))];
  const refusal = kept.map(refusalFor).find((r) => r !== undefined);
  if (refusal !== undefined) throw new Error(refusal);
  return [
    "--strict-config",
    ...CODEX_BUILTINS.flatMap((b) =>
      b.kind === "not-offered" || kept.includes(b.name) ? [] : b.withhold,
    ),
  ];
}

/** The built-in `wire` goes out for, or undefined for any other name. */
const builtinOfWire = (wire: string): string | undefined =>
  CODEX_BUILTINS.find((b) => b.kind !== "not-offered" && b.wire.includes(wire))
    ?.name;

/**
 * A request's offered names (see `parseResponsesRequest`) in the names a
 * script and `tools` use: each built-in once, by its name; every other name
 * (an MCP tool, a tool outside per-run selection, one this table does not
 * know) as it went out, so nothing offered is hidden from the runner's check.
 */
export function codexOfferedTools(wire: readonly string[]): readonly string[] {
  return [...new Set(wire.map((w) => builtinOfWire(w) ?? w))];
}
